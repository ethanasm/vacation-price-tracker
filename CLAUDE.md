# AI Assistant Instructions

This file provides guidance to AI coding assistants when working with code in this
repository. It covers **repo-wide conventions only** — app-specific detail lives in
per-app guides (see below).

**Supported AI Assistants** (via a symlink to this single source of truth):
- Claude Code — `CLAUDE.md`
- OpenAI/agentic tools — `AGENTS.md` → `CLAUDE.md`

## Per-App Guides

Each app has its own `CLAUDE.md` with the detail for that surface. **Read the
relevant one before working in an app:**

- [`apps/web/CLAUDE.md`](apps/web/CLAUDE.md) — Next.js frontend (file naming, flight
  rendering, lockfile rule, debug-web).
- [`apps/api/CLAUDE.md`](apps/api/CLAUDE.md) — FastAPI backend (owns the DB,
  Skiplagged client, LLM/MCP tools, **`POST /v1/admin/sql`**, auth/CORS/CSRF).
- [`apps/worker/CLAUDE.md`](apps/worker/CLAUDE.md) — Temporal workflows
  (PriceCheck/RefreshAll/Optimizer, post-fetch filtering).
- [`apps/mobile/CLAUDE.md`](apps/mobile/CLAUDE.md) — Expo app (Expo Router screens,
  REST/JWT auth bridge, Aurora design tokens, Maestro e2e flows, `apps/mobile/lib/**`-scoped
  coverage gate).

## Project Overview

Vacation Price Tracker is a full-stack web app that tracks flight and hotel prices
for specific vacations using AI-powered chat and distributed workflows. Users
monitor price fluctuations and get notified when costs drop below custom thresholds.

**Architecture:**
- **Frontend:** Next.js 16 (App Router), Tailwind, shadcn/ui (`apps/web`)
- **Mobile:** Expo SDK 58 + Expo Router (`apps/mobile`) — iOS + Android.
- **Backend:** FastAPI (Python 3.12), SQLModel/PostgreSQL — owns the DB (`apps/api`)
- **Orchestration:** Temporal SDK for Python (`apps/worker`)
- **Auth:** Google OAuth 2.0 only (no local passwords)
- **LLM:** Groq (GPT OSS 120B) with MCP tool integration

## Cross-platform parity

Vacation Price Tracker ships on **web** (Next.js, `apps/web`) and **mobile** (Expo, `apps/mobile`). User-visible features reach parity on both surfaces unless a platform constraint genuinely prevents it. **When you change one surface, make the matching change on the other unless the change is explicitly scoped to a single surface.**

Before finalizing a change, ask:
- **Trip screens** — trip list, trip detail (the interactive selection→total→chart), create-trip, and settings have web + mobile twins (`apps/web/src/app/trips/**` ↔ `apps/mobile/app/**`). A change to one needs the mirror on the other.
- **Assistant chat** — the Groq assistant exists on both (`apps/web/src/components/chat/**` ↔ `apps/mobile/app/(tabs)/chat.tsx`).
- **Notification / threshold settings** — both surfaces expose them; new options need rows on both.
- **API / schema change** — a new or changed `/v1/*` endpoint or schema affects both clients; regenerate the OpenAPI types consumed by web (`apps/web/src/lib/api/types.ts`) AND mobile (`apps/mobile/lib/api/types.ts`).
- **Observability event** — keep the web telemetry relay and mobile telemetry consistent.

If you intentionally scope work to one surface (e.g. ship web first, mobile follow-up), **say so explicitly in the PR body** and track the second-surface work durably — don't ship asymmetric features silently.

## Data Provider Strategy

**One paid source: SearchApi** (searchapi.io), for every flight, multi-city
ticket and hotel, on when the `flight_provider` setting is `searchapi`. Decided
2026-12-29: one consistent source instead of a mix of free ones, with no backup.
Everything under "Earlier sources" below is being removed in its own PR; don't
build on it.

- **A price is a fare someone sells for exactly those flights**, on one ticket
  (`services/searchapi_pricing.py`): list flight by flight, then ask who sells
  the ticket. Nothing is estimated, and the lowest price in a list is not the
  tracked price, because it can be a basic fare or an unknown agency's.
- **The trip's settings decide which fare** (`services/fare_rules.py`):
  `include_basic_fares` and `include_agency_fares`, both off by default. Show
  an unknown seat rule as unknown.
- **When SearchApi fails**, save no price, keep showing the last one with its
  date, and check again later (`RetryFailedChecksWorkflow`). Never fall back to
  another source.
- **Prices from before the switch are a separate series** (the source is part of
  `flight_basis_key`), and changing a fare setting starts a new one.
