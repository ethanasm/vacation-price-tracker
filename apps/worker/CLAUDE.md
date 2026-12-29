# apps/worker — Temporal Workflows

Temporal SDK for Python. Runs the distributed price-tracking workflows. The worker
fetches prices from SearchApi, applies post-fetch filters, and writes
`PriceSnapshot` rows **through the API's models** — the API owns the database, the
worker shares its SQLModel models via `PYTHONPATH=/app/apps/api:/app/apps/worker`.

See the root `CLAUDE.md` for repo-wide conventions and `apps/api/CLAUDE.md` for the
Skiplagged client and data model.

## Layout

```
apps/worker/worker/
├── __main__.py          # `python -m worker` entrypoint (registers w/ Temporal)
├── workflows/           # RefreshAllTripsWorkflow, PriceCheckWorkflow, RunOptimizerWorkflow
└── activities/          # price_check.py (search + filter_results_activity), notify, …
apps/worker/tests/       # pytest; integration tests marked `-m integration`
```

## Nx targets

| Command | What it does |
|---------|--------------|
| `pnpm nx run worker:lint` | `ruff check apps/worker/` |
| `pnpm nx run worker:test` | `pytest apps/worker/tests -v` |
| `pnpm nx run worker:test:coverage` | `pytest --cov=worker --cov-fail-under=95` (gate) |
| `pnpm nx run worker:test:integration` | `pytest -m integration` (Temporal dev server) |
| `pnpm nx run worker:dev` / `worker:start` | `python -m worker` |

95% coverage gate, same as the API.

## Scheduled jobs (cron)

Temporal schedules are created/updated idempotently on worker startup by
`schedule_bootstrap.py` (`ensure_daily_refresh_schedule` + `ensure_daily_health_schedule`),
all with `ScheduleOverlapPolicy.SKIP`. Times are UTC.

| Schedule id | Cron (env) | Default | Workflow | What it does |
|:------------|:-----------|:--------|:---------|:-------------|
| `daily-price-refresh` | `DAILY_REFRESH_CRON` | `0 6 * * *` | `ScheduledRefreshAllUsersWorkflow` | Refresh every active trip, then chain the user price-drop digest. |
| `retry-failed-checks` | `RETRY_FAILED_CRON` | `0 10,16 * * *` | `RetryFailedChecksWorkflow` | With SearchApi only: check again the trips whose last check failed (one price source, so an outage has no fallback). |
| `daily-health-check` | `DAILY_HEALTH_CRON` | `0 7 * * *` | `RunHealthCheckWorkflow` | Run system health checks and email an ops summary to `ADMIN_EMAILS`. |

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

**With `flight_provider` on `searchapi`** (`price_source` in the trip payload)
the same workflows run on one source: `price_ticket_activity` walks any ticket
kind through SearchApi, multi-city included, on the main queue; hotels and room
rates come from it too; there is no Matrix search and no two-ticket search, and
route insights are one SearchApi search, cached for a day. `price_more_combinations_activity` is the daily sweep: up to
`SEARCHAPI_SWEEP_MAX` (60) searches a ticket, cheapest combinations first, an
even share of the day's searches after `SEARCHAPI_CHECK_RESERVE`. `price_source`
is part of the activity payload so a running check never changes source midway.
Trip-level flight searches save no price from SearchApi, because its lists show the
lowest price from any seller, so flights need the `multi_city_trips` flag on.
What follows about Skiplagged, Kiwi, Google and Matrix is the earlier sources.

### RefreshAllTripsWorkflow
Orchestrates updating all active trips for a user. Triggered by the manual refresh
button (`POST /v1/trips/refresh-all`) and the daily cron (`daily_refresh_cron`,
default `0 6 * * *`). When it ends it releases the user's refresh-all lock only
if the lock holds this run's workflow id (`release_refresh_lock`, behind
`workflow.patched("refresh-lock-owner-v1")`), so a cron run cannot clear a lock
a manual run is holding.

