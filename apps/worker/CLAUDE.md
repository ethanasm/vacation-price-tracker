# apps/worker — Temporal Workflows

Temporal SDK for Python. Runs the distributed price-tracking workflows. The worker
fetches prices from SearchApi, applies post-fetch filters, and writes
`PriceSnapshot` rows **through the API's models** — the API owns the database, the
worker shares its SQLModel models via `PYTHONPATH=/app/apps/api:/app/apps/worker`.

See the root `CLAUDE.md` for repo-wide conventions and `apps/api/CLAUDE.md` for the
SearchApi client and data model.

## Layout

```
apps/worker/worker/
├── __main__.py          # `python -m worker` entrypoint (registers w/ Temporal)
├── workflows/           # RefreshAllTripsWorkflow, PriceCheckWorkflow, FareSweepWorkflow, …
└── activities/          # price_check.py, ticket_pricing.py, fare_history.py, notifications.py, …
apps/worker/tests/       # pytest; integration tests marked `-m integration`
```

## Nx targets

| Command | What it does |
|---------|--------------|
| `pnpm nx run worker:lint` | `ruff check apps/worker/` |
| `pnpm nx run worker:test` | `pytest apps/worker/tests -v` |
| `pnpm nx run worker:test:coverage` | `pytest -n auto --maxprocesses=4 --cov=worker --cov-fail-under=95` (gate, in parallel) |
| `pnpm nx run worker:test:integration` | `pytest -m integration` (Temporal dev server) |
| `pnpm nx run worker:dev` / `worker:start` | `python -m worker` |

95% coverage gate, same as the API.

## Scheduled jobs (cron)

Temporal schedules are created/updated idempotently on worker startup by
`schedule_bootstrap.py` (the `ensure_*_schedule` functions),
all with `ScheduleOverlapPolicy.SKIP`. The price refresh, retries and health check
run in `PRICE_CHECK_TIMEZONE` (default `America/Los_Angeles`), so the refresh is at
5 AM Pacific all year; the others are UTC. Keep the refresh and its retries on one
UTC day: searches are budgeted by UTC day, and a retry looks for checks since
midnight UTC.

| Schedule id | Cron (env) | Default | Workflow | What it does |
|:------------|:-----------|:--------|:---------|:-------------|
| `daily-price-refresh` | `DAILY_REFRESH_CRON` | `0 5 * * *` | `ScheduledRefreshAllUsersWorkflow` | Refresh every active trip, then chain the user price-drop digest. |
| `retry-failed-checks` | `RETRY_FAILED_CRON` | `0 9,15 * * *` | `RetryFailedChecksWorkflow` | Check again the trips whose last check failed (one price source, so an outage has no fallback). |
| `delete-chat-records` | `DELETE_CHAT_RECORDS_CRON` | `30 8 * * *` | `DeleteChatRecordsWorkflow` | Delete Langfuse records of deleted accounts, and any over 21 days old. Made only when Langfuse keys are set. |
| `send-cancellation-reminders` | `CANCELLATION_REMINDERS_CRON` | `*/5 * * * *` | `SendCancellationRemindersWorkflow` | Send the hotel cancellation reminders that are due. |
| `daily-health-check` | `DAILY_HEALTH_CRON` | `0 6 * * *` | `RunHealthCheckWorkflow` | Run system health checks and email an ops summary to `ADMIN_EMAILS`. |

The health check is **chained**: `ScheduledRefreshAllUsersWorkflow` starts
`RunHealthCheckWorkflow` as its final step, passing the run's results (users
ok/failed + digest outcome) so the email reports the run that just finished —
however long it took. The `daily-health-check` cron (an hour later) stays as a
fallback for the day the refresh never fires; it reads the outcome from
Temporal schedule history instead, flags a still-`RUNNING` refresh as **warn**
(a run still open an hour later is stuck — see the Jun 2026 outage), and the
email's per-day idempotency key (`health-summary-{date}`) collapses the
duplicate send.

## Workflows

### RefreshAllTripsWorkflow
Orchestrates updating all active trips for a user. Triggered by the manual refresh
button (`POST /v1/trips/refresh-all`) and the daily cron (`daily_refresh_cron`,
default `0 5 * * *`). When it ends it releases the user's refresh-all lock only
if the lock holds this run's workflow id (`release_refresh_lock`, behind
`workflow.patched("refresh-lock-owner-v1")`), so a cron run cannot clear a lock
a manual run is holding.

