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
├── clients/           # searchapi.py (prices), price_mock.py, groq.py (LLM), email.py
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
| `pnpm nx run api:test:coverage` | `pytest -n auto --maxprocesses=4 --cov=app --cov-fail-under=95` (gate, in parallel) |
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
  with a 24h TTL — not in Postgres. Only a success is kept: the clients renew an
  expired session and resend with the same key. Same for the per-IP admin-SQL rate limiter.
- Migrations: `pnpm db:migrate` (= `alembic upgrade head`), `pnpm db:migrate:new "<msg>"`
  to autogenerate, `pnpm db:migrate:status` for current revision. `env.py` reads
  `DATABASE_URL`.
- **A migration must also work with the code that is already live.** A deploy
  migrates first and replaces the containers after, so the old version runs on
  the new schema for a moment, and keeps running on it if the deploy fails
  there. Add columns as nullable or with a server default. Drop or rename one
  only in a later pull request, once no live code uses it.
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
- Tables also include `feature_flags` (boolean toggles). `app_settings` is still in
  the database but unused: it held the removed `flight_provider` setting.
- `PriceSnapshot.raw_data` is a JSONB column kept for debugging — query it when a
  tracked price looks wrong. `PriceSnapshot.provider` marks which source
  the snapshot was fetched from (backfilled from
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
- **A hotel is its property, not its name** (`services/hotel_identity.py`). `stable_key` is `h2:` and the number
  inside SearchApi's `property_token`; the token itself changes between searches. Two hotels can share a
  name, so never match one by name. `h1:` (the name) is left for older sources and made-up prices. A pick
  saved by name has no price: at start the API gives it the one property its checks listed under that name,
  and with two, or after a date comparison, it waits for a new pick.
- A check reads at most 60 hotels of a city's thousands, so a picked hotel is asked for by itself in place of the
  third page (`search_hotels(picked=...)`): the same number of searches. Its price always comes from there, listed
  or not, because the list's can differ and would look like a drop (`raw_data.hotels.picked` says so, and alerts
  don't compare across it). Its token is written from its key
  (`property_token`). A trip that wants a view is the exception: only the list says what a hotel's views are, so an
  unlisted pick has no price there. The picked hotel passes the star filter whatever its stars.
- The worker prices the picked hotel wherever it ranks (`_cheapest_and_pick`), and
  an any-drop alert compares with the last check that lists it. Changing the pick
  drops alerts still waiting for the digest.
- After a purchase the clients still save a trip budget as `trip_total` (the typed
  price plus what was paid), so undoing the purchase brings the budget back.
- `trip.alert` is the alert in force after any purchase (`threshold_value` null:
  any drop); clients read it, not `notification_prefs`, to show the alert.
  `trip.alert_blocked` says why no alert can reach the user (`services/alert_reach.py`,
  which must match what the worker sends).

## Flights compared on the chart

`trip_compared_flights` holds up to three sets of flights a trip's chart draws beside the tracked ones
(`services/compared_flights.py`, `routers/compared_flights.py`). It is only a choice of lines: no total, alert or
verdict may read it. Their prices come from `snapshot_ticket_fares`, same search only, and a day without a fare stays
empty. `snapshot_ticket_fares.flights` keeps when each listed flight flies, because the lists themselves are pruned.

## The receipt

`receipt` on the trips list and trip detail (`services/receipts.py`) is what the trip costs the whole party:
today's quotes, what was paid, and the costs the user adds with `PUT /v1/trips/{id}/extra-costs`. The
`trip_receipt` flag (off) hides it and refuses edits; what was saved stays. The screens wait for the design.

- **Only quotes are prices.** Added costs live in `trip_extra_costs`, and no price, history, verdict or alert
  may read that table: an edit must never look like a price drop.
- `add_receipts` works it out from what is stored, for every route that answers with a trip, so the list and the
  trip page always agree. A new such route calls it too.
- **A quote is the newest check's, for the flights and hotel of now.** After a changed pick, date or traveler it
  is `no_price` until a check has answered, even where the page still shows an older price with its date.
- A tracked side without a price leaves `tracked_total` and `estimated_total` empty. Never total the other side alone.
- `alert_price` is what the worker compares with the alert (`evaluate_notifications_activity`); change both together.
- `next_check_at` (`checks_due.next_checks`) follows the same rules as the daily run and its retries. Say that
  time, not "every day". While the daily run is under way, a trip it hasn't reached yet says the day's first retry.
- An emptied list keeps its row, so an old request that arrives late meets a revision it doesn't know (409).

## Hotel cancellation deadlines

`PUT` and `DELETE /v1/trips/{id}/purchases/{purchase_id}/cancellation` (`services/hotel_cancellation.py`)
keep until when a booked hotel can be cancelled for free; trip detail carries it as `hotel_cancellation`.
The web and mobile forms live in `components/trip-detail/purchase-sheet.tsx`, behind `trip_detail_v2`.

- **Only the user's own answer counts**: day, time and the hotel's time zone. SearchApi's
  `free_cancellation_until` is a day without a time. It may be shown as a hint and never saves a deadline.
- Marking a hotel as bought may carry its deadline (`PurchaseCreate.cancellation`). Both are saved or neither is.
- `reminder_channels` on trip detail says what can reach the user now. The form shows it, so nobody counts on
  a reminder that has no way out.
- The cutoff is kept as typed (`cutoff_local`, `time_zone`) and as a moment (`cutoff_at`). A time the clocks
  skip is refused, and one that comes twice needs `repeated_time`.
- Reminders are due 72 and 24 elapsed hours before. Times already past are never written. An edit replaces
  the pending ones and keeps the sent ones.
- `revision` changes on every save, and an edit or removal made from an older one is a 409. Repeating the same
  save is fine. A removal leaves a new one on the purchase (`cancellation_revision`), and saving again
  has to send it, so a late copy of an earlier request can't erase or bring back a deadline.
- The `hotel_cancellation_reminders` flag (off) only stops new deadlines. Saved ones can still be changed
  and still remind: turning it off must not silence a reminder someone counts on.

## Error handling

- A global exception handler returns **RFC 7807 Problem Details** JSON.
- `/health` is a liveness ping; `/ready` checks database, Redis, and Temporal and
  returns 503 if any dependency is down (used by the prod compose healthcheck), and the
  `revision` that is running (set when CI builds the image).
  The same handler also answers at `/v1/ready`: the public tunnel only routes
  `/v1/*` to the API, so that is the path the outside uptime check
  (`.github/workflows/uptime.yml`) probes.

## Account deletion

`DELETE /v1/users/me` (cookie + CSRF, or bearer) permanently deletes the caller:
`services/account_deletion.py` removes every row tied to the user in one
transaction, then (best effort) drops their Redis keys, which revokes every
refresh token, cancels their running workflows and drops their own spend counters
(`spend.forget_user`). The day's ledger keeps the amount under `deleted`, and the
app-wide limits still count it. It returns 204 and clears the auth cookies.

- **Deleting a trip cancels its work too**, by route or by chat
  (`trip_workflow_ids`, read before the rows go, then `cancel_workflows`).
- **A new counter keyed by user id must be cleared in `spend.forget_user`**: the
  public page says nothing is kept beyond what it lists.

- **`USER_OWNED_TABLES` must list every table reachable from `users` by foreign
  key.** The deletes are explicit and ordered children-first rather than relying
  on `ON DELETE CASCADE`, because the SQLite test DB does not enforce foreign
  keys. `test_every_user_linked_table_is_covered` fails when a new table
  with a user or trip FK is missing from the list: add it there (before its
  parent), not to a test allowlist.
- Langfuse traces go within a day: the worker's daily job deletes those whose
  account no longer exists (`apps/worker/CLAUDE.md`, "Chat records"), and all of them after
  three weeks. Axiom logs and backups are **not** purged. The public
  `/account-deletion` and `/privacy` pages (`apps/web/src/app/(legal)`) must
  match what is deleted. They still say Langfuse records stay until someone emails;
  update them once the daily job has run in production.

## Auth, CORS, CSRF

- Google and Apple sign-in, no local passwords. A user has `google_sub`,
  `apple_sub` or both. `services/sign_in.py` decides whose account a sign-in opens:
  by the provider's id, then by email when the provider vouches for the address
  (`Identity.email_is_proof`). Google does that only for `@gmail.com` and for
  addresses it hosts (the `hd` claim); `email_verified` alone is not enough.
- **People can't connect two sign-ins themselves** (removed 2026-12-30, on web and
  mobile). Accounts that already have both keep both.