- **Stay inside the plan:** 10,000 searches a month, so `SEARCHAPI_DAILY_SEARCHES`
  (320) a day for the whole app. Every search is charged before it is sent. The
  daily sweep of other combinations goes cheapest first and is bounded, so not
  every combination has a price every day.

### Earlier sources

**Hotels** come from the **Skiplagged MCP** (`https://mcp.skiplagged.com/mcp`) —
a public endpoint, no API key, no documented rate limit
(`search_hotels`/`search_hotels_all` + `get_hotel_details`).

**Flights** come from one of three providers, selected at runtime by the
`flight_provider` app setting (DB `app_settings` table, values
`skiplagged` | `kiwi` | `fast_flights`, changed via
`PUT /v1/admin/settings/flight_provider` or the Settings-page three-way
switch — no redeploy):

- **Skiplagged MCP** (default): chat tools use single-page `search_flights`;
  the tracking worker uses `search_flights_all` (the first 100 results,
  all Skiplagged serves). Flight numbers are parsed from the `id` string. Cabin is
  supported natively via the `fareClass` argument
  (`basic-economy`|`economy`|`premium`|`business`|`first`, default `economy`);
  our `CabinClass` maps onto it in `CABIN_CLASS_TO_FARE_CLASS`.
- **Kiwi.com MCP**: `https://mcp.kiwi.com/` — public, stateless, no API key.
  Returns structured per-segment data (carrier, flight number, times,
  durations, stops, cabin class). **Pagination is the one thing it genuinely
  lacks** — no `limit`/`offset`/`page` argument, ~15 itineraries per search.
  Sorting and stop filtering it *does* support (`sort`,
  `max_sector_stopovers`, plus `select_airlines`/`exclude_airlines`); we apply
  those in memory anyway, which is a missed optimization, not a limitation.
  Added when Skiplagged's flight-search backend began returning sustained 429s
  (July 2026).
- **fast-flights** (Google Flights scraper via the `fast-flights` PyPI
  fetcher + our extended page parser): no API key; one ranked page per query
  (both page sections parsed), structured segments **with real flight
  numbers**; round-trip searches list outbound options priced at the
  round-trip total, so the tracking path adds a reverse one-way query and
  attaches same-airline return options per offer (2 calls per round-trip
  refresh). Optional `FAST_FLIGHTS_PROXY` env for its outbound requests.

**Multi-city tickets** come from **ITA Matrix** (`apps/api/app/clients/ita_matrix.py`),
the only free source that prices several slices as one ticket, the way a
multi-city trip is booked. It is **unofficial**: the client calls the batch
endpoint the `matrix.itasoftware.com` page itself calls, with the public
browser key from the page's script bundle. No cookies and no bot-check token
are sent; if Matrix starts asking for one, the answer is to stop, not to forge
it. A Matrix failure marks the ticket failed. It is never priced from another
provider, because no other free source sells the same ticket. One-way and
round-trip tickets keep the `flight_provider` chain above. The
`multi_city_trips` feature flag (default on) gates both the Matrix provider and
the multi-city screens; with it off a multi-city trip's flights are paused and
its hotel keeps updating. Matrix calls draw on the same per-user
`PROVIDER_DAILY_CALLS_PER_USER` budget and their own `matrix_calls` global
backstop. A manual live check, not run in CI:
`PYTHONPATH=apps/api uv run python apps/api/scripts/check_matrix.py`
(it charges no one and needs no Redis).

Every `price_snapshots` row carries a `provider` marker naming the flight
provider it was fetched from, exposed on `/v1/trips/{id}` snapshots. The web
and mobile price charts plot plain day dots and name a day's provider only in
the point's tooltip / scrub popup ("via Kiwi"). Per-provider marker shapes and a
"Source" legend were dropped in 2026-12 to declutter trip detail.

Client details: [`apps/api/CLAUDE.md`](apps/api/CLAUDE.md).

**Provider-specific metadata is normalized at the source.** Offer/segment
metadata (flight numbers, carrier fields, durations, timestamps) can differ in
shape between providers. Fix those differences in the API's provider mapping
layer (`apps/api/app/services/offers.py` parsers + the clients) — or gate the
handling by provider there when normalization isn't possible — so `/v1/*`
schemas present ONE provider-agnostic contract. Never patch around a provider
quirk in the web/mobile UI: clients render fields as-is. Canonical example:
`FlightSegment.flight_number` is always the full carrier-prefixed designator
(`"AS3361"`); clients must not concatenate `carrier_code` with it (that
renders "AS AS3361").

**Provider dispatch is centralized, and fails over.** Both call sites — the
chat tool's single page and the worker's full tracking sweep — go through
`search_flights()` in `apps/api/app/services/flight_provider.py`, which takes one
provider-agnostic `FlightSearchRequest` and passes each provider only the
arguments it accepts.