### RunHealthCheckWorkflow
Daily system-health digest (showbook's `runHealthCheck` analog). One activity
(`run_health_check_activity`) runs independent checks in parallel — each catching
its own errors → a `CheckResult{name, status: ok|warn|fail|unknown, summary}` —
rolls them up, and emails a color-coded summary to `ADMIN_EMAILS` (copy to `HEALTH_EMAIL_CC`, from `HEALTH_EMAIL_FROM` if set) via `ResendClient`
(idempotency key `health-summary-{date}`; skips when `ADMIN_EMAILS`/`RESEND_API_KEY`
unset; **never throws**). Checks: DB/Redis/Temporal connectivity, snapshot
freshness, errored trips, notification-outbox failures, daily backstop usage
(paid APIs in dollars, plus SearchApi searches),
yesterday's Groq use against the app's daily limit (`groq_budget`),
yesterday's paid spend (`spend_yesterday`: total, top 5 users, who hit the
daily cap; always `ok`, and its logged summary carries counts instead of the
addresses the email shows), last refresh-run outcome (`fail` when there were
trips to price and none was, even though every user's refresh "completed"), and Axiom error volume
(`unknown` when `AXIOM_QUERY_TOKEN` unset). Two more are in `activities/daily_checks.py`:
`price_checks` logs `checks.daily` once a day (trips due, checked, failed, late, skipped for a search
limit, missed two days running, and searches planned and used), and `searchapi_account` reads
SearchApi's own count of the month, which costs no search, and warns when it and ours grew apart
since the last look (`searchapi.account.counted`). A check that needs someone carries
`alert: urgent` or `alert: action` in its log line. Subject: `[VPT health] OK|FAIL|WARN|UNKNOWN`.

### Spaced checks (`spaced_checks` flag, off)

With the flag on, a trip more than 90 days from departure is checked every third day, counted back from
departure (`core/schedules.py`, `due_on`), and every day from day 90. Between its days a trip rests only
while a good check has answered it as it is now (`resting_trips` in `activities/trips.py`): after a failed
check, an edit, a new pick or a resume, the next run takes it in, and the plan keeps one extra check for
that. Refreshing by hand works at any time. Exempt accounts stay daily. Nothing is stored.

Before the flag goes on, change what still assumes a price each day:
- the 26-hour "Stale" label (web `trip-row.tsx`, mobile `aurora.ts`), `STALE` (36 hours) and the 14 priced
  days a verdict needs (`services/insights.py`), and `KNOWN_FARE_AGE` (26 hours, `services/leg_boards.py`);
- the redesigned trips list: `FRESH_MS` (36 hours) and its "the day before's check" wording (`lib/trips-list.ts`,
  web and mobile);
- text that promises daily checks: the landing page, the trips page, the support page, `first-check.ts`,
  `plan.ts`, `core/spend.py` and the assistant's resume message.

### PriceCheckWorkflow
Single trip, saga-style (Temporal handles retries/compensation).

**A deleted trip ends its check.** An activity that finds the trip gone raises
`trip_gone` (not retryable) and the run returns `skipped: "trip_deleted"`. Never raise a
plain exception for something a retry can't fix: an activity without a retry policy
retries forever, the daily run waits for it, and the schedule skips every later run.
A sweep looks for its trip before each round of searches. Bill searches with
`billed_to`, which leaves no spend under an owner deleted meanwhile.

**Every search is charged to the trip's owner** (`app/core/spend.py`,
details in `apps/api/CLAUDE.md`), for the daily cron as much as for a manual
refresh. `load_trip_details` returns the owner (`user_id`, `owner_exempt`) and
the fetch activities run under `_billed_to_owner`. Before fetching,
`admit_price_check_activity` (behind `workflow.patched("admit-price-check-v1")`)
skips the check when fewer searches are left today than it usually makes
(`_searches_needed`): the run returns `skipped: "provider_budget"` and logs
`price_check.skipped_budget`, and the trip is picked up again after the UTC
reset. In the fetch activities a refused call (the owner's budget or a global
backstop) is non-retryable; an unreadable meter is retried, and nothing is
sent until it answers. The daily cron also drops users who may no longer use the app
(`get_all_user_ids_with_active_trips` filters on `may_use_app`: approved and
admitted, logging `trips.users.not_admitted`), so an account an admin turned
off, removed or blocked stops costing calls. Steps:
1. One `price_ticket_activity` per ticket walks SearchApi for any kind of ticket,
   multi-city included: list a flight, follow the pick (or the cheapest), list the
   next, then look up who sells the whole ticket. Picks an earlier check listed are
   asked about all at once, and a check after a new pick reuses lists up to an hour
   old (`FlightMemory`, see `apps/api/CLAUDE.md`). The snapshot's `flight_price` is
   the sum of the tickets' prices (none if any ticket has none). A trip that isn't
   priced by ticket (`multi_city_trips` off) gets no flight price:
   `fetch_flights_activity` only says why, because a trip-level list shows prices
   the trip's fare settings may leave out.