### RunHealthCheckWorkflow
Daily system-health digest (showbook's `runHealthCheck` analog). One activity
(`run_health_check_activity`) runs independent checks in parallel — each catching
its own errors → a `CheckResult{name, status: ok|warn|fail|unknown, summary}` —
rolls them up, and emails a color-coded summary to `ADMIN_EMAILS` via `ResendClient`
(idempotency key `health-summary-{date}`; skips when `ADMIN_EMAILS`/`RESEND_API_KEY`
unset; **never throws**). Checks: DB/Redis/Temporal connectivity, snapshot
freshness, errored trips, notification-outbox failures, daily backstop usage
(paid APIs in dollars, plus Skiplagged, Kiwi and Google call counts),
yesterday's Groq use against the app's daily limit (`groq_budget`),
yesterday's paid spend (`spend_yesterday`: total, top 5 users, who hit the
daily cap; always `ok`, and its logged summary carries counts instead of the
addresses the email shows), last refresh-run outcome (`fail` when there were
trips to price and none was, even though every user's refresh "completed"), and Axiom error volume
(`unknown` when `AXIOM_QUERY_TOKEN` unset). Subject: `[VPT health] OK|FAIL|WARN|UNKNOWN`.

### PriceCheckWorkflow
Single trip, saga-style (Temporal handles retries/compensation).

**Every provider call is charged to the trip's owner** (`app/core/spend.py`,
details in `apps/api/CLAUDE.md`), for the daily cron as much as for a manual
refresh. `load_trip_details` returns the owner (`user_id`, `owner_exempt`) and
the fetch activities run under `_billed_to_owner`. Before fetching,
`admit_price_check_activity` (behind `workflow.patched("admit-price-check-v1")`)
skips the check when the owner has fewer than `PRICE_CHECK_CALLS` (30) calls
left today: the run returns `skipped: "provider_budget"` and logs
`price_check.skipped_budget`, and the trip is picked up again after the UTC
reset. In the fetch activities a refused call (the owner's budget or a global
backstop) is non-retryable; an unreadable meter is retried, and nothing is
sent until it answers. The daily cron also drops users who may no longer use the app
(`get_all_user_ids_with_active_trips` filters on `may_use_app`: approved and
admitted, logging `trips.users.not_admitted`), so an account an admin turned
off, removed or blocked stops costing calls. Steps:
1. `search_flights_all` via the active flight provider — Skiplagged (the
   first 100 results, all it serves), Kiwi (union of `COVERAGE_QUERIES` samples
   deduped by segment fingerprint — each stateless call returns a varying
   ~15-pairing sample that can miss whole carriers), or fast-flights (Google
   Flights scraper; one ranked page per query) — selected per-fetch by the
   `flight_provider` app setting (`fetch_flights_activity` reads the DB
   setting, so a change applies to the next refresh with no worker restart).
2. `search_hotels_all(max_pages=4)`, then `get_hotel_details` for the top 20
   cheapest hotels (parallel) for room-level data.
   Alongside steps 1-2 (same `gather`), when the trip tracks flights:
   `fetch_route_insights_activity` asks Google Flights for the route's price
   insights (verdict, typical band, history). It is always a separate
   fast-flights request, whichever provider serves fares. Best-effort: one attempt, 60s
   timeout, any failure leaves the insights `None` and the run carries on.
   Behind `workflow.patched("route-insights-v1")`; recorded histories in
   `tests/fixtures/price_check_history_*.json` are replayed by
   `test_price_check_route_insights_replays_recorded_history`.
3. `filter_results_activity` applies post-fetch filters (see below).
4. Save `PriceSnapshot` (with `raw_data` JSONB for debugging, a `provider`
   marker naming the flight provider the data came from, and `route_insights`).
   On the ticket path (`multi_city_trips` on and the trip's `pricing_path` is
   `legs`), step 1 is instead one `price_ticket_activity` per ticket (behind
   `workflow.patched("ticket-pricing-v1")`); the snapshot's `flight_price` is
   the sum of the tickets' prices (none if any ticket has none), and the save
   adds a `snapshot_ticket_prices` and a `snapshot_ticket_fares` row per ticket,
   a `snapshot_leg_offers` board per leg and the run's `flight_basis_key`. Boards older than 30 days
   are pruned, except each live leg's newest. Step 5 compares a flight price
   only with snapshots of the same `flight_basis_key`, or that found a fare for
   the same flights.
5. Check `NotificationRule` thresholds, queue notification events.
6. Push the update to the UI over SSE.

Auto-expires trips past their travel dates (`expire_past_trips`).