With `failover=True` the `flight_provider` setting is the *preferred* provider,
not the only one: a rate limit or transient failure moves down
`failover_order()` (preferred first, then the rest) via
[`provider-router`](https://pypi.org/project/provider-router/). A spend stop
(`GlobalBudgetExceeded`, the user's own `DailyLimitReached`, or an unreachable
meter) is route-terminal — the router aborts rather than spending more against
the limit that just tripped. The exception is a used-up per-user **Google
share**: it limits one provider, so it counts as a rate limit and fails over. **The tracking sweep opts
in; the chat search does not** — the worker runs unattended overnight, while a
chat user is right there and can ask again. The answering provider lands on
`FlightSearchResult.provider` → `price_snapshots.provider`, so a failover is
visible in the price history rather than looking like the market moved (and
`evaluate_notifications_activity` suppresses the drop comparison across it).
The clients are interface-compatible on their *results* but not their *inputs*
(`CAPABILITIES` records the gaps; today all three honor cabin, so there are
none), and such gaps are silent at the client boundary — a dropped constraint
returns a price for a different question rather than an error. A constraint the active provider
cannot honor is therefore logged as `flight_provider.constraint_dropped`
(WARNING). Add a new provider's parameter set to `CAPABILITIES`, not to a call
site.

**Per-ticket pricing (`multi_city_trips`).** A trip is ordered legs grouped
into tickets (`trip_legs`, `trip_tickets`; a ticket is `one_way`, `round_trip`
or `multi_city`). With the `multi_city_trips` flag on (the default), a trip
priced by ticket (`pricing_path = "legs"`) runs `price_ticket_activity` once
per ticket instead of the trip-level fetch, saves one `snapshot_ticket_prices`
row per ticket and one `snapshot_leg_offers` board per leg, and the clients
show one row per flight with a saved pick. With the flag off, the worker
prices the trip as before and the clients show the list of combinations; the
legs, tickets and picks stay stored, unused, until it is turned back on.

- A **one-way ticket** asks the `flight_provider` setting with failover, as the
  trip-level fetch does.
- A **round-trip ticket** asks Google (fast-flights) first, whatever
  `flight_provider` says: the round-trip page prices outbounds `from`, and the
  return list for the chosen outbound (picked, else the cheapest) prices each
  return as the round-trip total. When Google fails it falls back to
  Kiwi, not Skiplagged, whose round trips are two tickets or name no return
  flight. Every price is a fare listed for exactly those
  flights; a pick that is not listed is `pick_not_found`, never estimated.
- **A round trip's price is one ticket.** Google and Skiplagged mix in two
  one-way tickets added together, often $65 to $190 less and not sold as a round
  trip. Google is asked to leave them out (`one_ticket=True`), Skiplagged's are
  dropped by their mark, and Kiwi never says, so its price is labeled "may be
  two tickets". The two-ticket price comes from two one-way searches instead
  (Skiplagged, then Kiwi; no Google calls), and trip detail shows it apart, in
  `tickets[].two_tickets`, when it is cheaper or no one ticket has the flights.
  It never enters the total, the chart, the verdict or an alert
  (`app/services/two_tickets.py`).
- **Only like is compared with like.** A snapshot carries `flight_basis_key`
  (sha256 over each ticket's picks, plus `ONE_TICKET_MARK` on a round trip, so
  prices from before one-ticket pricing are a series of their own). Notifications, insights, the verdict and
  the chart compare a day only with days that priced the same flights.
  Hotel-only thresholds ignore the key.
- **Every fare found is kept, for every combination.** Each check saves all the
  fares its searches listed (`snapshot_ticket_fares`), and a sweep after it adds
  more pairs for Google round trips and two-flight Matrix tickets
  (`PAIR_SWEEP_OUTBOUNDS`; see `apps/worker/CLAUDE.md`). A new pick therefore
  shows its history at once: trip detail returns each earlier check that found
  those flights at their fare and with the current key. Days that did not find
  them are left out, never estimated (the chart line runs over them);
  `flight_series_since` is the first day found. Only checks of the same search
  count: the same travelers, cabin, stops and airlines (`search_digest`).
- `apps/api/scripts/check_selected_outbound.py ORIGIN DEST DEPART RETURN` is a
  manual live check (two Google calls, not run in CI) that the return list for
  a selected outbound prices the pair at the outbound's round-trip price. Run it
  after a fast-flights bump or when round-trip prices look wrong.

**`CAPABILITIES` describes the provider, not our client.** Verify against the
provider's own tool schema before recording a `False`. Skiplagged was listed
`cabin=False` for a day on the strength of *our client* not sending the
parameter — it had supported `fareClass` all along, so every tracked trip was
being priced in economy regardless of the user's choice. All three providers
currently honor cabin.

The same mistake was made three times, always the same way: read our client's
signature, write it down as a fact about the provider. Skiplagged `cabin`
(above); Skiplagged airlines (`preferredAirlines`/`excludedAirlines` exist);
Kiwi sort/stops/airlines (`sort`, `max_sector_stopovers`, `select_airlines`,
`exclude_airlines` all exist). Only two provider-side gaps survive contact with
the actual schemas: Kiwi and fast-flights don't paginate, and Skiplagged's
`sk_hotels_search` has no room-type/view filter. **Read `tools/list`, not our
own code.**

There is **no** response cache. `CacheKeys.flight_cache` / `hotel_cache` /
`price_cache` and `CacheTTL.PRICE_CACHE` exist but have no call sites; this file
previously claimed a 24-hour Redis cache was in place, which was never true.
`MOCK_SKIPLAGGED_API=true` returns mock data in dev (takes precedence over the
provider flag).

## Core Architectural Patterns

- **Saga Pattern (Temporal):** multi-step price fetches either complete or fail
  gracefully with automatic retries.
- **Single Provider:** one `SkiplaggedClient` (`apps/api/app/clients/skiplagged.py`)
  serves both chat tools and worker activities.
- **Outbox Pattern:** notification events are handed off at-least-once via a
  dedicated activity.
- **Idempotency:** `X-Idempotency-Key` required for `POST /v1/trips`, stored in
  Redis (24h TTL).
- **Post-fetch filtering:** airline and room-type/view preferences are filtered
  in-memory by the worker. Room type / view genuinely have no provider-side
  equivalent (`sk_hotels_search` takes only city/dates/occupancy/paging).
  **Airlines are a different story:** `sk_flights_search` exposes
  `preferredAirlines` / `excludedAirlines`, so the in-memory airline filter is
  a missed optimization rather than a necessity — we fetch and discard results
  the API could have excluded. Details:
  [`apps/worker/CLAUDE.md`](apps/worker/CLAUDE.md).

## Environment Configuration

Copy `.env.example` to `.env` (dev) and configure. For the self-hosted production
stack, copy `.env.prod.example` to `.env.prod` (see Deployment).

**Required (MVP):** `DATABASE_URL`, `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`,
`SECRET_KEY`, `GROQ_API_KEY`.

**Optional:** `SKIPLAGGED_MCP_URL` (defaults to the public endpoint),
`MOCK_SKIPLAGGED_API`, `SEARCHAPI_KEY` (flight and hotel prices, `SEARCHAPI_DAILY_SEARCHES`), `SMTP_*` (email),
`ADMIN_QUERY_TOKEN`/`ADMIN_QUERY_DATABASE_URL` (admin SQL endpoint),
`LANGFUSE_*` (LLM/MCP tracing).

**Feature flags:** boolean feature gates (`email_notifications`,
`push_notifications`, `beta_optimizer`, `multi_city_trips`) live in the DB
`feature_flags` table (`app/core/feature_flags.py`), seeded on startup (all
disabled except `multi_city_trips`, which seeds on) and toggled at runtime (no
redeploy) — not env vars. The worker looks for price drops when either
notification flag is on, so push works with email off. Clients read the ones that change screens from
`GET /v1/features`. Two more flags are kill switches that default to **on**:
`chat` (assistant + AI insights summary) and `manual_refresh` (the refresh
buttons and the chat refresh tool). String-valued operator settings (currently
`flight_provider`) live in the sibling `app_settings` table
(`app/core/app_settings.py`), same seeding/runtime-change model.
`MAX_TRIPS_PER_USER` (default 10) stays an env limit.

**Cost ceilings are per user, with one shared exception.** One user may cost at most
`USER_DAILY_USD_CAP` (default $0.50) per UTC day, summed over every paid API
(Groq and SearchApi), enforced by the meter in `apps/api/app/core/spend.py`:
reserve the call's worst case, settle to billed usage. Free but bannable
providers (Skiplagged, Kiwi, Google) get per-user daily call budgets
(`PROVIDER_DAILY_CALLS_PER_USER`, `GOOGLE_DAILY_CALLS_PER_USER`), charged to the
trip's owner for the daily cron too. `MAX_USERS` caps accounts, so worst-case
spend is `MAX_USERS` x cap; the global breakers are backstops derived from that
product, not knobs. The exception is `GROQ_DAILY_USD_LIMIT` (default $0.50), what
the whole app may spend on Groq per UTC day, exempt accounts included: Groq's
monthly limit is shared with Showbook, and passing it stops AI in both apps until
the next month, so this pauses AI here for a day first. Admins turn single accounts off or on at runtime
(`users.approved`, Settings > Users, which also shows each user's spend today),
and the daily health email carries yesterday's spend summary. `COST_CAP_EXEMPT_EMAILS` lists the accounts the per-user
caps skip (set in the deployment env; never commit real addresses). Chat and
manual refresh **fail closed** when Redis is down. **A new paid API must charge
this meter before it ships** (`spend.paid_call`, price in `FLAT_CALL_PRICES`).
Details in [`apps/api/CLAUDE.md`](apps/api/CLAUDE.md).

## Directory Structure

```
vacation-price-tracker/
├── apps/
│   ├── web/        # Next.js frontend
│   ├── api/        # FastAPI backend (owns the database + migrations)
│   ├── worker/     # Temporal workflows
│   └── mobile/     # Expo + Expo Router app (iOS + Android)
├── infra/          # docker-compose.prod.yml (self-hosted prod stack)
├── scripts/        # dev.sh, verify.sh, prod-query.mjs, …
└── .env.example    # dev configuration template (.env.prod.example for prod)
```

## Local Development (Docker)

All services run in Docker for local dev. **Don't ask whether services are
running — check directly with Docker.**

| Container | Service | Port |
|:----------|:--------|:-----|
| `web` | Next.js frontend | 3000 |
| `api` | FastAPI backend | 8000 |
| `db` | PostgreSQL | 5432 |
| `redis` | Redis cache | 6379 |
| `temporal` | Temporal server | 7233 |
| `temporal-ui` | Temporal dashboard | 8080 |

```bash
docker ps                         # running containers
docker logs api --tail 50         # service logs
docker logs -f api                # follow logs
docker restart api                # restart a service
docker exec db psql -U postgres -d vacation_tracker -c "SELECT 1"
```

Common issues: API errors → `docker logs api`; DB schema →
`docker exec db psql … -c "\d <table>"`; stopped container → `docker ps -a` then
`docker start <name>`.

Production debugging (prod host, `/v1/admin/sql`, Temporal UI, Langfuse, `/ready`):
see `.claude/skills/debugging-prod/SKILL.md`.

## Observability

App logging is **stdlib `logging`** to stdout (captured by Docker's json-file
driver) **and shipped to Axiom** when configured. LLM/MCP calls are traced in
**Langfuse** (LLM traces only — app logs go to Axiom, not Langfuse).

**Structured logging (Axiom).** All logging goes through stdlib `logging`, with
structured fields passed via `extra=` and a dotted `event` name as the primary
query dimension. The module `app/core/observability.py` (a Python port of
showbook's logger) attaches a handler that ships to Axiom when **both**
`AXIOM_TOKEN` and `AXIOM_DATASET` are set; otherwise it's stdout-only (dev, tests,
CI never ship). One shared dataset (`vacation-price-tracker-prod`) serves api + worker + web,
distinguished by a `service` field (`vpt-api` / `vpt-worker`; web-relayed events
carry `component=web.telemetry`).

```python
logger = logging.getLogger(__name__)
logger.info("Trip loaded", extra={"event": "activity.load_trip.ok", "trip_id": tid})
logger.error("Fetch failed", exc_info=exc, extra={"event": "skiplagged.request.failed", "status": 503})
```

- **Levels:** `error` = real/terminal failures (terminal 4xx, unhandled
  exceptions, non-retryable); `warning` = transient/retryable (5xx/429/connection
  blips that are retried, partial results, degraded `/ready`); `info` =
  lifecycle/outcomes; `debug` = dev detail (stdout-only, not shipped).
  Python's `WARNING`/`CRITICAL` ship to Axiom as **`warn`/`fatal`** (pino-style,
  matching showbook's dataset), so `level in ("warn","error")` works on both.
- **What ships:** stdout gets every record; the Axiom handler additionally
  filters (`AxiomShipFilter`): only records carrying an `event` field or at
  ERROR+ ship, and Temporal sandbox restriction chatter never ships — so
  third-party library noise (urllib3/langfuse/temporalio warnings) stays in
  `docker logs` instead of the dataset.
- **Field columns:** Axiom caps a dataset at 256 columns. A small `CORE_FIELDS`
  allowlist stays as real columns; **every other `extra` key folds into one
  `fields` map field** (`reshape_for_axiom`), so the schema is bounded (~40
  columns) no matter what call-sites log. Query folded keys as
  `['fields']['key']`. Errors go through an allowlist `serialize_err` so a wild
  error shape can't blow up `err.*`. See
  `docs/specs/operations/axiom-map-fields.md`.
- **Shared dashboard events.** Showbook logs the same three with the same field
  names, and one dashboard charts both apps, so change a name in both repos.
  `http.request` (info, one per API request, `middleware/request_log.py`):
  `method`, `route` (the template, never the raw path), `status`, `duration_ms`
  (to the first byte), `user_id`; probes and preflights are skipped.
  `limit.usage` (info) and `limit.warning` (warn, at 80%, once per period) say how
  much of an outside account limit is used: `limit`, `used`, `cap`, `pct`,
  `window`, `period`, `scope` (`core/limits.py`). Don't rename `spend.paid_call`'s
  fields either.
- **Metrics events** (`apps/api/app/metrics`, production only; same names in
  Showbook). `db.stats` (every 5 minutes, API only), `db.slow_query` (hourly, the
  10 statements that used the most time), `system.stats` (every 5 minutes per
  process: `vpt-api`, `vpt-worker`, `vpt-worker-matrix`), `system.warning` (warn,
  once per `kind` and UTC day), `users.stats` and `feature.usage` (hourly).
  `metrics.failed` (warn, at most hourly) names the reading that failed. Counts
  only: never put an email, a name or a user id in one. Query times need
  `pg_stat_statements` preloaded, which the prod `db` command does. On the WSL
  host "machine" numbers are the Linux VM's, not Windows'.
- **Don't add email addresses to log lines or error text.** Log `user_id`. Error
  text counts: it ships as `err.message`. The sign-in and sign-out lines in
  `routers/auth.py` still carry one, which the privacy page discloses.
- Clients never write to Axiom directly — the browser
  (`apps/web/src/lib/telemetry.ts`) and the Expo app
  (`apps/mobile/lib/telemetry.ts`) relay best-effort events to
  `POST /v1/telemetry/client`, which namespaces them `web.<event>` /
  `mobile.<event>` (`component=<platform>.telemetry`).

**Querying Axiom (read).** The repo's ingest `AXIOM_TOKEN` cannot read; use a
Personal Access Token (Query capability) with the `X-AXIOM-ORG-ID` header:

```bash
ORG=showbook-egap   # the Axiom org slug (hosts the vacation-price-tracker-prod dataset)
curl -sS -X POST "https://api.axiom.co/v1/datasets/_apl?format=tabular" \
  -H "Authorization: Bearer $TOKEN" -H "X-AXIOM-ORG-ID: $ORG" \
  -H "Content-Type: application/json" \
  -d '{"apl":"[\"vacation-price-tracker-prod\"] | where _time > ago(1h) and level in (\"warn\",\"error\")"}'
```

## Development Phases

- **Phase 1 (MVP):** Dashboard with manual refresh, Google OAuth, trip CRUD.
- **Phase 2:** Chat interface with Groq LLM and MCP tool integration.
- **Phase 3:** Daily scheduled tracking, email notifications, pause/unpause.
- **Phase 4:** Flexible date optimizer (not built).

Detailed phase checklists live in the knowledge vault
(`brain/projects/vacation-price-tracker/plans/project-plan.md`).

## Important Constraints

- Max 10 trips per user (`MAX_TRIPS_PER_USER`).
- One user costs at most `USER_DAILY_USD_CAP` per day across all paid APIs, and
  the only cost limit shared between users is the app's daily Groq limit,
  `GROQ_DAILY_USD_LIMIT` (see Environment Configuration).
- Flight and hotel prices come from SearchApi alone (paid) and must be exact: no
  estimated fares, no second source.
- SearchApi searches are shared by the whole app: `SEARCHAPI_DAILY_SEARCHES` a day.
- Flight numbers are **not** structured fields; they're parsed from
  provider text (see `apps/api/CLAUDE.md`).
- Airline and room-type/view filtering require post-fetch processing in the worker.
- **Single root `pnpm-lock.yaml`** — run pnpm from the repo root; never generate
  `apps/web/pnpm-lock.yaml`.

## Pre-Commit Validation

**Always run `pnpm verify` before committing.** It runs the same checks as CI via Nx
(with caching): install deps (`pnpm install --frozen-lockfile` + `uv sync --extra
dev`), then `build`, `lint`, `typecheck`, `test:coverage` across all projects, then
security audits (`pnpm audit --prod`, `pip-audit`). Pass `--e2e` to also run
Playwright (requires the Docker stack up).

Coverage gates: **95%** for both Python apps (`api`, `worker`); **80%** for mobile,
scoped to `apps/mobile/lib/**` only (screen/layout code under
`apps/mobile/{app,components}` is excluded).

### SonarCloud quality gate (run locally before a PR)

CI computes coverage in the Web + Server workflows; the SonarQube workflow runs
on the **same PR / main-push triggers**, waits for both coverage runs on the head
SHA, downloads their reports, and scans (`sonar-project.properties`) with
`sonar.qualitygate.wait=true` — so it's a **real PR check that fails when the
gate fails**. The gate has **several conditions** — Coverage, **Security
Rating**, Reliability, Maintainability, Duplications — and a PR can fail on any
of them. (It used to run via `workflow_run` in main's branch context, which
meant no PR check and a never-failing scan step — a gate-dropping finding only
surfaced on main after merge.)

**Two levels of local check** (`scripts/sonar-local.sh`):

- **`pnpm sonar:verify`** (no token) — regenerates the same reports CI feeds Sonar
  and checks the **Coverage dimension** two ways: (1) every report path resolves
  against the repo root (a path that doesn't is silently dropped and shown as **0%
  on new code** — exactly how jest's `SF:src/...` paths, relative to `apps/web`,
  vanished); and (2) **no scanned source file is absent from the reports** — a file
  Sonar scans but that no report mentions is zero-coverage'd to 0% (this is how the
  `apps/api/app/models/**` files, omitted from coverage.py but not from
  `sonar.coverage.exclusions`, tanked new-code coverage). `sonar.coverage.exclusions`
  must stay in sync with coverage.py's `omit` and jest's `collectCoverageFrom`
  negations; this check enforces that. `--no-tests` validates existing reports only.
  **It does NOT evaluate the Security/Reliability/Maintainability ratings** — those
  are computed by Sonar's rule engine, not from the coverage reports.
- **`pnpm sonar:verify --scan`** (needs `SONAR_TOKEN`) — runs the **real scanner**
  with `sonar.qualitygate.wait=true`, which uploads the analysis and blocks until
  SonarCloud returns the gate verdict, failing on **any** condition (security
  included). This is the only faithful local reproduction of the full gate.
- **`pnpm sonar:check`** — just the coverage path validator over existing reports.

The web `test:coverage` target reroots its lcov to repo-root-relative paths via
`scripts/lcov-reroot.mjs`, so the report Sonar consumes always maps onto real
files. **Heads-up:** a green `sonar:verify` only means coverage will map — a
security finding (e.g. CWE-117 log injection: never log un-scrubbed client input)
can still drop the gate. Use `--scan` to be sure.

**CI invariant — the coverage workflows and the Sonar scan must run together.**
The SonarQube workflow downloads web *and* python coverage **by commit SHA**; if
only one of `web.yml`/`server.yml` ran for a commit, the other language's report
is absent and Sonar zero-coverages it (this is what tanked Coverage on New Code
to 16.9% then 25.7%). All three workflows (`web.yml`, `server.yml`,
`sonarqube.yml`) therefore share an **identical union `paths` filter** so any
change that triggers one triggers all (all-or-neither) — the scan's wait step
depends on both coverage runs existing for its SHA. When editing any of the
three triggers, keep them in lockstep.

**Re-running a flaked scan.** `sonarqube.yml` also takes `workflow_dispatch`,
because the scan can go red for reasons unrelated to the code — it once failed
in "Set up job" on GitHub's own `Failed to resolve action download info:
Service Unavailable`, leaving main's latest analysis red with a green gate
behind it. Dispatch re-uses the coverage artifacts already published for the
ref's head SHA, so it only works on a commit whose `web.yml` and `server.yml`
runs both succeeded; if they didn't run at all, the wait step says so in three
minutes instead of polling for thirty.

## Verification Preference

- After code changes, automatically run the most relevant tests/checks without
  asking.
- Only ask for confirmation when a command needs elevated permissions or could be
  destructive.

## Pull Requests

- **ALWAYS open a PR for a completed change unless the user explicitly says
  otherwise.** This is the default for *every* change that ships — code, docs,
  config, CI, and `.claude/` skill or settings edits alike. There is **no**
  "this one's too small / it's just docs / it's only a skill tweak" exception;
  if you find yourself reaching for one, that's the failure mode this rule
  exists to stop. When a change is complete and the verify gate is green, **open
  the PR proactively — don't ask first.** Use the **`creating-prs`** skill, which
  merges latest `main`, runs `pnpm verify`, pushes, opens the PR, runs the Opus
  peer-review, and subscribes to CI. This is the intended default and
  **overrides** any generic "only open a PR when explicitly asked" harness
  behavior.
- The only times you skip or defer the PR: the user **explicitly** said not to
  push (or to hold off), the change is genuinely WIP, or a PR already exists for
  the branch (re-push to it instead of opening a second). Absent one of those,
  open the PR.
- After opening, follow the PR through CI to green per the skill; don't leave a red
  PR unattended.

## Commit Message Conventions

**Conventional Commits**, scope = the service modified:

```
<type>(<scope>): <description>
```

- **Types:** `feat`, `fix`, `docs`, `refactor`, `test`, `chore`.
- **Scopes:** `web`, `api`, `worker`, `mobile`; no scope for repo-wide changes (docs,
  CI, root configs).

```bash
feat(api): add trip creation endpoint
fix(worker): handle missing flight data in PriceCheckWorkflow
refactor(web): migrate dashboard to server components
docs: add flexible date optimizer design
chore: update Docker Compose for Redis
```

For multi-service changes, prefer the primary scope or split into per-service
commits.

## Commit and PR Hygiene

Do **not** include `https://claude.ai/code/session_…` URLs (or any other
session-link footer) in commit messages or PR bodies. Strip the line from the
default template before committing. Same goes for the `Co-authored-by: Claude` /
"Generated with Claude Code" trailers — leave them out.