2. `fetch_hotels_activity` lists the cheapest hotels, up to 40, priced for the whole
   stay. SearchApi has no rooms setting, so two or more rooms are one room's price
   times the rooms. Rooms are looked up for the 8 cheapest hotels (fewer under a plan)
   only when the trip asks for a room type or a view.
   Alongside steps 1-2 (same `gather`), when the trip tracks flights:
   `fetch_route_insights_activity` asks for the route's price insights (verdict and
   typical band), one search, cached for a day. Best-effort: one attempt, 60s
   timeout, any failure leaves the insights `None` and the run carries on.
   Behind `workflow.patched("route-insights-v1")`; recorded histories in
   `tests/fixtures/price_check_history_*.json` are replayed by
   `test_price_check_route_insights_replays_recorded_history`.
3. `filter_results_activity` applies post-fetch filters (see below).
4. Save `PriceSnapshot` (with `raw_data` JSONB for debugging, a `provider`
   marker naming the source, and `route_insights`), a `snapshot_ticket_prices`
   and a `snapshot_ticket_fares` row per ticket, a `snapshot_leg_offers` board per
   leg and the run's `flight_basis_key`. Boards older than 30 days are pruned, except
   each live leg's newest. Step 5 compares a flight price only with snapshots of the
   same `flight_basis_key`, or that found a fare for the same flights.
   The run then reads the trip again: picks or a hotel search (`hotel_search`) edited
   meanwhile are priced and saved once more before step 5, because an edit starts no
   second run (the workflow id is fixed). A save within 60 seconds of a healthy one is
   dropped as a duplicate only when both the flights and the hotel search are the same.
5. Check `NotificationRule` thresholds, queue notification events.
6. Push the update to the UI over SSE.

Auto-expires trips past their travel dates (`expire_past_trips`).

### CompareWeeksWorkflow
Runs one comparison of dates, started by `POST /v1/comparisons` (`compare_weeks` flag, off). The activity
is never retried. When it is cut short, `close_comparison_activity` ends it with the weeks already priced.
See "Comparing dates for a round trip" in `apps/api/CLAUDE.md`.

### Fares for every combination (FareSweepWorkflow)
A check prices the current picks but saves every fare it looked up, as one
`snapshot_ticket_fares` row per ticket: a picks key (each leg's pick joined by
`|`, `-` for an open leg, empty for no picks) to its fare. Trip detail, insights
and the drop comparison read earlier checks at the current picks' fare from there,
so a new pick has a history (`app/services/ticket_fares.py`). The `search` entry
is a digest of the travelers, cabin, stops, airlines and fare settings: an edit to
those keeps the ticket and its picks, so rows are read and added to only for the
same search, and only within six hours of the check (`fare_store.py`).

A check looks up few combinations, so `PriceCheckWorkflow` starts a
`FareSweepWorkflow` after the save (`workflows/fare_sweep.py`, id
`fare-sweep-{ticket_id}`, abandoned so the check doesn't wait,
`workflow.patched("fare-sweep-v1")`). `price_more_combinations_activity` follows the
picks first and then the cheapest listed flights. Answers the check just got are
reused and don't count. Not every combination has a price every day; one it did not
reach has no entry.

**Checks come before sweeps** (`activities/search_plan.py`). A sweep uses only what is
left after `SEARCHAPI_CHECK_RESERVE` or what checks still to run today need, whichever
is more. While they need its searches it waits, for up to an hour
(`sweep_should_wait_activity`, `workflow.patched("checks-first-v1")`). Its fares go to
the ticket's newest check of the day, and its turn is used up only once it may search. Tickets of
exempt owners share the rest first, up to `SEARCHAPI_SWEEP_MAX` (60) each; the others
get `extra_searches` (10) at most from what remains.