### ITA Matrix queue and LegBoardWorkflow
Multi-city tickets are priced by ITA Matrix (see `apps/api/CLAUDE.md`). Its
activities run on their own task queue, `{TEMPORAL_TASK_QUEUE}-matrix`
(`worker/queues.py`), served by one worker with `MATRIX_MAX_SEARCHES`
(4) activity slots, so the server sends Matrix at most four searches at once.
A search takes 20 to 55 seconds whatever it asks for: one exact flight pair
takes as long as an open trip, and changing request options made no clear
difference (2026-12-29). Four sent together did not slow each other. So speed comes
from searching side by side and before the user asks. A wide search can't stand
in for a pinned one: on a three-flight trip it listed the same flights at
$4,585 that the pinned search sold for $3,462. `WORKER_ROLE` picks what a worker
process serves: `all` (dev and tests), `main` (everything but Matrix) or
`matrix` (the Matrix queue only). Production runs both: `worker` with `main`,
and `worker-matrix` with `matrix` on the **host network**, reaching Postgres,
Redis and Temporal on their loopback ports (5436, 6381, 7235). Matrix sends
nothing for up to a minute while it searches, and the WSL host's Docker bridge
drops a connection idle that long.
`MATRIX_WORKER_DATABASE_URL` overrides its database URL. On the ticket path a
`multi_city` ticket's `price_ticket_activity` call goes to that queue (behind
`workflow.patched("matrix-tickets-v1")`). `LegBoardWorkflow`
(`workflows/leg_board.py`, id `leg-board-{leg_id}`, started by
`POST /v1/trips/{id}/legs/{leg}/board`) runs two searches, one after the
other, and merges each into the leg's board under a row lock
(`merge_leg_board`, which is told the kind of rows it gets, so an empty search
clears its old rows). First, on the main queue,
`load_leg_board_one_way_activity` asks the `flight_provider` setting (Google
in production, a few seconds) for that leg's one-way fares; they land as
`one_way` rows, a separate ticket each, and leave the board `partial`. It
gets 60s to run and 90s with queueing; a failure, a timeout or a budget stop
only skips it, and it is skipped when the owner has fewer than
`PRICE_CHECK_CALLS` calls left, so opening legs never costs the daily price
check. Then, on the Matrix queue, `load_leg_board_activity` runs one Matrix
search with that leg open and the others pinned to their picks; its rows are
one-ticket `total`s and complete the board. Rows searched for
picks that changed meanwhile are dropped, one-way and Matrix alike. A flight Matrix
prices is listed once, at its total; each kind is capped at
`BOARD_MAX_OPTIONS` on its own, so a full Matrix list never pushes out the
one-way rows. Matrix drops a flight with the same fare and first flight as
one it lists but a later arrival (LH459 + LH1960 behind LH459 + LH1952,
2026-12-13), so the one-way rows are what list it; picking one pins it in the
price check's Matrix search, which prices it on one ticket when the fares
combine. When they don't (a carrier Matrix doesn't sell, say), the ticket is
`pick_not_found` and the row says the flight isn't sold on one ticket with
the other flights and offers "Book it separately". Runs started before this
replay the Matrix search alone; recorded histories of both kinds are in
`tests/fixtures/leg_board_history_*.json` (`workflow.patched("leg-board-one-way-v1")`). After
either Matrix search the activity makes one more, best-effort call for the
booking details of the solutions behind the board's options, so each flight
carries its own airports and times (`_with_segments` in
`activities/matrix_pricing.py`). That call shares the search's activity and so
holds its Matrix slot, but for at most `DETAILS_TIMEOUT_SECONDS` (5s; it
took 0.4s live for 15 solutions after a 43s search). Past that, or with too
little of the activity left, the board is written with the search's times.

After it saves, `PriceCheckWorkflow` starts a `LegBoardWorkflow` for every
leg Matrix priced with its pick pinned (`ahead_of`, that
snapshot; id `leg-board-ahead-{leg_id}-{snapshot_id}`, abandoned so the price check doesn't wait;
`workflow.patched("leg-boards-ahead-v1")`), so the list is usually there when
the leg is opened. It runs the Matrix search alone (Google's daily calls are
few, and opening the leg asks for them), queues behind the searches someone
waits for (`AHEAD_PRIORITY`), does nothing for a board already complete or a
snapshot no longer the newest, and is skipped when the owner has fewer than `PRICE_CHECK_CALLS`
calls left. Opening the leg while it runs starts the usual load beside it.

`LegOneWayWorkflow` (same module, id `leg-one-way-{ticket_id}`, started by
`POST /v1/trips/{id}/legs/{leg}/one-way`) runs `load_leg_board_one_way_activity`
for each leg it is given, one after the other, with the same 60s and 90s
limits and one attempt; one leg failing leaves the others. The clients start
it when a multi-city leg opens, so each leg lists its flights sold separately
and a pick on one leg still shows the other airlines on the next. Its rows
carry `searched_at`, and the price check's save keeps a leg's one-way rows of
the same search (and the one-way fares kept on one-ticket rows as
`one_way_price`) for up to `KEEP_LIST_SECONDS` (an hour), so a new pick's
board still lists them. On a picked leg's board (the pick alone, kept list
or not) the pick's new row takes the same fare (`with_one_way_fares`), since
the other leg's two-ticket totals add it.

### What two tickets cost (`_two_tickets` in `activities/ticket_pricing.py`)
A round trip is priced as one ticket. Beside that search, the activity asks for
its two one-way lists from one source (Skiplagged, then Kiwi, never Google), and
the check saves them in `price_snapshots.raw_data["two_tickets"][ticket_id]`.
Trip detail pairs them for the current picks when it is read, so a new pick needs
no new search. It is best effort: a failure, a spend stop or 10 seconds a
source (`TWO_TICKETS_TIMEOUT_SECONDS`) leaves the note out and never costs the ticket
its price. Google's price level counts two-ticket fares, so the save drops "low"
unless the one-ticket price reaches the typical range's low end. The first
priced check after an alert about a round trip priced the old way restates the
rule's `last_notified_price` at the new price (`_restate_last_alert`), so the switch neither alerts nor hides a drop.

