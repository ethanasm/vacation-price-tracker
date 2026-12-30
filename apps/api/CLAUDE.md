# apps/api — FastAPI Backend

FastAPI (Python 3.12) + SQLModel + PostgreSQL. **This app owns the database** —
all schema, migrations (Alembic), and any direct SQL access live here. The
worker and web app never talk to Postgres directly; they go through this API.

See the root `CLAUDE.md` for repo-wide conventions (commit style, `pnpm verify`,
Docker dev stack, env config).

## Layout

```
apps/api/app/
├── main.py            # App factory, middleware wiring, /health + /ready probes
├── core/              # config (settings), admin_query validator, telemetry
├── clients/           # skiplagged.py (MCP client), groq.py (LLM), parsers
├── routers/           # HTTP routes: trips, auth, chat, sse, admin
├── services/          # chat, conversation, mcp_router, smart_defaults, temporal
├── middleware/        # csrf, idempotency
├── models/            # SQLModel tables (owns the schema)
├── schemas/           # Pydantic request/response models
└── tools/             # MCP tool implementations (create_trip, …)
apps/api/migrations/   # Alembic migrations (alembic.ini is at the repo root)
apps/api/tests/        # pytest suite — SQLite via conftest get_db override
```

## Nx targets

| Command | What it does |
|---------|--------------|
| `pnpm nx run api:lint` | `ruff check apps/api/app apps/api/tests` |
| `pnpm nx run api:test` | `pytest apps/api/tests -v` |
| `pnpm nx run api:test:coverage` | `pytest --cov=app --cov-fail-under=95` (gate) |
| `pnpm nx run api:dev` | HTTPS dev server (`run_ssl.py`) |
| `pnpm nx run api:dev:http` | `uvicorn app.main:app --reload --port 8000` |

**95% coverage gate.** `pyproject.toml` sets coverage `concurrency = ["greenlet","thread"]`
so lines after `await session.execute(...)` are traced. Don't lower the gate —
add tests or `# pragma: no cover` Postgres-only branches that can't run under
the SQLite test DB.

## Database ownership

- Tables (`__tablename__`): `users`, `trips`, `trip_flight_prefs`,
  `trip_hotel_prefs`, `price_snapshots`, `notification_rules`, `conversations`,
  `messages`. Composite unique index on `(user_id, trip_name)` blocks duplicate
  trips.
- **Idempotency** keys (`X-Idempotency-Key` on `POST /v1/trips`) live in **Redis**
  with a 24h TTL — not in Postgres. Same for the per-IP admin-SQL rate limiter.
- Migrations: `pnpm db:migrate` (= `alembic upgrade head`), `pnpm db:migrate:new "<msg>"`
  to autogenerate, `pnpm db:migrate:status` for current revision. `env.py` reads
  `DATABASE_URL`.
- **Revision ids must be ≤ 32 characters** — alembic records the current
  revision in `alembic_version.version_num VARCHAR(32)`, and a longer id makes
  every `alembic upgrade head` fail *while writing the version row*, rolling
  the whole upgrade back (this broke prod deploys and the mobile-e2e stack;
  see `012_purge_failed_snapshots`). Enforced by
  `tests/test_migrations.py` and by the CI "Migrations against Postgres" step
  in `server.yml`, which runs the full chain on a real Postgres.
- **Enum fields use `varchar_enum()` (`app/models/enum_column.py`), never a
  bare enum annotation.** A bare annotation makes SQLModel emit a native
  Postgres ENUM type, while the migrations declare these columns
  `VARCHAR(20)` — two different schemas, and whichever a database matches,
  the other side's queries fail (`type "tripstatus" does not exist` /
  `operator does not exist: <type> = character varying`). This mistake shipped
  twice (`notification_outbox` documented it in 2026-06; five Phase-1 columns
  carried it until `013_enum_cols_to_varchar`). Enforced by
  `test_no_native_enum_model_columns`.
- **Long-lived dev databases created before `013_enum_cols_to_varchar`** were
  born from `create_all` and have no `alembic_version` stamp, so
  `pnpm db:migrate` fails at `001_initial` ("users already exists"). Either
  reset the dev DB (dev data is throwaway) or adopt it once:
  `DATABASE_URL=… uv run alembic stamp 012_purge_failed_snapshots && pnpm db:migrate`.
- Tables also include `feature_flags` (boolean toggles) and `app_settings`
  (string-valued toggles, e.g. `flight_provider`).
- `PriceSnapshot.raw_data` is a JSONB column kept for debugging — query it when a
  tracked price looks wrong. `PriceSnapshot.provider` marks which flight
  provider the snapshot was fetched from (backfilled from
  `raw_data->flights->provider` for older rows). `PriceSnapshot.route_insights`
  is nullable JSON holding Google's route price insights for the trip query
  (`price_insights_to_json` shape), written by the worker's price check and
  `NULL` for older rows or when the insights fetch failed.

## The hotel pick and the alert

- `PUT /v1/trips/{id}/hotel-pick` saves the picked hotel (`trip_hotel_prefs.picked_hotel_key`,
  its stable key; null tracks the cheapest). It travels in `Exclusions`, so every
  reader of `snapshot_prices` (detail, list, SSE, insights, alerts) prices the
  trip by it. A check that does not list it has no hotel price and **no total**:
  never the cheapest hotel in its place. Ignored while hotels aren't tracked;
  cleared when that hotel is removed or the hotel's city changes.
- The worker prices the picked hotel wherever it ranks (`_cheapest_and_pick`), and
  an any-drop alert compares with the last check that lists it. Changing the pick
  drops alerts still waiting for the digest.
- After a purchase the clients still save a trip budget as `trip_total` (the typed
  price plus what was paid), so undoing the purchase brings the budget back.
- `trip.alert` is the alert in force after any purchase (`threshold_value` null:
  any drop); clients read it, not `notification_prefs`, to show the alert.
  `trip.alert_blocked` says why no alert can reach the user (`services/alert_reach.py`,
  which must match what the worker sends).

