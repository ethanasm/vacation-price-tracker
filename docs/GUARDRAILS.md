# Guardrails

The canonical list of safety / cost / abuse limits enforced by Vacation Price
Tracker itself — the things that protect a deployment from accidental or hostile
cost-runaway, abuse, or data exposure. Repository-level controls (branch
protection, secret scanning, Dependabot) live in the GitHub Settings UI, outside
this file.

Most state for rate limiting and idempotency lives in **Redis** (24h TTLs),
shared across the api processes. Limits are per-user (by authenticated user id)
or per-IP where noted.

---

## Auth and session gates

| Gate | Where | Behaviour |
|------|-------|-----------|
| Google OAuth only | `apps/api/app/routers/auth.py` | No local passwords. Users are keyed by `google_sub`; the callback is `<BACKEND_URL>/v1/auth/google/callback`. |
| JWT session | `apps/api/app/core/config.py` | Access token 15 min (`access_token_expire_minutes`), refresh 30 days (`refresh_token_expire_days`), HS256 signed with `SECRET_KEY`. Refresh tokens are stored per-session in Redis (keyed by `jti`) and rotate on every use, so web and mobile sessions coexist; 30 days idle signs a session out. |
| CORS allowlist | `core/config.py` (`cors_allowed_origins_list`) | Empty by default; in prod set `CORS_ALLOWED_ORIGINS` to the single web origin. |
| CSRF | `apps/api/app/middleware/csrf.py` | State-changing requests require a CSRF token. `/v1/admin/` is exempt (it uses a bearer token instead). |

---

## `POST /v1/admin/sql` — read-only SQL endpoint

Defense-in-depth (`apps/api/app/routers/admin.py`, `core/admin_query.py`):

| Layer | Limit |
|-------|-------|
| Bearer token | Timing-safe compare against `ADMIN_QUERY_TOKEN`; endpoint **disabled** unless the token is set and ≥ 32 chars. |
| Read-only txn | Postgres `SET TRANSACTION READ ONLY`; every query is rolled back regardless of dialect. |
| Statement timeout | `SET LOCAL statement_timeout = 3000` (3 s) per query. |
| Prefix allowlist | Only `SELECT`/`WITH`/`EXPLAIN`/`SHOW`/`TABLE`/`VALUES`, single statement. |
| Row cap | 1000 rows max returned. |
| Per-IP rate limit | 30 requests / 60 s (Redis, fails open — token still required). |
| Connection cap | Dedicated engine `pool_size=2`, caps blast radius of a leaked token. Prefer a read-only role via `ADMIN_QUERY_DATABASE_URL`. |

---

## Per-user / per-IP rate limits

| Limit | Default | Source |
|-------|---------|--------|
| API requests / minute | 100 | `rate_limit_per_minute` |
| Chat (LLM) messages / minute | 10 | `chat_rate_limit_per_minute` — Groq calls are expensive |
| Trips per user | 10 | `MAX_TRIPS_PER_USER` (`create_trip` rejects beyond this) |

---

## Idempotency and provider cost control

| Gate | Where | Behaviour |
|------|-------|-----------|
| Trip creation idempotency | `apps/api/app/middleware/idempotency.py` | `X-Idempotency-Key` required for `POST /v1/trips`; stored in Redis with a 24h TTL (at-least-once safe). |
| Account cap | `apps/api/app/core/admission.py` | `MAX_USERS` (default 25) accounts may use the app. New sign-ups past it are refused; existing accounts keep working. Before lowering it, check seats used in Settings > Users and keep it at or above that number: the backstops below are sized from it, so extra accounts would share a budget meant for fewer. |
| Per-user spend cap | `apps/api/app/core/spend.py` | One user costs at most `USER_DAILY_USD_CAP` (default $0.50) per UTC day across paid APIs. Refused when Redis is down. Accounts in `COST_CAP_EXEMPT_EMAILS` skip it. |
| Whole-app Groq limit | `apps/api/app/core/spend.py` | Everyone together may spend `GROQ_DAILY_USD_LIMIT` (default $0.50) on Groq per UTC day, exempt accounts included. Past it the assistant is paused for everyone until midnight UTC and the insights summary uses fixed text. Prices keep updating. It keeps a month inside Groq's own limit, which is shared with Showbook and stops AI in both apps when it runs out. Refused when Redis is down. |
| SearchApi searches | `apps/api/app/clients/searchapi.py`, `apps/api/app/core/spend.py` | Every search is charged before it is sent: to the app's `SEARCHAPI_DAILY_SEARCHES` (320 per UTC day, which keeps a month inside the 10,000-search plan) and to the user's `USER_DAILY_USD_CAP` at $0.004 each. The sweep of other flight combinations stops while `SEARCHAPI_CHECK_RESERVE` (100) are left. A price check is skipped when too few remain. Refused when Redis is down. |
| Per-user provider calls | `apps/api/app/core/spend.py` | `PROVIDER_DAILY_CALLS_PER_USER` (600) calls per day to the earlier free flight and hotel sources, with `GOOGLE_DAILY_CALLS_PER_USER` (40) of them to Google. When only the Google share is used up, price checks ask the next source. Accounts in `COST_CAP_EXEMPT_EMAILS` skip both. Search results are not cached. `MOCK_SKIPLAGGED_API=true` returns mock data in dev. |
| Global backstops | `apps/api/app/core/spend.py`, `apps/api/app/core/quota.py` | Computed from the limits above, with no setting of their own: `MAX_USERS` x `USER_DAILY_USD_CAP` ($12.50) for paid APIs, and `MAX_USERS` x `PROVIDER_DAILY_CALLS_PER_USER` (15,000 calls) for each flight and hotel source. Accounts in `COST_CAP_EXEMPT_EMAILS` count toward them, so heavy exempt use can trip one. A tripped backstop refuses those calls for everyone until midnight UTC. When Redis is down the dollar backstop refuses and the call backstops let calls through. |
| Skiplagged 429 handling | `apps/worker/worker/activities/price_check.py` | The tracking worker backs off on 429 and writes a **partial** snapshot rather than failing the run. |
| Post-fetch filtering | worker | Airline, room-type and view filters are applied in-memory. Skiplagged flight and hotel searches are bounded by its cap of 100 results. |

---

## Operational guards

- **Prod DB is owned by the FastAPI app + Alembic.** Migrations run in-container
  (`pnpm prod:db:migrate`); the app no longer auto-creates tables in production
  (Alembic is the source of truth).
- **Pre-migration backup.** `deploy.yml` runs `pnpm prod:db:backup` (pg_dump,
  custom format) into `backups/pre-migrate-<sha>.dump` before every migration.
- **Post-deploy health gate.** `pnpm prod:health:ready` curls `/ready` (DB +
  Redis + Temporal) with retries; a deploy isn't "done" until it passes.
- **Loopback-only binds.** The prod stack publishes every port on `127.0.0.1`;
  ingress is fronted by a Cloudflare Tunnel that terminates TLS.