### Fares for every combination (FareSweepWorkflow)
A check prices the current picks but saves every fare its searches listed, as
one `snapshot_ticket_fares` row per ticket: a picks key (each leg's pick joined
by `|`, `-` for an open leg, empty for no picks) to its fare. Trip detail,
insights and the drop comparison read earlier checks at the current picks' fare
from there, so a new pick has a history (`app/services/ticket_fares.py`). The
`search` entry is a digest of the travelers, cabin, stops and airlines, with the
one-ticket mark on a round trip: an edit
to those keeps the ticket and its picks, so rows are read and added to only for
the same search, and only within six hours of the check (`fare_store.py`).

What a check lists depends on the source. Skiplagged and Kiwi list whole pairs
and a one-way list is complete, so nothing is left over. Google lists returns
for one outbound only, and a Matrix ticket with a pick pinned lists only what
goes with it. For those two, `PriceCheckWorkflow` starts a `FareSweepWorkflow`
after the save (`workflows/fare_sweep.py`, id `fare-sweep-{ticket_id}`,
abandoned, `workflow.patched("fare-sweep-v1")`):

- **Google round trip:** `price_more_returns_activity` asks for the returns of
  the `PAIR_SWEEP_OUTBOUNDS` (20) cheapest outbounds, plus any picked in the
  last 30 days. It makes one call every 5 seconds across all trips (a slot in
  Redis), prices each outbound once a UTC day, and stops after two empty
  answers in a row, since Google answers a client it turns away with an empty
  page. It leaves the owner enough Google calls for one check of each active
  trip and three new picks (`_google_reserve`).
- **Two-flight Matrix ticket with a pick:** `price_open_ticket_activity` makes
  one search a day with both flights open, on the Matrix queue behind the
  searches someone waits for.

A Matrix search with two or more legs open on a trip of three or more can list
a combination well above its real price ($4,585 against $3,462, 2026-12-29), so
`solution_fares` keeps only the searched picks' own price from those. Longer
tickets fill in as their legs are opened or loaded ahead, each with one leg open.
The provider is not part of the key: a day's fare can come from another source
than today's, and its snapshot's `provider` marker says which.

### RunOptimizerWorkflow (Phase 4)
Surveys date ranges via the Skiplagged flexible calendar: generate up to 90 date
combinations, fetch in parallel with rate limiting, rank by total price, verify the
top 5 against live data. Gated behind the `beta_optimizer` feature flag (DB
`feature_flags` table; see `app/core/feature_flags.py`).

## Post-fetch filtering (`activities/price_check.py`)

Both are applied in-memory after fetching, but for different reasons — and one
of them is no longer a good reason:

1. **Airlines** — match `trip.flight_prefs.airlines` against carrier codes.
   *Skiplagged actually supports this server-side* (`preferredAirlines` /
   `excludedAirlines` on `sk_flights_search`); filtering in-memory means
   fetching and discarding results the API could have excluded. Worth pushing
   down to the provider where supported. Current implementation:
   Kiwi offers carry structured `outbound`/`inbound` segments (read directly);
   fast-flights offers carry a `carrier_codes` list spanning outbound + any
   attached return options;
   Skiplagged codes are parsed from the `id` field via `parse_flight_segments()`.
2. **Room types / views** — genuinely unavailable provider-side
   (`sk_hotels_search` accepts only city, dates, occupancy, and paging), so
   this one has to stay in-memory: match `preferred_room_types` and
   `preferred_views` against each room's `title` (from `get_hotel_details`)
   and the hotel's `amenityNames`.

## Resilience

- Temporal retries transient network errors automatically; non-retriable errors
  mark the trip `Error`.
- Survives Skiplagged `429`s with backoff and partial snapshots rather than failing
  the whole run.
- Notification events use an outbox-style at-least-once handoff processed by a
  dedicated activity.

## Debugging

Workflow/activity failures are visible in the **Temporal Web UI** (dev:
`http://localhost:8080`). LLM/MCP traces (if the worker calls them) go to Langfuse.
App logs ship to **Axiom** via `app/core/observability.py` (`init_observability("vpt-worker")`
in `worker/__main__.py`) when `AXIOM_TOKEN`/`AXIOM_DATASET` are set; `service=vpt-worker`.
Log with structured fields: `logger.info("msg", extra={"event": "activity.<name>.ok", "trip_id": tid})`.
See the root `CLAUDE.md` Observability section. See `.claude/skills/debugging-prod/SKILL.md`.

## Commit scope

Use `feat(worker): …`, `fix(worker): …`, etc.