## Error handling

- A global exception handler returns **RFC 7807 Problem Details** JSON.
- `/health` is a liveness ping; `/ready` checks database, Redis, and Temporal and
  returns 503 if any dependency is down (used by the prod compose healthcheck).
  The same handler also answers at `/v1/ready`: the public tunnel only routes
  `/v1/*` to the API, so that is the path the outside uptime check
  (`.github/workflows/uptime.yml`) probes.

## Account deletion

`DELETE /v1/users/me` (cookie + CSRF, or bearer) permanently deletes the caller:
`services/account_deletion.py` removes every row tied to the user in one
transaction, then (best effort) drops their Redis keys, which revokes every
refresh token, and cancels their running price-check workflows. It returns 204
and clears the auth cookies.

- **`USER_OWNED_TABLES` must list every table reachable from `users` by foreign
  key.** The deletes are explicit and ordered children-first rather than relying
  on `ON DELETE CASCADE`, because the SQLite test DB does not enforce foreign
  keys. `test_every_user_linked_table_is_covered` fails when a new table
  with a user or trip FK is missing from the list: add it there (before its
  parent), not to a test allowlist.
- It does **not** purge Langfuse traces, Axiom logs or backups. The public
  `/account-deletion` and `/privacy` pages (`apps/web/src/app/(legal)`) say so;
  keep those pages in step with what this service deletes.

## Auth, CORS, CSRF

- Google OAuth 2.0 only — users keyed by `google_sub`, no local passwords.
- **Sign-in allowlist is enforced continuously, not just at sign-in.**
  `AUTH_ALLOWED_EMAILS` / `AUTH_ALLOWED_DOMAINS` are re-read by `get_current_user`
  on **every authenticated request** and by `/v1/auth/refresh` before it mints a
  replacement token (which also drops the stored session). Removing an address
  therefore revokes that user on their next request. This matters because a
  refresh rotates in a *fresh* 30-day expiry every time: without the re-check a
  removed user stayed signed in indefinitely, and the allowlist is the app's only
  membership concept. Mirrors showbook's `resolveTrpcSession`.
- The Authlib OAuth `state`/`nonce` cookie (`vpt_oauth_session`) is configured
  explicitly rather than on Starlette's defaults: `Secure` in production,
  10-minute lifetime, and signed with `OAUTH_SESSION_SECRET_KEY` when set so it
  doesn't share `SECRET_KEY` with the JWTs.
- OAuth callbacks need a public URL (home server has no port forwarding) — a
  Cloudflare Tunnel fronts ingress; callback URL is
  `https://<domain>/v1/auth/google/callback`.
- **CORS:** `CORS_ALLOWED_ORIGINS` is a comma-separated allowlist
  (`settings.cors_allowed_origins_list`). In prod set it to the single web origin.
  Methods and headers are pinned to explicit lists (`GET/POST/PUT/PATCH/DELETE/OPTIONS`;
  `Content-Type`, `X-CSRF-Token`, `X-Idempotency-Key`, `Authorization`) — wildcards
  are spec-invalid alongside `allow_credentials=True`.
- **CSRF:** state-changing requests require a CSRF token (see `middleware/csrf.py`).
  `/v1/admin/` is exempt because it authenticates with a bearer token instead.