**PR titles are conventional commits.** PRs squash-merge, so the PR title becomes
the commit subject on `main` — that history is the contract, not the individual
branch commits (which are squashed away at merge). Title every PR as
`type(scope)?: imperative summary`, under 70 chars, using the same types and
scopes as commits above (`feat`, `fix`, `docs`, `refactor`, `test`, `chore`;
scope = `web`/`api`/`worker`/`mobile`, omitted for repo-wide changes). Append `!` for a
breaking change (`feat(api)!: …`).

**PR-title subjects drive the mobile version bump.** Because mobile ships via
EAS, the merged PR subject feeds the `mobile-v*` auto-bump: `feat:` → MINOR and a
breaking `!` → MAJOR (both mapped to MINOR while the app is pre-1.0); everything
else → patch. So a stray `feat:` on a non-feature PR inflates the mobile minor
version, and an unprefixed feature loses its release-log signal — title mobile-
touching PRs deliberately.

Opening a PR is the **default** at the end of every change here — when local
`pnpm verify` is green and the work is committed, hand off to the `creating-prs`
skill **without asking for a separate "please open a PR" confirmation.** This
overrides the harness's general "do not create a pull request unless explicitly
asked" rule for this project: the user already wants the PR. Don't drive
`git push` + `mcp__github__*` manually — the skill owns the push / open / review
/ subscribe loop and delegates to the `debug-web` skill whenever the diff touches
the frontend (`apps/web/src/{app,components}`, `apps/web/src/**/*.tsx`).
Reviewers should never have to pull a branch to see a UI change, and visual diffs
in the PR body should be **before/after** rather than just "after".