**How far a check looks** follows the owner's plan (`app/core/plans.py`, `plan_check` in `app/services/check_plan.py`).
An exempt owner's check has no limit. Anyone else's fits `check_searches` (9) unless the
trip needs more just to be priced: two seller lookups for an open flight instead of
three, and fewer hotels when the trip asks for a room type or a view. The depth never
follows the flight picks, or a pick would move the hotel price.

**Subscriptions** (`RecheckSubscriptionsWorkflow`, every half hour once `BILLING_MODE` is on).
Reads from RevenueCat each account whose subscription just ended or wasn't read for 20 hours,
so a webhook that never arrived locks nobody out and keeps nobody in.

**Hotel cancellation reminders** (`SendCancellationRemindersWorkflow`, every five minutes,
`activities/cancellation_reminders.py`). Sends due `cancellation_reminders` rows by email and push, to whichever
is on, and looks up no price. When neither gets through, the next run tries again until the deadline. A
channel that fails beside one that got through, and a push Expo never answered about, get three runs;
giving up on the push doesn't give up on the email.
When both are due only the 24-hour one goes out. An account whose subscription ended still gets them (the unsubscribe link and
its settings stop them), and one that was turned off doesn't. The text names the deadline, never the time left, because a retry must send Resend the same
words. Events: `reminders.cancellation.run` (counts of due, sent, late, failed), `.refused` and `.missed`, which is an error with
`alert: urgent` unless the user had every channel off.

**Chat records** (`DeleteChatRecordsWorkflow`, daily, `activities/chat_records.py`).
Reads this environment's Langfuse traces and deletes the ones whose account is gone or that are over
`KEEP_DAYS` (21) old. Langfuse's free plan lists only 30 days but stores older traces for
good, so a trace that gets past 30 days can't be found to delete: don't raise `KEEP_DAYS` near it.
Every trace must name its user (`langfuse_context.update_current_trace`), or it is
only removed by age. A failed run logs `langfuse.cleanup.failed` (error). Two databases must
never share a `LANGFUSE_ENVIRONMENT` tag: each would delete the other's records.

**Plans** (`subscriptions` flag, `app/services/accounts.py`). An account without a
running trial or subscription is left out of the daily run, the retries and the count of checks a
sweep waits for, and `admit_price_check_activity` skips its trips (`not_covered`).
An account with more active trips than its plan has only the oldest ones checked
(`uncovered_trips`).
Subscribers are checked first. `load_trip_details` carries the owner's allowance and what the
day's scheduled checks still need. Only a check the daily run or a retry started may use the
searches kept for them: a refresh, a first check after an edit (`trip["on_demand"]`) and a sweep may not.

### RunOptimizerWorkflow (Phase 4, not built)
Would survey date ranges for the cheapest dates. Gated behind the `beta_optimizer`
feature flag (DB `feature_flags` table; see `app/core/feature_flags.py`).

## Post-fetch filtering (`activities/price_check.py`)

Hotels only. Star rating, room types and views are applied in-memory after
fetching: `preferred_room_types` and `preferred_views` are matched against each
room's `title` and, for views, the hotel's `amenities`. Airlines, stops and cabin
are part of the flight search itself.

## Resilience

- Temporal retries transient network errors automatically; non-retriable errors
  mark the trip `Error`.
- When one side (flights or hotels) fails, the other is still saved. A trip whose
  check failed is checked again by `RetryFailedChecksWorkflow`.
- Notification events use an outbox-style at-least-once handoff processed by a
  dedicated activity.

## Debugging

Workflow/activity failures are visible in the **Temporal Web UI** (dev:
`http://localhost:8080`). Langfuse holds AI calls only, so workflows and
activities are not traced there.
App logs ship to **Axiom** via `app/core/observability.py` (`init_observability("vpt-worker")`
in `worker/__main__.py`) when `AXIOM_TOKEN`/`AXIOM_DATASET` are set; `service=vpt-worker`.
Log with structured fields: `logger.info("msg", extra={"event": "activity.<name>.ok", "trip_id": tid})`.
See the root `CLAUDE.md` Observability section. See `.claude/skills/debugging-prod/SKILL.md`.

## Commit scope

Use `feat(worker): …`, `fix(worker): …`, etc.