- **Security headers:** `middleware/security_headers.py` is registered as the
  outermost layer and stamps every response with `X-Content-Type-Options`,
  `X-Frame-Options: DENY`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`,
  `X-Permitted-Cross-Domain-Policies`, and a locked-down `Content-Security-Policy`
  (`default-src 'none'`; skipped for the dev-only `/docs`, `/redoc`, `/openapi.json`).
  HSTS is emitted in production only.

## Rate limiting & caching

- **No response cache.** `CacheKeys.flight_cache` / `hotel_cache` / `price_cache`
  and `CacheTTL.PRICE_CACHE` are defined and unit-tested but have **no call
  sites**; the "24h Redis cache for identical route/date queries" this file used
  to claim has never existed. Redis holds idempotency keys, rate-limit buckets,
  quota counters, and refresh tokens — not provider responses.
- Per-user token-bucket throttling so no single user can hammer Skiplagged MCP.
- `rate_limit_per_minute` (default 100) and `chat_rate_limit_per_minute` (default 10).
- **Client identity for limiting** (`middleware/rate_limit.py`): authenticated
  requests key on the user id resolved from the JWT — the access-token **cookie**
  (web) *or* the `Authorization: Bearer` header (mobile). Unauthenticated
  requests key on the client IP, taken as the `TRUSTED_PROXY_COUNT`-th
  `X-Forwarded-For` entry **from the right** (default 1 = the Cloudflare Tunnel
  hop). The leftmost XFF entry is client-appendable and must never be trusted;
  the chosen value is IP-validated before it keys a bucket or hits a log.

### Cost / abuse ceilings (`app/core/quota.py`)

On top of the per-minute limiter, two Redis-backed daily defenses guard against
unbounded spend (a user parked at the per-minute cap for hours, or a leaked
session). All counters carry a UTC day bucket in their key and a
seconds-to-midnight TTL, so they **auto-reset at UTC midnight — no cron**. The
helpers in this module **fail open** on a Redis error; the spend meter in the
next section does not. Always on (like the per-minute limiter); there is no
on/off flag — set a limit very high to effectively disable it.

**This module is an adapter over the `mcp-budget-governor` library** — the
design was extracted from here into that package and adopted back. The Lua, the
key scheme, and the gated/ungated counter semantics live in the library (tested
there against fakeredis executing the scripts for real, plus a real-Redis CI
job); `quota.py` keeps vpt's public function signatures, fail-open behaviour,
and the catalogued Axiom events (`budget.breaker_tripped`,
`quota.release_failed`; the middleware's `quota.daily_exceeded` /
`budget.breaker_rejected` are unchanged). Counter keys are the library's scheme:
`mcpbg:daily_{resource}:user={identifier}:{YYYYMMDD}` and
`mcpbg:{metric}:global:{YYYYMMDD}`. Backend-failure logs are the library's
`governor.backend_unavailable` (replacing the old `quota.check_failed` /
`budget.incr_failed` / `budget.read_failed`). Two adapter guarantees are pinned
by tests: `local_fallback=False` (prod has always failed *fully* open — turning
on the library's per-replica fallback is its own future decision, not a drive-by)
and the backend not owning the shared Redis client. The dependency is an ordinary
PyPI range, `mcp-budget-governor>=0.1.0,<0.2` — upper-bounded because the library
is 0.x, where its public API may still move between minor releases, and `quota.py`
sits directly on that API. **The `mcpbg:*` key scheme is pinned by tests**, so a
library upgrade that moves it fails a test rather than silently resetting
production counters on deploy.

- **Per-user daily quota** — day-bucketed counters enforced in
  `rate_limit_middleware`: an overall API cap (`DAILY_QUOTA_PER_USER`, default
  2000) and a stricter cap on message-producing chat (`/v1/chat/messages`,
  `/v1/chat/elicitation`) via `CHAT_DAILY_QUOTA_PER_USER` (default 200). Over
  limit → 429 with `Retry-After` = seconds to midnight. Keys:
  `daily_quota:{identifier}:{resource}:{day}`.
- **Ceilings are all-or-nothing.** They are charged in order (api → chat → the
  read-only breakers), so a request refused by a *later* ceiling has already
  incremented every *earlier* one. `_check_daily_ceilings` therefore refunds
  whatever it charged before returning a rejection, via `release_daily_quota`
  (a `DECRBY` guarded by `EXISTS` so it can't resurrect an expired day bucket
  into a negative value, and `KEEPTTL` so a refund never extends a key's life).
  Without the refund a user parked at their 200/day chat cap drained the
  2000/day *overall API* quota on rejected retries and was eventually locked out
  of trips, settings, and everything else until UTC midnight by calls that never
  ran. The **per-minute** counter is deliberately not refunded: it is the
  backpressure that stops a retry loop, and it clears within the minute anyway.
  If you add a ceiling, add it to the `charged` list too.
- **Global backstops** — per-UTC-day counters per metric (`paid_usd`,
  `skiplagged_calls`, `kiwi_calls`, `fast_flights_calls`), counted at the
  provider chokepoints so the worker's scheduled refreshes are covered too.
  They are **derived, not configured**: `MAX_USERS` x `USER_DAILY_USD_CAP`
  dollars and `MAX_USERS` x `PROVIDER_DAILY_CALLS_PER_USER` calls per provider.
  For capped users they cannot bind before the per-user limits do unless
  accounting is wrong somewhere, which is what they are for. Exempt accounts
  are the exception: they skip the per-user limits but still draw on the
  backstop, so heavy exempt use can trip it for everyone. When one trips, the chat middleware
  rejects new work (503 `GlobalBudgetExceeded`) and the clients raise
  `GlobalBudgetExceeded` so in-flight chat (SSE error chunk) and worker
  activities (non-retriable Temporal error) stop. Logged at WARNING as
  `budget.breaker_tripped`.
- **Residual risk:** the per-minute limiter and the request-count quotas still
  fail open on a Redis error. Spending does not: see the next section.

### Per-user spend meter (`app/core/spend.py`)

The rule this implements: **one user may cost at most `USER_DAILY_USD_CAP`
(default $0.50) per UTC day, summed over every paid API.** The paid
APIs are Groq and SearchApi. Users share two budgets: the app's daily Groq limit,
next, and its daily SearchApi searches (`SEARCHAPI_DAILY_SEARCHES`).

- **The app's daily Groq limit** (`GROQ_DAILY_USD_LIMIT`, default $0.50, counter
  `groq_usd`). `reserve_paid("groq", ...)` holds each call against the user, the
  backstop and this limit, all or nothing. Exempt accounts count and are stopped.
  At the limit chat answers with the same `daily-limit-reached` problem as a
  user's own cap (429, or the stream's error code) and its own sentence, which web
  and mobile already show with the reset time; the insights summary uses its
  template text. It does not log `cost.cap.reached`, which is about one user.
  Refusals log `budget.breaker_rejected` with `metric: groq_usd`. Use is logged as
  `limit.usage` / `limit.warning` (80%) with `limit: groq_spend_usd_day`, and the
  daily health check reports yesterday's as `groq_budget`. Logged use counts
  finished calls only, so it excludes the holds of calls still running. When only
  those holds are in the way, the refusal is a 503 "busy, try again in a minute"
  instead of the pause. It is far below the paid
  backstop, so it is the one that binds. Raise it together with Groq's own
  monthly limit.

- **Reserve, then settle.** `groq.chat()` reserves the call's worst case before
  sending: `min(request_bytes + 512, context_window)` input tokens plus
  `max_tokens` output, priced from `MODEL_PRICES`. A user without that much left
  gets `DailyLimitReached` and nothing is sent. After the call the reservation
  is settled down to Groq's reported usage. No usage reported, a cancelled
  stream, a failure after output started, or a failure that does not say what
  Groq did (timeout, dropped connection, 5xx, a retried malformed tool call):
  the reservation stays charged. Only a 4xx refusal, which happens before any
  generation, releases it (`GroqClient._may_have_billed`). Because the
  reservation is taken atomically before the call, concurrent requests cannot
  pass the cap together.
- **`max_tokens` is always set** (`CHAT_MAX_TOKENS`, default 4096). An unset
  value would make the worst case the model's 65,536-token output limit.
  Tool results are trimmed to `CHAT_TOOL_RESULT_MAX_CHARS` (6000) by
  `trim_tool_result` before they go back to the model, because every later tool
  round re-sends them (up to 10 rounds).
- **Attribution is mandatory.** A metered call runs inside
  `with spend.bill_to(subject)`; the subject comes from the session (routes) or
  the trip's owner (worker activities, via `_billed_to_owner`). A call with no
  subject raises `UnattributedSpend`. An unpriced model raises `UnpricedCall`.
- **Exempt list.** `COST_CAP_EXEMPT_EMAILS` (comma-separated, case-insensitive)
  marks subjects the per-user limits skip. They are still stopped by the global
  backstops and by an unreachable meter. Real addresses live in the deployment
  env only; this repo is public.
- **Free but bannable providers** (Skiplagged, Kiwi, Google via fast-flights)
  are counted, not priced: `spend.charge_provider_call(provider)` at each
  client's `_enforce_global_budget`, before anything is sent (for Skiplagged,
  before the session handshake too). `PROVIDER_DAILY_CALLS_PER_USER` (600; one
  price check is about `PRICE_CHECK_CALLS` = 30) covers all three, and Google
  calls also draw on `GOOGLE_DAILY_CALLS_PER_USER` (40) because they leave from
  the server's own IP. Google is charged per attempt, retries included;
  Skiplagged and Kiwi are charged once per logical call, so their transient
  retries (up to 2) are not counted. Route insights are cached per query for 24 hours
  (`CacheKeys.route_insights`).
- **Fail closed.** The meter is built with `FailMode.CLOSED` and no local
  fallback: if Redis cannot answer, chat, the insights summary, manual refresh
  and provider calls are refused (`MeterUnavailable`, 503
  `meter-unavailable`). The insights summary degrades to its template text.
- **Route gates** (`app/services/guards.py`): `require_chat` and
  `require_manual_refresh` check the kill switch (`chat` / `manual_refresh`
  feature flags, default on) and the caller's allowance before any work, so a
  refused request costs nothing. Client contract: 429
  `problems/daily-limit-reached` with `limit` = `assistant` | `price_checks`
  and `retry_after`; mid-stream, an SSE error chunk with
  `code: "daily_limit_reached"`.
- **Manual refresh** also has a per-trip 30-minute cooldown
  (`claim_trip_cooldown`, 429 `problems/refresh-cooldown`), shared by
  `POST /v1/trips/{id}/refresh`, the chat `trigger_refresh` / `resume_trip`
  tools, trip create (which starts the first check) and undo-purchase (which
  skips its re-check inside the cooldown). The refresh-all lock is released
  only by the run that holds it (`release_refresh_lock_if_owner`, compare and
  delete in Lua), by the status route and by the worker's
  `release_refresh_lock` activity alike. Refresh-all itself has no cooldown:
  the lock stops overlapping runs and the provider budget bounds the total.
- **Admission** (`app/core/admission.py`): `MAX_USERS` caps accounts (sign-up
  past it is refused: web `/access-denied?reason=full`, mobile 403
  `signups_full`) and `AUTH_BLOCKED_EMAILS` removes individual ones. Both are
  env. `users.approved` is the runtime switch: an admin turns one account off
  or back on, and with `SIGNUP_REQUIRES_APPROVAL=true` a new account starts
  unapproved (web `/access-denied?reason=approval`, mobile 403 `not_approved`).
  `ADMIN_EMAILS` accounts are always created approved and cannot be turned off.
  `may_use_app` (approved and admitted) is re-checked on every request, on
  refresh, and by the worker's cron, so turning an account off ends its session
  on the next request and stops its scheduled price checks.
- **Admin user list** (`app/routers/user_access.py`, Settings-page admin
  routes like `/v1/app-settings`: session + CSRF, `ADMIN_EMAILS`-gated):
  `GET /v1/user-access` lists every account with today's paid spend, the cap,
  seats used, and who hit the cap; `PATCH /v1/user-access/{id}`
  `{"approved": bool}` flips the switch. Admin accounts cannot be turned off
  (400), and approving past `MAX_USERS` is refused (409).
- **Spend ledger and the owner's alert.** `SpendLedger` in `spend.py` mirrors
  every reserve, settle and release into a per-day Redis sorted set
  (`spend:ledger:{YYYYMMDD}`, kept 3 days, exempt users included) and records
  who was refused at the cap (`spend:capped:{YYYYMMDD}`). It is reporting only:
  a failed ledger write is logged (`spend.ledger_failed`) and the call goes on.
  The first refusal per user per day logs **`cost.cap.reached`** (WARNING, with
  `user_id` and `cap_micros`), which is the event to alert on. The worker's
  daily health email reads yesterday's ledger (`spend_yesterday` check: total,
  top 5 users, who hit the cap).
- **Percent of outside limits used** (`app/core/limits.py`) is reporting only and
  refuses nothing. It logs `limit.usage` at first use and each new 10% step,
  `limit.warning` once at 80%, and an exact closing line from the daily health
  check. `groq_requests` comes from the rate-limit headers on every Groq answer,
  so it covers the whole organization, Showbook included (`scope: account`). It
  is the day's peak use, since Groq's allowance appears to refill through the day.
  `groq_spend_usd` (month), `resend_emails_day` and `resend_emails_month` are this
  app's own counts (`scope: app`) against `GROQ_MONTHLY_USD_LIMIT`,
  `RESEND_DAILY_EMAIL_LIMIT` and `RESEND_MONTHLY_EMAIL_LIMIT`. `groq_spend_usd_day` is the app's own daily
  Groq limit, counting finished calls. The `*_calls` limits
  are the global backstops above: those providers publish no limit, so 100% is our
  ceiling, not theirs. A `scope: app` warning sees this app's share only, so add
  the apps' `limit.usage` lines up for the account's total. Counts live in Redis
  under `limits:*` for 35 days.
- **Adding a paid API.** Give it a price in `FLAT_CALL_PRICES` (or
  `MODEL_PRICES`) and call it only inside `async with spend.paid_call("<api>")`.
  It then counts against the same per-user dollar cap. `tests/test_spend.py`
  fails if a paid key (`groq_api_key`, `searchapi_key`) is read outside the
  metered client.

The env knobs are all in `.env.example`.

## SearchApi client (the price source)

`app/clients/searchapi.py` calls `https://www.searchapi.io/api/v1/search` with
`SEARCHAPI_KEY` as a Bearer token. Engines: `google_flights`, `google_hotels`,
`google_hotels_property` (rooms).

