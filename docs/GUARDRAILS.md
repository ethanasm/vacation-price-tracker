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
| Pinpoints' server | `apps/api/app/core/pinpoints.py` | `POST /v1/internal/entitlement` takes a bearer token (`PINPOINTS_TOKEN`). **Off** (404) unless it and `PINPOINTS_EMAIL_SECRET` are set, ≥ 32 chars and different. Calls with the right token skip the per-IP limits. |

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
| Trips per user | 10 | `MAX_TRIPS_PER_USER` (`create_trip` rejects beyond this). With the `subscriptions` flag on, `core/plans.py` decides instead: 3 checked trips, 1 on the trial, 50 kept with paused ones. Exempt accounts keep this limit |

---

## Idempotency and provider cost control

| Gate | Where | Behaviour |
|------|-------|-----------|
| Trip creation idempotency | `apps/api/app/middleware/idempotency.py` | `X-Idempotency-Key` required for `POST /v1/trips`; stored in Redis with a 24h TTL (at-least-once safe). Only a success is kept, so a failed request can be sent again; if the trip was already saved, that answers 409. |
| Account cap | `apps/api/app/core/admission.py` | `MAX_USERS` (default 25) accounts may use the app. New sign-ups past it are refused; existing accounts keep working. Before lowering it, check seats used in Settings > Users and keep it at or above that number: the backstops below are sized from it, so extra accounts would share a budget meant for fewer. |
| Per-user spend cap | `apps/api/app/core/spend.py` | One user costs at most `USER_DAILY_USD_CAP` (default $0.50) per UTC day across paid APIs. Refused when Redis is down. Accounts in `COST_CAP_EXEMPT_EMAILS` skip it. |
| Whole-app Groq limit | `apps/api/app/core/spend.py` | Everyone together may spend `GROQ_DAILY_USD_LIMIT` (default $0.50) on Groq per UTC day, exempt accounts included. Past it the assistant is paused for everyone until midnight UTC and the insights summary uses fixed text. Prices keep updating. It keeps a month inside Groq's own limit, which is shared with Showbook and stops AI in both apps when it runs out. Refused when Redis is down. |
| SearchApi searches | `apps/api/app/clients/searchapi.py`, `apps/api/app/core/spend.py` | Every search is charged before it is sent: to the app's `SEARCHAPI_DAILY_SEARCHES` (320 per UTC day, which keeps a month inside the 10,000-search plan) and to the user's `USER_DAILY_USD_CAP` at $0.004 each. The sweep of other flight combinations stops while `SEARCHAPI_CHECK_RESERVE` (100), or what checks still to run today need, are left. Outside exempt accounts, a check makes at most about 9 searches and a ticket's sweep 10 (`apps/api/app/core/plans.py`). A price check is skipped when too few remain. Refused when Redis is down. |
| Global backstop | `apps/api/app/core/spend.py`, `apps/api/app/core/quota.py` | `MAX_USERS` x `USER_DAILY_USD_CAP` ($12.50) for paid APIs, with no setting of its own. Accounts in `COST_CAP_EXEMPT_EMAILS` count toward it, so heavy exempt use can trip it. Once tripped, it refuses paid calls for everyone until midnight UTC. Refused when Redis is down. |
| Plan allowance | `apps/api/app/core/plans.py`, `apps/api/app/services/accounts.py`, `apps/api/app/core/spend.py` | Only with the `subscriptions` flag on (default off). A subscriber may use 900 searches and $0.25 of chat a paid month, which is less than the $4.24 Apple leaves of $4.99; a trial 200 and $0.10 in all. Searches the coming daily checks need are kept back from everything else. Emails in `FREE_ACCESS_EMAILS` never pay and get a subscriber's limits. Without a running trial or subscription the app is locked: nothing is checked and no paid call is made. Exempt accounts have no plan limits. Refused when Redis is down. |
| When a search fails | `apps/worker/worker` | No price is saved for that side, the last one stays with its date, and `RetryFailedChecksWorkflow` checks the trip again at 9 AM and 3 PM Pacific. Search results are not cached. `MOCK_PRICES=true` returns made-up prices in dev. |
| Post-fetch filtering | worker | Star rating, room-type and view filters for hotels are applied in-memory, over the 40 cheapest hotels. |

---

## Operational guards

- **Prod DB is owned by the FastAPI app + Alembic.** Migrations run in-container
  (`pnpm prod:db:migrate`); the app no longer auto-creates tables in production
  (Alembic is the source of truth).
- **Pre-migration backup.** `deploy.yml` runs `pnpm prod:db:backup` (pg_dump,
  custom format) into `backups/pre-migrate-<sha>-<run>.dump` before every migration, and
  keeps the newest 10. Both run before
  the containers are replaced, so if either fails the old version keeps running.
- **Going back to an older version.** Run the Deploy workflow by hand with that
  commit and tick `skip_migrations`: old code can't read the newer migrations, so
  the deploy would stop. The database stays on the new schema, which is safe only
  for migrations that follow the rule in `apps/api/CLAUDE.md`.
- **Post-deploy health gate.** `pnpm prod:health:ready` curls `/ready` (DB +
  Redis + Temporal) with retries; a deploy isn't "done" until it passes.
- **Loopback-only binds.** The prod stack publishes every port on `127.0.0.1`;
  ingress is fronted by a Cloudflare Tunnel that terminates TLS.
