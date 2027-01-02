# Design Overview

How Vacation Price Tracker fits together: the services, where prices come from, how a price check runs, and what is stored. Per-app detail lives in [`apps/api/CLAUDE.md`](../apps/api/CLAUDE.md), [`apps/worker/CLAUDE.md`](../apps/worker/CLAUDE.md), [`apps/web/CLAUDE.md`](../apps/web/CLAUDE.md) and [`apps/mobile/CLAUDE.md`](../apps/mobile/CLAUDE.md).

## 1. System architecture

A monorepo with two clients, an API, and Temporal workers. PostgreSQL holds the data and Redis holds short-lived state.

```mermaid
flowchart LR
    web[Web app] --> api[API]
    mobile[Mobile app] --> api
    api --> pg[(PostgreSQL)]
    api --> redis[(Redis)]
    api --> groq[Groq]
    api --> temporal[Temporal]
    temporal --> worker[Worker]
    api -- chat searches --> sources[SearchApi]
    worker --> sources
    worker --> pg
    worker --> out[Resend, Expo Push]
```

### 1.1 Clients

- **Web:** Next.js 16 (App Router). Trip list, trip detail, trip form, settings and the assistant. The trip list listens for new prices over server-sent events.
- **Mobile:** Expo SDK 58 with Expo Router, for iOS and Android. It has the same features as the web app. Push alerts are set up for iOS only.
- Both call the same `/v1/*` API and use types generated from its OpenAPI schema.

### 1.2 API (FastAPI)

- Owns the database schema and its Alembic migrations.
- **Sign-in:** Google or Apple, no local passwords. One account can have both. Web sessions are JWTs in HTTP-only cookies, and mobile sends a bearer token.
- **Assistant:** Groq runs the chat. Tool calls go through `services/mcp_router.py`, which checks the arguments against each tool's schema and runs the tool as the signed-in user.
- Starts Temporal workflows for refreshes and new trips.
- Errors are RFC 7807 Problem Details JSON.

### 1.3 Worker (Temporal)

The worker shares the API's models and writes to the database directly.

| Workflow | What it does |
|:---------|:-------------|
| `ScheduledRefreshAllUsersWorkflow` | Daily: expires past trips, refreshes every user's active trips, then sends digests and the health check |
| `RefreshAllTripsWorkflow` | Checks all of one user's active trips |
| `PriceCheckWorkflow` | Checks one trip (section 3) |
| `FareSweepWorkflow` | After a check, prices flight combinations the check did not reach |
| `LegBoardWorkflow` | Fills one multi-city leg's list of flights |
| `LegOneWayWorkflow` | Lists one-way fares for a multi-city ticket's legs |
| `SendDailyDigestsWorkflow` | Emails each user their price drops |
| `RunHealthCheckWorkflow` | Emails the operator a system summary |

## 2. Price sources

Prices come from one paid source, **SearchApi** (`clients/searchapi.py`), which returns Google Flights and Google Hotels results as JSON. Snapshots from before 2026-12-30 came from earlier free sources, and their `provider` says which. A price must be a listed one: no estimates, and no second source when SearchApi fails.

### 2.1 How it is used

- **Flights** (`services/searchapi_pricing.py`). One walk prices every kind of ticket: list the first flight, follow the pick (or the cheapest), list the next, then ask who sells the whole ticket. Separate tickets are left out. The lists show Google's lowest price from any seller; the tracked price is the seller lookup's.
- **Fare rules** (`services/fare_rules.py`). The price is the cheapest fare the trip's settings allow. `include_basic_fares` and `include_agency_fares` are both off by default. A fare whose seat selection is not listed is shown that way, never guessed. When no fare is allowed the next-cheapest first flights are tried too (`OPEN_STARTS`, 3 in all). When none has one, the ticket's status is `no_fare` and it names the cheapest fare left out.
- **Wrong answers.** "No results" is asked once more, and sellers listed for other flights than the ones asked about are refused. An answer that disagrees with the list before it is asked again, and the ticket fails if it keeps disagreeing.
- **Hotels.** Google Hotels for the city and dates, then room rates for the cheapest. Vacation rentals are left out. Google takes no number of rooms, so more than one room is one room's rate times the rooms.
- **History.** The source is part of `flight_basis_key`, so prices from before the switch are a separate series. The fare settings are part of the search digest, so changing one starts a new series too, re-arms the alert and checks the trip again.
- **Other combinations** (`services/searchapi_sweep.py`). A daily sweep prices flight combinations nobody picked, the ones on the trip's chart first and then the cheapest, within a fixed number of searches per ticket. A combination it does not reach has no entry.
- **Failures.** The snapshot keeps no flight price, the page keeps the last one with its date, and `RetryFailedChecksWorkflow` checks the trip again at 9 AM and 3 PM Pacific.
- **Limits.** `SEARCHAPI_DAILY_SEARCHES` (320) for the whole app, with `SEARCHAPI_CHECK_RESERVE` (100) of them, or more when the day's checks need more, kept for price checks; each search also counts toward the user's `USER_DAILY_USD_CAP`.

- **Without tickets.** With the `multi_city_trips` flag off, flights are not priced and only the hotel updates.

### 2.2 One format for every snapshot