- **Walking a ticket.** Each listed flight carries a `departure_token` (lists the
  next flight) and the last a `booking_token` (lists sellers and fares).
  `searchapi_pricing.py` walks them; `fare_rules.py` picks the fare;
  `searchapi_sweep.py` prices combinations nobody picked.
- **Prices are for the whole party and the whole ticket.** Don't multiply by adults.
- **Separate tickets are hidden** (`separate_tickets=1`) in every fare search. With
  that on, Google sends no price insights, so those take a search of their own.
- **`exclude_basic_economy` only tidies the lists.** Google honors it only for
  economy in the US and Canada, and basic fares exist in other cabins, so the
  tracked fare is always decided by `fare_rules.py` from the seller lookup.
- **"No results" is HTTP 200 with an `error`**, not a failure.
- **Every search is metered before it is sent:** `SEARCHAPI_DAILY_SEARCHES` for
  the app, retries included, and $0.004 (`FLAT_CALL_PRICES`) to the user's cap,
  given back when the search failed.
- Test fixtures are real answers (`tests/fixtures/searchapi/`).

The sections below, down to ITA Matrix, are the earlier sources, used with any
other `flight_provider` value until they are removed.

## Skiplagged MCP client

`app/clients/skiplagged.py` speaks JSON-RPC 2.0 over Streamable HTTP to
`https://mcp.skiplagged.com/mcp` (no auth): one `initialize` handshake, then
`tools/call` requests carrying the `mcp-session-id` from the response header.