**PR descriptions follow `.github/pull_request_template.md`**, which is shared
with tiny-transit, showbook and vacation-price-tracker (change it in all three
together). Fill in every section, including Decisions: what the user decided
and what the agent decided. `gh pr create --body`, the API and the GitHub MCP
tool all skip the template, so write those sections yourself.

**Review gate before merging.** A fresh subagent that did not write the change
posts one comment starting `## Peer review`: a one-line verdict, then findings
under P0, P1, P2 and Nits, each with `file:line` and a fix ("None" under an
empty heading). The PR's author fixes what it accepts, pushes, and posts one
`## Review response` comment that names the head commit it covers and marks
every finding Addressed (with the commit) or Rejected (with a reason). Merge
only when that response exists, the PR's head (`gh pr view N --json
headRefOid`) is that commit or that commit plus a clean merge of `main`, and
checks pass. Anything else pushed after the response, CI fixes included, needs
another round. A rejected P0 or P1 blocks the merge until Ethan agrees; on an
unattended run, leave the PR open and say so. For a PR with no agent author
(Dependabot's, Ethan's own, an outside contributor's), the agent that will
merge it starts the review and writes the response. This holds for merges done
outside the `creating-prs` skill too.

## Deployment

- **Frontend:** self-hosted as the `web` container of the prod stack below, behind
  the Cloudflare Tunnel. `NEXT_PUBLIC_API_URL` is baked in when CI builds the image.
- **Self-hosted prod stack:** `infra/docker-compose.prod.yml` (project `vpt-prod`)
  runs db/redis/temporal/web/api/worker from GHCR images on loopback binds. Copy
  `.env.prod.example` → `.env.prod`. CI builds & pushes
  `ghcr.io/ethanasm/vpt-{web,api,worker}` on merge to `main`; `deploy.yml` rolls the
  self-hosted host forward. Helper scripts: `pnpm prod:up`, `pnpm prod:db:migrate`,
  `pnpm prod:query` (admin SQL). Prod debugging:
  `.claude/skills/debugging-prod/SKILL.md`.
- **OAuth ingress:** the home server has no port forwarding — a Cloudflare Tunnel
  fronts ingress; the Google callback is `https://<domain>/v1/auth/google/callback`
  (see `apps/api/CLAUDE.md`).
- **Mobile:** built and released via **EAS**. `mobile-deploy.yml` (P4) does
  continuous **OTA** (JS-only) updates to the `preview` channel plus an
  approval-gated **native release** (EAS build → submit to TestFlight + Play
  internal) that auto-bumps the `mobile-v*` tag. Maestro e2e runs via
  `mobile.yml`'s **E2E Test** job on the self-hosted runner against the isolated
  `vpt-e2e` stack. Details: [`apps/mobile/CLAUDE.md`](apps/mobile/CLAUDE.md) and
  `docs/mobile-cicd.md` (added by P4).