Clients show `/v1/*` fields as they are. `services/offers.py` still reads the shapes the earlier sources saved, so old snapshots keep working. For example, `flight_number` is always the full designator, such as `AS3361`.

### 2.3 Call and cost limits

- Paid APIs (Groq and SearchApi) are capped per user per day by `USER_DAILY_USD_CAP`. Each call reserves its worst-case cost before it is sent. Scheduled checks count against the trip owner's budget.
- Reaching a spending limit stops the request.
- If Redis cannot be read, calls that cost money are refused.
- Tracked prices are asked for on every check. Flight lists up to an hour old are reused after a new pick and by the daily sweep; Google's route insights are kept for 24 hours.

## 3. How a price check runs

`PriceCheckWorkflow` starts from the daily schedule, a refresh, a new trip, or a change to one: a new flight pick or ticket grouping, resuming it, or undoing a purchase.

1. Load the trip. Skip the check if too few searches are left today.
2. At the same time: price each flight ticket, fetch hotels, and ask Google for the route's typical fares (one-way and round trips only; best effort).
3. Filter by the trip's preferences (section 4).
4. Save one `price_snapshots` row, plus a price, the fares found and a flight list for each ticket. If flights or hotels failed, the other side is still saved. If every fetch failed, nothing is saved.
5. If the user changed a pick during the check, price the new picks.
6. Compare with the trip's alert rule. When an alert channel is on, a drop is written to `notification_outbox`; push goes out now and email with the daily digest. The `email_notifications` and `push_notifications` flags both start off.
7. Start a `FareSweepWorkflow` for each priced ticket, to look up other combinations.

Temporal retries temporary failures. The web app's open event stream picks up the new snapshot by reading the database every few seconds.

### Comparing like with like

- A snapshot carries a key for the exact flights it priced (`flight_basis_key`) and the source it came from (`provider`).
- Alerts, verdicts and charts compare a day only with days that found a fare for the same flights. Missing days are left out, never estimated. Hotel-only alerts ignore the flights.
- "Any drop" alerts skip a check whose source differs from the one before. Threshold alerts compare the new price with the threshold only, and repeat only if the price falls further or has since gone back above it.
- Because every fare looked up is saved (`snapshot_ticket_fares`), a newly picked flight usually shows earlier prices right away.

## 4. Filtering

Applied in the worker after fetching. The filters are in `worker/activities/price_check.py`.

- **Room types and views:** matched against room titles. Views are also matched against the hotel's amenities.
- **Star rating:** drops hotels below the minimum, and hotels with no rating when a minimum is set.

Airlines, stops and cabin are part of the flight search itself.

## 5. Data model

The main tables, simplified:

```mermaid
erDiagram
    users ||--o{ trips : owns
    users ||--o{ device_tokens : "gets push on"
    trips ||--o| trip_flight_prefs : has
    trips ||--o| trip_hotel_prefs : has
    trips ||--o| notification_rules : has
    trips ||--o{ trip_tickets : "is bought as"
    trip_tickets ||--o{ trip_legs : covers
    trips ||--o{ price_snapshots : "is priced by"
    price_snapshots ||--o{ snapshot_ticket_prices : "price per ticket"
    price_snapshots ||--o{ snapshot_ticket_fares : "every fare found"
    price_snapshots ||--o{ snapshot_leg_offers : "flight list per leg"
    price_snapshots ||--o| notification_outbox : triggers
    trips ||--o{ trip_purchases : "bought side"
    trip_purchases ||--o| hotel_cancellations : "free until"
    hotel_cancellations ||--o{ cancellation_reminders : "reminds"
    trips ||--o| trip_extra_costs : "costs the user adds"
    trips ||--o{ trip_excluded_offers : "removed options"
    trips ||--o{ trip_compared_flights : "other flights on the chart"
```

- **`trip_legs`** holds each flight's route, date and picked flight. **`trip_tickets`** groups legs priced together.
- **`price_snapshots`** holds the flight, hotel and total price of one check, its source, Google's route insights and the raw data.
- **`snapshot_leg_offers`** rows are deleted after 30 days, except the newest for each current leg. Prices and fares are kept.
- **`notification_rules`** holds the threshold and whether it applies to the trip, flight or hotel total.
- `conversations` and `messages` hold assistant chats. `feature_flags` holds switches an admin can change without a redeploy. `app_settings` is no longer used.

## 6. Patterns

- **Durable workflows:** Temporal runs multi-step work, retries temporary failures and keeps partial results.
- **Outbox:** a price drop is stored once per snapshot before anything is sent, so a retry does not create it twice.
- **Idempotency:** `POST /v1/trips` needs an `X-Idempotency-Key`, kept in Redis for 24 hours.
- **Workflow versioning:** changes to running workflows sit behind `workflow.patched(...)`, so runs already in progress can still replay.

## 7. Deployment

- **Local:** `docker-compose.yml` runs every service.
- **Production:** a Google Cloud server, run from [`infra/docker-compose.prod.yml`](../infra/docker-compose.prod.yml), with images built on each merge to `main`. All ports bind to loopback, and a Cloudflare Tunnel brings in public traffic for the web app and API.
- **Mobile:** EAS, described in [`mobile-cicd.md`](mobile-cicd.md).