| Method | Use |
|--------|-----|
| `search_flights()` | Single page (chat tools), up to `limit` (default 75, clamped to the first 100 results) |
| `search_flights_all()` | Tracking: the first 100 results in one call, all Skiplagged serves (it refuses `limit + offset` over 100) |
| `search_hotels()` / `search_hotels_all()` | Hotels by city + check-in/out |
| `get_hotel_details()` | Room-level data for one hotel |

Every Skiplagged round trip is either two separate tickets
(`priceBasis: "separate_tickets"`, `separate_tickets`) or a "from" price that names
no return flight (`return_unnamed`): 864 and 416 of the 1,280 checked on
2026-12-29. A "from" price can be far below any real fare, so
`search_flights_all()` leaves it out, and raises
`SkiplaggedNoExactFareError` when nothing else is left, so failover goes on. The
chat tool labels both kinds in `price_note`. The one-ticket round-trip fallback
asks Kiwi and not Skiplagged.

Set `MOCK_SKIPLAGGED_API=true` to use `skiplagged_mock.py` in development.

## Kiwi MCP client (alternative flight provider)

`app/clients/kiwi.py` speaks the same JSON-RPC 2.0 Streamable HTTP dialect to
`https://mcp.kiwi.com/` (no auth), but the server is **stateless** — no
`initialize` handshake, no session header. One tool: `search-flight`
(dd/mm/yyyy dates, `cabinClass` M/W/C/F). Responses carry **structured
per-segment data** (carrier, flight number, airports, ISO times, durations,
stops, cabin), so no id-string parsing; the full itinerary rides along in
`raw_data` for the worker's airline filter and the offer parser's itinerary
builder (`_parse_kiwi_flight_offer` in `services/offers.py`). **No server-side pagination** — the
schema has no `limit`/`offset`/`page` argument at all, so a search is ~15
itineraries and `limit` is a client-side truncation. That is the only real gap.
Sorting and stop/airline filtering are a different matter: `search-flight` *does*
accept `sort` (`price|duration|quality|date|popularity`),
`max_sector_stopovers`, and `select_airlines`/`exclude_airlines` (the last two
mutually exclusive). **We send none of them** — `_arguments` omits `sort`
entirely, so results arrive in Kiwi's default price order and are re-sorted by
`_apply_sort`, and `_apply_max_stops` filters after the fact even though a Kiwi
"sector" is exactly the per-direction leg it counts. Unexploited pushdowns to
revisit, not provider limitations; this file claimed the latter until
2026-08-06. (Our `sort="value"` default is Skiplagged's vocabulary leaking into
a shared signature: on Kiwi it just means "don't re-sort".) Each stateless
call returns a *varying* sample of pairings that can miss whole carriers, so
the tracking path (`search_flights_all`) unions `COVERAGE_QUERIES` queries,
deduped by segment fingerprint (cheapest price per pairing wins). Airline
display names come from the static map in `app/core/airlines.py`.

Which provider serves flights is the `flight_provider` app setting
(`app/services/flight_provider.py` dispatches; hotels always Skiplagged).

**One dispatch, one request shape.** `flight_provider.search_flights(provider,
FlightSearchRequest, client=..., all_pages=...)` is the only place that knows
each provider's parameter set. `all_pages=True` is the worker's tracking sweep
(`search_flights_all`);
`all_pages=False` is the chat tool's single page (`sort`/`limit`/`offset`). The
`client` is passed in rather than resolved so callers keep the instance they
hold — the chat tool's injected doubles, the worker's freshly constructed
client. `CAPABILITIES` declares what each provider can honor, and
`dropped_constraints()` reports what a given request would lose; an unhonored
constraint logs `flight_provider.constraint_dropped` at WARNING instead of
silently changing what the returned price is a price *for*. All three providers
honor cabin today, so that list is empty in practice — the check remains for
the next provider that differs.