- **A sign-in with no account gets one at once**, if the allowlist and the sign-up
  limits let it in. The "Create a new account?" question was removed on 2026-12-31
  (the owner's call), so the terms and the privacy policy are linked beside the
  sign-in buttons. Someone who pays and then uses a hidden Apple address gets a
  second account with no subscription.
- Apple (`core/apple_auth.py`, `routers/apple_auth.py`) is off, and its button hidden
  (`GET /v1/auth/options`), until `APPLE_TEAM_ID`, `APPLE_KEY_ID` and
  `APPLE_PRIVATE_KEY` are set. Its callback is a cross-site POST, so the state
  travels in its own cookie and the path is exempt from CSRF checks. Deleting an
  account revokes its Apple tokens, which are stored sealed.
- **Sign-in allowlist is enforced continuously, not just at sign-in.**
  `AUTH_ALLOWED_EMAILS` / `AUTH_ALLOWED_DOMAINS` are re-read by `get_current_user`
  on **every authenticated request** and by `/v1/auth/refresh` before it mints a
  replacement token (which also drops the stored session). Removing an address
  therefore revokes that user on their next request. This matters because a
  refresh rotates in a *fresh* 30-day expiry every time: without the re-check a
  removed user stayed signed in indefinitely, and the allowlist is the app's only
  membership concept. Mirrors showbook's `resolveTrpcSession`.
- **App Review's sign-in** (`core/review_access.py`, `POST /v1/auth/review`) is a username and
  password, 404 until `REVIEW_SIGN_IN_PASSWORD` has 24 characters. It opens two accounts with
  addresses at `review.invalid`, made on sign-in: one with example trips
  (`services/example_trips.py`: made-up past prices marked `mock`, then real checks), one that has
  to subscribe. `is_admitted` lets them in only while the password is set, whatever the allowlist says.
- The Authlib OAuth `state`/`nonce` cookie (`vpt_oauth_session`) is configured
  explicitly rather than on Starlette's defaults: `Secure` in production,
  10-minute lifetime, and signed with `OAUTH_SESSION_SECRET_KEY` when set so it
  doesn't share `SECRET_KEY` with the JWTs.
- `users.google_email` and `users.apple_email` hold the address each one's latest sign-in proved
  (`Identity.proven_email`): none for a hidden Apple address or one Google doesn't host. Only the
  Pinpoints link uses them, so don't read them as the account's address. Accounts from before it have none until they sign in again.
- `POST /v1/internal/entitlement` (`services/bundle.py`) tells Pinpoints' server whether a trial or
  subscription is running, asked by a keyed hash of a proven address. Off (404) until
  `PINPOINTS_TOKEN` and `PINPOINTS_EMAIL_SECRET` are set, which waits for both privacy policies. Accounts
  that never pay, blocked accounts and test purchases in production include nothing. It is under `/v1` because the
  tunnel sends only that to the API.
- **Pinpoints keeps an answer until `access_until`, so it is told of an early end** (`bundle.including` before the
  commit, `bundle.tell_ended` after it): a failed payment, a refund, a withdrawal, a deletion, an account turned off and
  a proven address that changes. New code that can end a plan, or that writes those two columns, does the same. It is sent
  in the background with a few tries (`clients/pinpoints.py`); Pinpoints' daily question finds what is lost, and what
  changes by a setting (`AUTH_BLOCKED_EMAILS`). With two plans, the
  one left may end sooner than Pinpoints knows: the message then has that end (`access_until`), and Pinpoints must only
  ever move its own end earlier by it (its server has to read that field before the secrets are set). Never log the hash.
- A web sign-in that Google or Apple can't finish goes to `/?error=google` or
  `/?error=apple`, never to a JSON error. A wrong state, a used code and Google's own
  refusal are warnings (`auth.google.state_invalid`, `.code_rejected`, `.refused`);
  anything else is `auth.google.exchange_failed` at error, because it is ours to look at.
- OAuth callbacks need a public URL (the server opens no web ports) — a
  Cloudflare Tunnel fronts ingress; callback URL is
  `https://<domain>/v1/auth/google/callback`, and `/v1/auth/apple/callback` for Apple.
- **CORS:** `CORS_ALLOWED_ORIGINS` is a comma-separated allowlist
  (`settings.cors_allowed_origins_list`). In prod set it to the single web origin.
  Methods and headers are pinned to explicit lists (`GET/POST/PUT/PATCH/DELETE/OPTIONS`;
  `Content-Type`, `X-CSRF-Token`, `X-Idempotency-Key`, `Authorization`) — wildcards
  are spec-invalid alongside `allow_credentials=True`.
- **CSRF:** state-changing requests require a CSRF token (see `middleware/csrf.py`);
  without one the answer is 403. `/v1/admin/` is exempt because it authenticates with a
  bearer token instead. Middleware must return its refusals: a raised error misses the
  app's error handlers and becomes a 500.
- **Security headers:** `middleware/security_headers.py` is registered as the
  outermost layer and stamps every response with `X-Content-Type-Options`,
  `X-Frame-Options: DENY`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`,
  `X-Permitted-Cross-Domain-Policies`, and a locked-down `Content-Security-Policy`
  (`default-src 'none'`; skipped for the dev-only `/docs`, `/redoc`, `/openapi.json`).
  HSTS is emitted in production only.

## Rate limiting & caching

- Redis holds idempotency keys, rate-limit buckets, quota counters, refresh
  tokens, a day's route insights, and recent flight searches (below).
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
request quotas **fail open** on a Redis error; the app's count of SearchApi searches
(`incr_and_check_global_budget`) and the spend meter in the next section do not. Always on (like the per-minute limiter); there is no
on/off flag — set a limit very high to effectively disable it.

**This module is an adapter over the `mcp-budget-governor` library** — the
design was extracted from here into that package and adopted back. The Lua, the
key scheme, and the gated/ungated counter semantics live in the library (tested
there against fakeredis executing the scripts for real, plus a real-Redis CI
job); `quota.py` keeps vpt's public function signatures, fail-open request quotas,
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
- **Global backstop** — a per-UTC-day counter of paid spend (`paid_usd`), counted
  at the clients so the worker's scheduled refreshes are covered too. It is
  **derived, not configured**: `MAX_USERS` x `USER_DAILY_USD_CAP` dollars.
  For capped users it cannot bind before the per-user limits do unless
  accounting is wrong somewhere, which is what it is for. Exempt accounts
  are the exception: they skip the per-user limits but still draw on the
  backstop, so heavy exempt use can trip it for everyone. When it trips, the chat middleware
  rejects new work (503 `GlobalBudgetExceeded`) and the clients raise
  `GlobalBudgetExceeded` so in-flight chat (SSE error chunk) and worker
  activities (non-retriable Temporal error) stop. Logged at WARNING as
  `budget.breaker_tripped`.
- **Residual risk:** the per-minute limiter and the request-count quotas still
  fail open on a Redis error. Spending does not: see the next section.

### Plans (`app/services/accounts.py`, `app/core/plans.py`)

Everything here follows the `subscriptions` flag (default off). While it is off every
account is `free` with the limits from before.

- **States:** `free` (exempt accounts, and every account made before the flag went on:
  `users.free_access`, and the emails in `FREE_ACCESS_EMAILS`, a secret setting: `.env.example`
  says which addresses work and what to check first; never put one in code, tests or a pull request.
  Their sign-ins are logged with `free: true`, which the money dashboard leaves out; so are those of
  `TEST_ACCOUNT_EMAILS`, which gives no access), `new`, `trial`, `subscribed`, `ended`. They are
  worked out from stored dates on each read, so nothing runs when one ends. A trip is
  never paused for its owner; its checks stop and start again.
- **The lock:** a `new` or `ended` account gets 403 `subscription-required` from every trip,
  chat, insights and booking route (`require_open_account`, set in `main.py`). It can
  still read its plan, sign out, change preferences and delete itself. Trips and history
  are kept, with a gap for the locked days. Put a new user-facing router behind it too.
- **Trips:** only `active` and `error` trips count toward a plan's limit. Creating or
  resuming one goes through `hold_room_for_trip`. An account that had more before its plan
  keeps them, and only the oldest ones the plan covers are checked.
- **A trip is refused when its daily checks would not fit** (`services/capacity.py`): over a
  31-day month of the plan, in what is left of the current one, in the owner's
  `USER_DAILY_USD_CAP`, in the app's
  `SEARCHAPI_DAILY_SEARCHES` with every other trip, or in what is left today for the checks
  still to run (these last two hold for free accounts too). While Redis can't say what is left,
  a dearer change gets 503 and nothing is saved. Any route or chat tool that can make a check dearer calls `capacity.measure` before
  the change and `room.check()` before the commit. A change that needs no more than
  before always passes, and so does a pause. Flights count as not picked, because clearing a
  pick makes a check dearer and is never refused. Every limit keeps 5% for repeated searches
  (`plans.RETRIES_KEPT`). `trips.capacity_refused` logs which limit it was. Three trips of 9
  searches fit a subscriber, three of 10 or two of 14 don't (`tests/services/test_capacity.py`).
- **The trial** is the store's own (Apple, Stripe), with payment details taken first, so a
  new account pays or starts a trial before it can use the app. `subscriptions.is_trial`
  marks it. `used_trials` keeps a keyed hash of each sign-in identity and outlives the
  account, so Stripe can be told to skip a second trial. Apple decides about its own.
- **Allowance:** `billing_subject` builds the `spend.Subject` for a request, with what
  the plan allows this period. `reserve_paid` takes each call from it first. What the
  coming daily checks need is kept back: each covered trip's own `plan_check`
  (`services/check_plan.py`) for every day until the period or the trip ends, and
  `RETRIES_KEPT` on top, less where a new trip's first check needs it. Searches
  today's scheduled checks still need (`Subject.kept`) are held back from chat's dollars too. It is worked out on each request, so edits count at once. A
  plan longer than a month gets one allowance a month, counted from its first day (`usage_window`). Only a subject with `daily_check` may use
  it. Use `billing_subject`, not `spend.subject_for`, in anything that can reach a paid
  API: it raises `SubscriptionRequired` (403) for a locked account.
- `GET /v1/account/plan` is what the clients show.

### Payments (`app/services/billing.py`, `app/routers/billing.py`)

Stripe Checkout on the website, Apple's own purchase in the iPhone app, and RevenueCat
joining the two under the account id. VPT is the reference for the other apps on the
same Stripe account; the shared plan is `projects/release/plans/2026-12-30-stripe-standard.md`
in the brain repo. **Off** until `BILLING_MODE` is `test` (Stripe's sandbox, refused in
production) or `live` (refused outside it) *and* the `subscriptions` flag is on.

- **The store's own record is the only truth:** Stripe itself for the website, RevenueCat for
  Apple. RevenueCat refuses to read a Stripe subscription whose payment failed and goes on
  calling it healthy, so nothing it says about Stripe is used, except that news of a refund makes
  us look at Stripe's charge. In Stripe only `trialing` and `active` count. A purchase, both webhooks, the app
  after buying (`POST /v1/billing/refresh`) and the worker's recheck all end in
  `billing.refresh`, which reads both and overwrites our rows. An event only says that
  something changed. Never write a `subscriptions` row anywhere else.
- **A purchase missing from RevenueCat's answer has not ended**: the record is listed by product
  id, so one can hide another. Its row runs to its own end, except an App Store row after a
  `TRANSFER`.
- **Never sell twice.** `start_checkout` refuses an account that is open, closes payment
  pages left open, and reads both stores first, for one nobody told us about. While a payment
  can still be fixed it answers 409 `payment-to-fix`: the old one could charge beside a new one.
- **Prices are found by lookup key** (`plans.PRODUCT_IDS`). Never put a `prod_` or
  `price_` id in code, and never give a Stripe product our own id.
- **Stripe's webhook takes `customer.subscription.*`, `invoice.paid` and `charge.refunded`**, and
  passes the news on to RevenueCat. Never `checkout.session.completed` or `invoice.created`: Stripe
  holds the buyer on its page, or renewals, until every app on the account has answered.
- **RevenueCat takes one report of a purchase at a time** and answers 429 to the second. Report only
  through `_report`: it takes a turn in the database, waits 1 and 3 seconds after a 429, stops after 10, and
  leaves `untold_since` on the row when it fails, for Stripe's next try and the worker's recheck.
- **A full refund of the newest payment ends access at once** (`_refund`): saved first, then cancelled
  in Stripe, then reported. `refunded_at` keeps that `subscription_id` closed whatever anyone says later.
  Part of the money, or an earlier month's, ends nothing and logs `billing.refund.ignored`.
- **Checkouts and subscriptions carry `app` and `server`** (`FRONTEND_URL`), and one from another app or server
  is ignored: every server on Stripe's sandbox hears about all of them.
- **Apple's test purchases open the app in production**, because its reviewers buy that way on the
  live server, and so does everyone on TestFlight, for nothing. Two limits (`services/accounts.py`): one allowance a
  calendar month, however often the test subscription renews, and `plans.TEST_PURCHASE_ACCOUNTS` accounts at once,
  those that bought or renewed last, so that a new reviewer always gets in. Each open one logs `billing.test_purchase`, a warning when
  the places are full. An app from the App Store can't make one, so keep TestFlight invite-only: no public link.
  Stripe's test purchases open nothing in production.
- **Late news:** past its end and unconfirmed, a subscription stays open for
  `UNCONFIRMED_HOURS`.
- **A failed payment ends access until it is paid**, in both stores, after the days already paid
  for or the rest of the trial. There is no grace period. `payment_failed_at` only tells the owner;
  it never keeps the app open. `grace_until` in the database is unused, for a later migration to drop.
- **EU and UK** (`core/plans.py`): Cloudflare's country header picks euros, pounds or one of six local currencies, with VAT
  inside the price, and Checkout is always told the currency. It refuses to start unless Stripe's price has exactly the amount and
  tax setting we show. `billing.withdraw` ends the contract at once with the last payment back,
  for 14 days from subscribing and from the first payment, for anyone with a billing address
  there or who pays in anything but dollars.
- **The website sells only in `plans.WEB_COUNTRIES`** (US, EU, UK); `start_checkout` and the
  locked screen refuse the rest, and in `live` everything but `LIVE_COUNTRIES`, a missing country
  too. That is the US alone (Ethan, 2026-12-30: launch without the EU and the UK); the others work in
  test mode. Apple's sales don't look at this.
- **Deleting an account cancels its Stripe subscription first**, and deletes nothing if
  that fails or payments are off. A checkout paid meanwhile is cancelled when it finishes.
  Only the owner can cancel one bought from Apple.
- **`updated_at` is set by hand**, not by the database: dated before `expires_at` it marks a
  renewal that hasn't shown up, which the recheck then asks about again.
- Webhooks answer 200 only once everything is saved, so the sender retries the rest.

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
- **SearchApi searches** also draw on the app's `SEARCHAPI_DAILY_SEARCHES`
  (counter `searchapi_searches`), exempt accounts included. `searches_remaining`
  is what a subject can still make today. Until a day's scheduled checks are done, what
  they need is kept (`services/checks_due.py`, `Subject.kept`): a request, a refresh or a
  sweep can't use the app's searches for anyone's check, nor the dollars of the
  user's own. Only a subject with `daily_check` may. `ensure_search_budget` refuses a
  refresh with fewer than `PRICE_CHECK_SEARCHES` (12) left. Route insights are
  cached per query for 24 hours (`CacheKeys.route_insights`).
- **Fail closed.** The meter is built with `FailMode.CLOSED` and no local
  fallback: if Redis cannot answer, chat, the insights summary, manual refresh
  and searches are refused (`MeterUnavailable`, 503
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
  the lock stops overlapping runs and the search budget bounds the total.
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
  routes like `/v1/feature-flags`: session + CSRF, `ADMIN_EMAILS`-gated):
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
  Groq limit, counting finished calls. `searchapi_searches` is the app's daily
  search limit. `searchapi_searches_month` is SearchApi's own count (`scope: account`) over its own
  billing month, read by the daily health check. A `scope: app` warning sees this app's share only, so add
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
- **`FlightMemory` (`services/flight_memory.py`) stands in for the client** in
  checks and sweeps. It keeps each listed flight's token for 3 days, so a check of
  picked flights asks for its lists and its sellers at the same time (tokens 18
  hours old gave live prices, tried 2026-12-30). It keeps answers for an hour: a
  check after a new pick reuses the lists, never the sellers; the sweep reuses
  both. A refresh and the daily check reuse nothing. A kept token that brings
  nothing, an error or other flights is replaced by a new one, which costs that
  search and its retries.
- **The Book step** (`services/booking.py`) uses the same memory for its lists and
  always asks who sells now. Only `https://www.google.com/travel/` forms are passed
  on as flight links, and `/v1/book/{id}` has its own CSP for that form
  (`form-action https:`, because browsers also check the redirect to the seller). A
  Redis lock makes a second tap wait for the first one's answer. Hotel prices are for
  one room, so they are multiplied by the trip's rooms; with a room type or view set,
  no seller is marked as the tracked price.
- **`searchapi.request.timed`** logs `duration_ms`, `step` (`first_list`,
  `next_flights`, `sellers`) and `answered` for every request.
- **Prices are for the whole party and the whole ticket.** Don't multiply by adults.
- **Separate tickets are hidden** (`separate_tickets=1`) in every fare search. With
  that on, Google sends no price insights, so those take a search of their own.
- **`exclude_basic_economy` only tidies the lists.** Google honors it only for
  economy in the US and Canada, and basic fares exist in other cabins, so the
  tracked fare is always decided by `fare_rules.py` from the seller lookup.
- **"No results" is HTTP 200 with an `error`**, not a failure.
- **Some searches never answer.** After `SLOW_ANSWER_SECONDS` (20) the search is sent
  again beside the first, up to 3 tries, and the first answer counts. Each try uses
  one of the day's searches and stays in the user's spend. `searchapi.slow_retry` logs it.
- **Every search is metered before it is sent:** `SEARCHAPI_DAILY_SEARCHES` for
  the app, retries included, and $0.004 (`FLAT_CALL_PRICES`) to the user's cap,
  given back when the search failed. One that got no answer stays charged: SearchApi bills it.
- **Hotel answers repeat the nights they are for**, and one for other nights than asked is refused.
- Test fixtures are real answers (`tests/fixtures/searchapi/`).
- **Flight numbers are the operating flight's.** A pick saved under a partner's
  number is not found.

`MOCK_PRICES=true` answers from `clients/price_mock.py` instead, with the provider
stamp `mock`. It charges nothing and needs no key.

## Trip drafts (review prices, then track)

`/v1/trip-drafts` (`routers/trip_drafts.py`, `services/trip_drafts.py`) prices a trip before it is tracked, behind the
`journeys_v2` flag, **off**. A draft is an ordinary trip, `paused`, with a `trip_drafts` row beside it, so the detail,
pick and hotel-pick routes work on it and its picks are on the server for every device.

- **Everything that lists or counts trips adds `NOT_A_DRAFT`.** A new such query must too. Edits, status changes and
  purchases of a draft are refused outside its own routes.
- **An edit that changes nothing keeps the picks and sends no search** (`PUT`), unless the last prices are over six
  hours old or never came. Picks go only when what they were
  picked from changes: a flight's route or day, or the hotel's city. Other travelers, cabins or airlines drop the
  old prices and keep the picks; one that is not sold any more reads `pick_not_found`, and the app asks.
- **A pick an edit let go is named until someone answers for it**, on every device (`trip_drafts.dropped_picks`).
  Picking that flight or hotel answers for that one, `POST /{id}/use-cheapest` for all, and `track` is refused (409)
  until then. Each is kept with its leg's id, not its position, and follows it through edits. A flight filled in with
  another one's pick (`assumes`) is no answer; `filled_with` names it.
- VPT's own draft can be opened again for a week after its end: `POST /v1/trip-drafts` with `continues`, picks included.
- **A confirmation works once.** `X-Idempotency-Key` on `POST /v1/trip-drafts` (required from Pinpoints) is saved with
  the draft it made. Sent again it returns that draft, or 409 `draft-confirmation-used` once the draft was tracked,
  discarded or replaced, and never starts a check. A new confirmation of the same trip needs a new key.
- **`POST /{id}/track` checks the draft first and saves everything at once.** With `pause_trip_id` it pauses that trip
  in the same commit, so an expired draft or a refusal leaves it tracked. Asking twice makes one trip. `PATCH /v1/trips/{id}/status` takes
  `pause_trip_id` too, for resuming a trip in another's place, and says in `meta.paused_trip_id` whether it was paused.
- **A draft sends no alert**: its alert settings wait in the draft row, because a trip with a rule sends it.
- One draft per user. It lasts a day, or 30 minutes from arrival when it came from Pinpoints. The daily run deletes old ones.

## Comparing dates for a round trip

`services/compare_weeks.py` finds the cheapest dates in a window of up to 60 days
(3 to 14 nights, `services/compare_dates.py`). `services/comparisons.py` saves it
and `/v1/comparisons` serves it, both behind the `compare_weeks` flag, **off**. The website
and the app call the page Best Week Finder, and Nearby Dates when it starts from a trip.

- **Two steps.** SearchApi's price calendars give an estimate for each day to leave.
  The best three are then priced like a tracked trip (`price_ticket`, the fare
  rules, the hotel's sellers) and ranked again. Only those may be tracked. A price
  nobody knows stays None, apart from "no flights".
- **The hotel follows the flights:** check-in on the local day they land. The
  estimate can't know that, so it counts a night too many after an overnight flight.
- **A hard limit on requests**, repeats included: 25 with a hotel, 18 without
  (`searchapi.Searches`). A date that fails gives its place to the next if enough are left.
- A named hotel needs its name and its token. A name alone is a 422, because nothing looks it up.
  The saved name is the one Google gives the token, and without one the week isn't verified.
- SearchApi prices one room, so a hotel's total is that times the rooms.
- **It runs in the worker** (`CompareWeeksWorkflow`), once: its searches are paid for, so one
  cut short is closed with what it had and never started over. Each step is saved, so a page opened
  again or on another device (`GET /newest`) picks up where it is.
- **One at a time for each user.** The same request while it runs, or within an hour of a good
  answer, returns the same one and costs nothing.
- **A plan counts only one that found a week** (`Plan.comparisons`, at most). The real limit is the
  searches that daily checks leave, so `comparisons.left` can be lower, and no screen may promise a number.
- **A week becomes an ordinary trip once** (`POST /{id}/trips`), through `add_trip`, with its flights and
  hotel picked and the priced nights as its stay. The row lock makes a second tap wait for the first.
- `POST /cost` says what a search would use before it starts, without starting it: the days to leave,
  whether it is free because the same one was just made, and why it can't run. `GET /nearby/{trip_id}`
  gives the search a tracked round trip would start from, its picked hotel included, and its tracked price with the day it was found.
- After a day the search and its result are emptied, at the next daily check. The row stays 70 days for the count.
- `comparison.ended` logs how each ended (`finished`, `partial`, `abandoned`), its searches against the
  planned number, and how long it took.
- **A saved week is checked against its comparison** (`services/compared_trips.py`): what was saved, and for a
  day after the comparison, what each price check priced. `comparison.mismatch` (error, `alert: urgent`) means a
  bug showed the traveler something else; `differs` names what. A price that moved, sold-out flights and a trip
  its owner changed are not mismatches. A price counts only when it is about double or half within an hour for the
  same fare. `comparison.matched` (info) carries how many times the compared price the new one is, and
  `comparison.unpriced` (info) names a side without a price.

## Trips as legs and tickets

Multi-city trips are written as legs: `POST`/`PATCH /v1/trips` take `legs`
(1 to 6, in date order) and fill the summary columns from them. One leg is a
one-way and two reversed legs are a round trip; anything else is a
`multi_city` ticket, refused while the `multi_city_trips` flag is off. A
`PATCH` without `legs` that changes a multi-city trip's route gets 422 "Update
the app to edit this trip's flights.".

Hotel prefs carry `check_in`/`check_out` (default: first and last flight dates,
`stay_dates` in `services/trip_legs.py`), and insights match a hotel series on
that stay. Each snapshot records the nights it priced
(`raw_data.hotels.check_in`/`check_out`); one that recorded none was priced for
the flight dates, so a trip with its own hotel dates doesn't compare with it.

`services/hotel_search.py` decides whether a check answered the hotel question the
trip asks now (nights, city, rooms, adults, stars, room types, views; hashed into
`raw_data.hotels.search`). An edit to any of them starts a check on an active trip.
Until one has answered, the list, trip detail, SSE and the insight cards show no
hotel price and no total, `TripDetail.hotel_check` says `checking` or `waiting`,
and `hotel_offers` leaves out that check and every one behind it. The stored prices
of old checks stay: the charts count a missing hotel as $0. A new hotel setting that
changes the price must join `hotel_search_key`.

## The verdict

`services/insights.py` is the only place that judges a price and words it. The
trips list (`TripInsight.verdict`), trip detail (`TripDetail.verdict`), the
summary and the assistant all show its words, and the clients only pick a color
and an icon by `action`. It compares the total of the trip's current picks with
the days that priced the same picks and with Google's usual fares for the route.
It gives no
advice when the newest check missed a tracked side, or when the trip is paused or
past. Under `VERDICT_MIN_DAYS` (14) of history it says so and judges by the usual fares
if it has them. Bump `INSIGHTS_VERSION` when the words change, since the summary
is cached.

**The model never gets raw price history.** Given a list of past prices it gave an
old one as today's, or another trip's. `list_trips` and `get_trip_details` return
finished text from `price_facts` (`services/trip_chat.py`): the current price, the
low, the change over a week and the page's advice, all read from the insight card, so
chat and the trip page can't disagree. Each day's prices come only when the user asks
(`include_daily_prices`). Give a new tool finished prices too. The prompt's "Prices"
section forbids arithmetic and predictions. A new tool also needs plain words in
`lib/tool-labels.ts` on both clients.

`POST /v1/chat/messages` takes an optional `trip_id`, the trip whose page the
chat is on. It is looked up among the user's own trips, and
`services/trip_chat.py` adds that trip's verdict and what changed this week to
the prompt.

## Offers in saved snapshots

`services/offers.py` reads the offers of every snapshot ever saved, so it still
parses the earlier sources' shapes (Skiplagged, Kiwi, fast-flights). Keep those
parsers while such rows exist.

- `flight_number` is contractually the full carrier-prefixed designator
  (`"AS3361"`). Normalize a source's differences here so web and mobile render
  `/v1/*` fields as they are and never re-derive them (`carrier_code +
  flight_number` double-prefixes).
- **Stops count every leg.** An offer is nonstop only when every leg is
  (`leg_stops()` in `schemas/flight_search.py`): `stops` is the most stops on any
  known leg, beside `outbound_stops` and `return_stops` (`None` for a one-way
  search, or a return that isn't itemized). The chat `search_flights` tool then
  reports `stops: None` with "return stops unknown" rather than calling it nonstop.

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
  (no-op otherwise). `app/core/telemetry.py` wraps the SDK and its tests run the real
  package, so an SDK upgrade that breaks tracing fails CI. App logs ship to **Axiom** via `app/core/observability.py`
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

## Commit scope

Use `feat(api): …`, `fix(api): …`, etc. (Conventional Commits).