**A capability must describe the provider, not this repo's client.** Skiplagged
was briefly recorded as `cabin=False` because `SkiplaggedClient` never sent the
parameter; the MCP had exposed `fareClass` from the start, and the consequence
was that every tracked trip took the API's `economy` default no matter what
cabin the user picked. Check the provider's own `tools/list` schema before
declaring something unsupported.
Kiwi calls are charged to the current user's daily provider-call budget, then
counted under the `kiwi_calls` global backstop.

## fast-flights client (third flight provider)

`app/clients/fast_flights.py` wraps the `fast-flights` PyPI package's fetcher
(Google Flights scraper — protobuf `tfs` query, Chrome-impersonating `primp`,
no API key) but parses pages with **our extended parser**
(`app/clients/fast_flights_parser.py`): the upstream library reads only the
"best flights" section and drops per-segment airline identity, while the
extended parser reads **both** itinerary sections (`payload[3][0]` best +
`payload[2][0]` other — the cheapest fare regularly hides in the second) and
extracts each segment's **carrier code + flight number** (`segment[22]`,
verified empirically 2026-07), so `FlightSegment.flight_number` is a real
designator on this provider too. It also reads Google's **price insights**
(`payload[5]` → `ParsedPage.price_insights`: price level, current lowest,
typical range, ~61 days of daily price history for the exact search; verified
2026-12 against the page's own price-history panel). Observed level codes are
1=low and both 3 and 4=typical (4 on a 2026-12-09 SFO-JFK round trip whose page
read "is typical"); unknown codes parse as `None` with the raw value kept in
`price_level_code`. History points are midnights in the
**origin airport's** zone; dates are exact for origins from UTC-10 to UTC+13
(see `_ORIGIN_MIDNIGHT_SHIFT`). The block is optional: any failure parsing it
logs `fast_flights.price_insights_unparsed` (WARNING) and yields `None`, never
costing the page its fares. `FastFlightsClient.fetch_route_insights` fetches it for one trip query (one metered call; provider errors give `None`, budget exhaustion still raises) and `price_insights_to_json` serializes it. Insights are priced for the whole party, not per person (live probe 2026-12-09, SFO-JFK one-way, 2 adults: `lowest_price` 317 matched the cheapest offer 317, vs 159 for 1 adult), so no per-adult scaling; the 2-adult page came back with an empty history. Payload indexes are Google's obfuscated
structure — every read is guarded so drift degrades to missing fields, not a
crash.

Interface-compatible with the other clients (`search_flights` /
`search_flights_all`, provider="fast_flights"; each query is charged to the
user's provider-call budget and Google share, then to the `fast_flights_calls`
backstop). Round-trip quirk, normalized at the source:
By default Google mixes in **separate tickets** (two one-ways added up) without a
mark. `_build_query(one_ticket=True)` sets `hide_separate_and_self_transfer`, for
round trips and the return list of a selected outbound. Google sends **no price
insights** with that switch on (checked 2026-12-29), so `fetch_route_insights`
asks without it. Google's ranked page lists **outbound** options priced at the round-trip
total, and the query protobuf has no selected-flight token, so the exact
paired return can't be fetched. The tracking path
(`search_flights_all`) therefore runs a second **reverse one-way query**
(2 Google calls per round-trip refresh) and attaches each offer's
**same-airline return options** (`return_segments`/`return_options` in raw
data → a real return itinerary on `FlightOffer`); such offers carry
`FlightOffer.round_trip_total=true` and clients render a "same-airline return
option" qualifier (or "return included in price" when no airline match
exists). The chat path stays single-query. The fetch is synchronous and runs
in a worker thread, which a cancelled caller (e.g. a timed-out Temporal
activity) cannot stop. So we don't call the library's `fetch_flights_html`
(it builds a `primp.Client` with no timeout and takes none): `_fetch_page_html`
makes the same request with `timeout=FETCH_TIMEOUT_SECONDS` (10s, total, connect
through body; a mid-body stall surfaces as `primp.TimeoutError`). Transient
failures (timeout, blocked/unparseable page) retry briefly then raise
`FastFlightsTransientError`. The return-leg page gets one attempt, no retries,
so a round-trip tracking search stays at 33s + 10s = 43s worst case, under
`fetch_flights_activity`'s 60s. A test asserts `_fetch_page_html`'s request
matches upstream's apart from the timeout, so a fast-flights bump that changes
the request fails CI. Optional `FAST_FLIGHTS_PROXY` env
routes its requests through a proxy.

## ITA Matrix client (multi-city tickets)

`app/clients/ita_matrix.py` prices a `multi_city` ticket as one fare. It is
unofficial: it posts to the Google batch endpoint
(`content-alkalimatrix-pa.googleapis.com/batch`) that wraps Matrix's
`POST /v1/search`, keyed by the public browser key read from the
`matrix.itasoftware.com` script bundle (cached in Redis 24 hours; a refused key,
as a 403 or as an `API_KEY_INVALID` part inside a 200, refetches it once). A
picked leg is pinned with Matrix's routing language (its flight numbers); an
open leg is left unpinned so the search lists that leg's options. Every Matrix
failure raises `MatrixError` and the ticket is marked failed, never priced
elsewhere. Matrix refuses a whole request over one body field it does not know,
inside an HTTP 200, so send only fields the page still sends; the `MatrixError`
text carries Matrix's own reason. Each search is charged with
`charge_provider_call("matrix")` before it is sent (per-user
`PROVIDER_DAILY_CALLS_PER_USER`, then the global `matrix_calls` backstop); a
refusal raises the spend error, not `MatrixError`.
One page lists up to `MATRIX_PAGE_SIZE` (500) solutions: a three-flight trip had
276, and a page of 100 dropped whole flights from the boards.
A search lists only each slice's first departure and last arrival. Each
flight's own airports, local times and duration come from Matrix's booking
details: `POST /v1/summarize` with the `bookingDetails` summarizer, the
search's inputs plus `solution: "<solutionSet>/<id>"`, and the search's
`solutionSet` and `session`. The search body cannot carry it (Matrix answers
"x.solution is required"). `ItaMatrixClient.segment_details` sends one
summarize per solution as parts of one batch request, at most
`MATRIX_DETAILS_MAX` (40), charged as one Matrix call. The worker walks the
solutions cheapest first and takes each one that covers a board option not
yet covered, up to 40 (`solutions_to_detail`); options past that go without
middle-flight times and are counted in `activity.matrix_details.partial`, and `attach_segments` fills a leg only when the
details list exactly its flights, ends and times. A multi-city price check or
board load is therefore two Matrix calls. The details call is best effort and
capped at 5s (0.4s live for 15 solutions, against 43s for the search): on
any failure, a refused call or the cap included, the boards keep the search's two times
and the price stands. A middle flight's times are never filled any other way.
`scripts/check_matrix.py` is the manual live check: pinned, open, connecting
and per-cabin searches, then a details batch for the open economy search,
five seconds apart. Last run 2026-12-12 from a laptop: UA837 plus UA34,
SFO-NRT and KIX-SFO in May 2027, $1,476.59, and details for 40 of 40
solutions, every leg matching.

Multi-city trips are written as legs: `POST`/`PATCH /v1/trips` take `legs`
(1 to 6, in date order) and fill the summary columns from them. One leg is a
one-way and two reversed legs are a round trip; anything else is a
`multi_city` ticket, refused while the `multi_city_trips` flag is off. A
`PATCH` without `legs` that changes a multi-city trip's route gets 422 "Update
the app to edit this trip's flights.". `POST /v1/trips/{id}/legs/{leg}/board`
(202) starts the `LegBoardWorkflow` that fills one leg's list of options: the
one-way search's fares first (`price_kind` "one_way", sold separately), then
Matrix's one-ticket totals ("total"), merged by `merge_leg_board` in
`services/ticket_pricing.py` (see `apps/worker/CLAUDE.md`).
`POST /v1/trips/{id}/legs/{leg}/one-way` (202) starts the `LegOneWayWorkflow`
for the leg's ticket, asking only for the legs whose newest board has no
one-way fares yet (none: 202 and nothing starts). The opened leg is left out
when its board is partial: the clients load that board, and the load starts
with the same one-way search. The clients call it when a
leg of a multi-city ticket opens, so after a pick every other leg lists the
flights sold separately beside the ones on one ticket. `merge_leg_board` keeps
a one-way search's fare on a one-ticket row of the same flight (or the same
plane under a partner's number) as `one_way_price`, and the price check's save
carries a leg's one-way rows of the same search over for up to an hour
(`KEEP_LIST_SECONDS`). Trip detail's `LegBoard.one_way_listed` says the
one-way search has answered for a board. On a two-flight multi-city ticket,
`ticket_view` sets each one-way row's `separate_total`: its fare plus the
other flight's pick on its own (that pick's one-way row, or its
`one_way_price`), what the two flights cost on two tickets. It is absent when
the other flight has no pick or no one-way fare, and on a ticket of three or
more flights, whose other flights would still share a ticket that a one-way
fare doesn't price. All of these are Google's exact fares for the party, no
estimate.
Hotel prefs carry `check_in`/`check_out` (default: first and last flight dates,
`stay_dates` in `services/trip_legs.py`), and insights match a hotel series on
that stay. Each snapshot records the nights it priced
(`raw_data.hotels.check_in`/`check_out`); one that recorded none was priced for
the flight dates, so a trip with its own hotel dates doesn't compare with it. Trip detail
leaves the hotels of earlier checks for other nights out of `hotel_offers`.

**Flight numbers are not structured** — they are encoded in the Skiplagged `id`
field (e.g. `SFO-CDG-2026-06-15-2026-06-22-trip=AC744-LH6825,TS251-AC401-AC741`)
and parsed by `parse_flight_segments()` in `clients/skiplagged_parser.py` (split on
`trip=`, then `,` for outbound/return legs, then `-` per segment, strip the `~`
hidden-city marker, split carrier letters from flight-number digits). Schema models
`FlightSegment` / `FlightItinerary` live in `schemas/trip.py`.

**Normalize provider quirks at the source.** `flight_number` is contractually
the full carrier-prefixed designator (`"AS3361"`) on every provider path:
Skiplagged ids parse into `f"{code}{num}"`, and Kiwi values pass through
`_flight_designator()` in `services/offers.py`, which prefixes a bare number
with the segment carrier. Any other provider-specific metadata difference
gets the same treatment — normalize (or gate by provider) in the mapping
layer so web/mobile render `/v1/*` fields as-is and never re-derive them
(e.g. never `carrier_code + flight_number`, which double-prefixes).

**Stops count every leg.** An offer is nonstop only when every leg is. Each
provider client builds `FlightSearchFlight`'s stop fields with `leg_stops()`
(`schemas/flight_search.py`): `stops` is the most stops on any known leg,
beside `outbound_stops` and `return_stops` (`None` for a one-way search or a
return the provider didn't itemize). The chat `search_flights` tool reports
`stops: None` with "return stops unknown" for a round trip whose return isn't
itemized (fast-flights' single-query chat search) rather than calling it
nonstop. Trip detail applies the same rule to stored offers.

## LLM (Groq) & MCP tools

- Chat uses Groq (`groq_model` default `openai/gpt-oss-120b`) via `clients/groq.py`.
- MCP tool routing in `services/mcp_router.py`; tool implementations in `tools/`.
- **Tool arguments are validated, never rewritten.** `validate_tool_args` checks
  them against each tool's JSON schema and they are then passed through as-is.
  Do not reintroduce a regex "sanitizer" that strips substrings: the removed one
  silently mangled ordinary input (`Su Casa Resort` → `Casa Resort`, `Bed &
  Breakfast` → `Bed  Breakfast`) while defending injection classes this stack
  doesn't have (bound-parameter SQLAlchemy everywhere, no NoSQL, no shell), and
  removal-based filtering rebuilds its own payloads (`....//` → `../`). If an
  argument needs constraining, constrain it in the schema so the call is
  **rejected**.
- Every tool takes `user_id` from the **session**, never from model-supplied
  arguments, and filters on it — that is what keeps a prompt-injected tool call
  scoped to the caller's own data.
- Trip-management tools: `create_trip`, `list_trips`, `get_trip_details`,
  `set_notification`, `pause_trip`/`resume_trip`, `trigger_refresh`. Chat search
  tools: `search_flights`, `search_hotels`.
- LLM/MCP traces go to **Langfuse** when `LANGFUSE_PUBLIC_KEY`/`SECRET_KEY` are set
  (no-op otherwise). App logs ship to **Axiom** via `app/core/observability.py`
  when `AXIOM_TOKEN`/`AXIOM_DATASET` are set — `service=vpt-api`. Log with
  structured fields: `logger.info("msg", extra={"event": "<dotted.name>", ...})`;
  errors with `exc_info=exc`. The `POST /v1/telemetry/client` router relays browser
  events into the same pipeline (`component=web.telemetry`). Non-core `extra` keys
  fold into the Axiom `fields` map field — see the root `CLAUDE.md` Observability
  section and `docs/specs/operations/axiom-map-fields.md`.

## Metrics (`app/metrics/`)

Database, memory and user numbers for the shared Axiom dashboard. An asyncio
timer in each process (`start_metrics` in the lifespan and in the worker's
`main`), production only. Each reading is guarded on its own: one that fails
leaves its fields out and never touches a request.

- Metrics statements carry `/* metrics */` and are left out of `db.stats` and
  `db.slow_query`. Run new ones through `metrics.query.fetch`, which adds it.
- `get_current_user` notes the user in `user_activity_days`, one row per UTC day,
  written in the background. It is what the active-user counts read.
- `logging` refuses an `extra` key named `process`, so events go through
  `metrics.log.emit`, which passes them as `event_fields`.

## `POST /v1/admin/sql` — read-only SQL debug endpoint

A bearer-authenticated, read-only SQL endpoint over HTTPS so the operator (and
Claude Code, via `pnpm prod:query`) can inspect the prod database without exposing
Postgres on the LAN. FastAPI counterpart of showbook's `/api/admin/sql`.

```
POST /v1/admin/sql
Authorization: Bearer <ADMIN_QUERY_TOKEN>
Content-Type: application/json
{"query": "SELECT count(*) FROM trips"}

200 → {"rows": [...], "rowCount": <int>, "truncated": <bool>, "elapsedMs": <int>}
```

Errors: `401` unauthorized · `400` bad_request · `422` query_rejected ·
`429` rate_limited · `500` server_error · `504` timeout.

**Defense in depth** (`routers/admin.py` + `core/admin_query.py`):

1. Bearer token, timing-safe compare against `ADMIN_QUERY_TOKEN`; the endpoint
   refuses to enable itself unless the token is set and ≥ 32 chars.
2. Postgres `SET TRANSACTION READ ONLY` — the engine rejects writes (SQLSTATE
   25006). Every query is rolled back regardless of dialect.
3. Per-statement `statement_timeout` (3 s) so a runaway query can't pin a backend.
4. Prefix allowlist (`SELECT`/`WITH`/`EXPLAIN`/`SHOW`/`TABLE`/`VALUES`, single
   statement) for friendly early rejection — courtesy, not the boundary.
5. Row cap (1000) so `SELECT *` from a huge table can't exhaust memory.
6. Per-IP Redis rate limit (30/min, fails open — the bearer token is still
   required). The IP comes from the **shared** `_get_client_ip` in
   `middleware/rate_limit.py`, so it honours `TRUSTED_PROXY_COUNT` and reads XFF
   from the right. Never resolve the IP locally here: this endpoint used to read
   the leftmost (client-appendable) entry, which let a caller mint a fresh bucket
   per request and made this layer a no-op against the leaked-token case it
   exists for.

**Config** (`core/config.py`): `admin_query_token`, and optional
`admin_query_database_url` to point at a dedicated read-only role (`vpt_query`);
falls back to `database_url`. The dedicated engine uses `pool_size=2` to cap the
blast radius of a leaked token.

**Testing notes:** tests run on SQLite via the conftest `get_db` override; the
endpoint depends on `get_admin_session` (override it in tests). Postgres-only
guards (`SET TRANSACTION READ ONLY`, `statement_timeout`) can't run on SQLite —
they're covered via `_classify_db_error` unit tests that map SQLSTATEs
(`57014`→timeout, `25006`/`42501`→read_only).

## `GET`/`PUT /v1/admin/flags` — runtime feature-flag toggles

Same bearer token (`ADMIN_QUERY_TOKEN`) and per-IP rate limit as `/sql`, but
these **write** the `feature_flags` table, so they use the app's normal engine
(`get_db`), not the (possibly read-only) admin engine.

```
GET  /v1/admin/flags                    → {"flags": [{name, description, enabled}, …]}
PUT  /v1/admin/flags/{name}             body {"enabled": true|false}
```

Unknown flag → 404; non-boolean body → 400. The flag registry lives in
`app/core/feature_flags.py` (`KNOWN_FLAGS`); rows are seeded with defaults at
API startup.

**String-valued settings** get the same treatment via `GET /v1/admin/settings`
and `PUT /v1/admin/settings/{name}` (body `{"value": "<allowed value>"}`;
registry in `app/core/app_settings.py`, values validated against each
setting's `allowed_values`). The `flight_provider` setting
(`skiplagged` | `kiwi` | `fast_flights` | `searchapi`) selects the price source (see the
client sections above). Admin *users* change it from the Settings page via
`GET/PATCH /v1/app-settings` (cookie + CSRF, `ADMIN_EMAILS`-gated — the
string-valued sibling of `/v1/feature-flags`).

## Commit scope

Use `feat(api): …`, `fix(api): …`, etc. (Conventional Commits).
