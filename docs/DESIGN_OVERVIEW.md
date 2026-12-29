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
    temporal --> mainq["Worker: main queue"]
    temporal --> matrixq["Worker: Matrix queue"]
    api -- chat searches --> sources[Skiplagged, Kiwi.com, Google Flights]
    mainq --> sources
    matrixq --> matrix[ITA Matrix]
    mainq --> pg
    matrixq --> pg
    mainq --> out[Resend, Expo Push]
```

### 1.1 Clients

- **Web:** Next.js 16 (App Router). Trip list, trip detail, trip form, settings and the assistant. The trip list listens for new prices over server-sent events.
- **Mobile:** Expo SDK 58 with Expo Router, for iOS and Android. It has the same features as the web app. Push alerts are set up for iOS only.
- Both call the same `/v1/*` API and use types generated from its OpenAPI schema.

### 1.2 API (FastAPI)

- Owns the database schema and its Alembic migrations.
- **Sign-in:** Google OAuth 2.0 only. Web sessions are JWTs in HTTP-only cookies, and mobile sends a bearer token.
- **Assistant:** Groq runs the chat. Tool calls go through `services/mcp_router.py`, which checks the arguments against each tool's schema and runs the tool as the signed-in user.
- Starts Temporal workflows for refreshes, new trips and leg lists.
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

Matrix activities run on their own task queue, at most four at a time. `WORKER_ROLE` decides which queues a worker process serves: `all` (development), `main` or `matrix`. Production runs one `main` and one `matrix` worker.

A flexible-date optimizer is planned but not built. Its `beta_optimizer` flag exists and nothing uses it yet.

## 2. Price sources

Sources must be free and return exact fares. None needs an API key.

| Source | Client (`apps/api/app/clients/`) | Used for | Limits to know |
|:-------|:------|:---------|:---------------|
| Skiplagged MCP | `skiplagged.py` | All hotels; flights | The first 100 results of a search. Its round trips are two separate tickets or name no return flight |
| Kiwi.com MCP | `kiwi.py` | Flights | About 15 itineraries per search, no paging. Tracking merges several searches |
| Google Flights | `fast_flights.py`, `fast_flights_parser.py` | Flights; route price insights | Unofficial page fetch. One page per query |
| ITA Matrix | `ita_matrix.py` | Multi-city tickets | Unofficial. 20 to 55 seconds per search |

### 2.1 Choosing a flight source

Flights are priced per ticket. A ticket is a set of legs bought together: `one_way`, `round_trip` or `multi_city`.

- **One-way:** asks the source named by the `flight_provider` setting (`skiplagged`, `kiwi` or `fast_flights`; default `skiplagged`). A rate limit or a temporary failure moves on to the other two.
- **Round trip:** asks Google first, whatever the setting says, because Google prices each return flight for the chosen outbound. If Google fails, or the user's daily Google share is used up, it asks Kiwi. Skiplagged is not asked, because it lists no round trip on one ticket with both flights named.
  Its price is one ticket's, except from Kiwi, which does not say, so that price is labeled "may be two tickets". Two one-way searches (Skiplagged, then Kiwi) find what two tickets cost, and trip detail shows that apart when it is cheaper.
- **Multi-city:** asks ITA Matrix only. No other free source sells the same ticket, so a failure marks the ticket failed. It is never priced from separate fares.
- **Assistant search:** asks the `flight_provider` source only. The user is there to try again.

This is the default, with the `multi_city_trips` flag on. With it off, multi-city flights pause while the hotel keeps updating, flights can't be picked, and other trips (round trips included) are priced with one trip-level search through `flight_provider`, with fallback.

The rules live in `services/flight_provider.py` (choice and fallback, using [`provider-router`](https://pypi.org/project/provider-router/)), `worker/activities/ticket_pricing.py` (one-way and round trip) and `worker/activities/matrix_pricing.py` (multi-city).

### 2.2 One format for every source

Each source's differences are fixed in the API (the clients and `services/offers.py`), so clients show `/v1/*` fields as they are. For example, `flight_number` is always the full designator, such as `AS3361`. Skiplagged only gives flight numbers inside its offer id (`...trip=AC744-LH6825,TS251-AC401`), so `skiplagged_parser.py` reads them from there.

### 2.3 Hotels

The worker lists hotels for the stay dates, then loads room details for the 20 cheapest. Hotels always come from Skiplagged, with no fallback.

### 2.4 Call and cost limits

- Each user has a daily budget of provider calls, with a smaller share for Google. Scheduled checks count against the trip owner's budget.
- Paid APIs (today only Groq) are capped per user per day by `USER_DAILY_USD_CAP`. Each call reserves its worst-case cost before it is sent.
- Reaching a spending limit stops the request. It does not move on to another source. The one exception is the user's Google share: when only that is used up, price checks ask the next source.
- If Redis cannot be read, calls that cost money or provider budget are refused.
- Provider search results are not cached. Only Google's route insights are, for 24 hours.

## 3. How a price check runs

`PriceCheckWorkflow` starts from the daily schedule, a refresh, a new trip, or a change to one: a new flight pick or ticket grouping, resuming it, or undoing a purchase.

1. Load the trip. Skip the check if its owner has too little provider budget left today.
2. At the same time: price each flight ticket, fetch hotels, and ask Google for the route's typical fares (one-way and round trips only; best effort).
3. Filter by the trip's preferences (section 4).
4. Save one `price_snapshots` row, plus a price, the fares found and a flight list for each ticket. If flights or hotels failed, the other side is still saved. If every fetch failed, nothing is saved.
5. If the user changed a pick during the check, price the new picks.
6. Start loading lists for multi-city legs in the background, so they are usually ready when opened.
7. Compare with the trip's alert rule. When an alert channel is on, a drop is written to `notification_outbox`; push goes out now and email with the daily digest. The `email_notifications` and `push_notifications` flags both start off.
8. Start a `FareSweepWorkflow` for tickets whose other combinations were not all listed.

Temporal retries temporary failures. The web app's open event stream picks up the new snapshot by reading the database every few seconds.

### Comparing like with like

- A snapshot carries a key for the exact flights it priced (`flight_basis_key`) and the source it came from (`provider`).
- Alerts, verdicts and charts compare a day only with days that found a fare for the same flights. Missing days are left out, never estimated. Hotel-only alerts ignore the flights.
- "Any drop" alerts skip a check whose source differs from the one before. Threshold alerts compare the new price with the threshold only, and repeat only if the price falls further or has since gone back above it.
- Because every listed fare is saved (`snapshot_ticket_fares`), a newly picked flight shows its earlier prices right away.

## 4. Filtering

Applied in the worker after fetching. Hotels and trip-level flight searches are filtered in `worker/activities/price_check.py`, tickets in `ticket_pricing.py` and `matrix_pricing.py`.

- **Airlines:** keeps flights that use one of the chosen airlines. A multi-city ticket needs one on every leg.
- **Room types and views:** matched against room titles. Views are also matched against the hotel's amenities.
- **Star rating:** drops hotels below the minimum, and hotels with no rating when a minimum is set.

Skiplagged has no room type or view filter. Skiplagged and Kiwi do accept airline filters, which the app does not send yet. Stops and cabin are passed to the source.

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
    trips ||--o{ trip_excluded_offers : "removed options"
```

- **`trip_legs`** holds each flight's route, date and picked flight. **`trip_tickets`** groups legs priced together.
- **`price_snapshots`** holds the flight, hotel and total price of one check, its source, Google's route insights and the raw data.
- **`snapshot_leg_offers`** rows are deleted after 30 days, except the newest for each current leg. Prices and fares are kept.
- **`notification_rules`** holds the threshold and whether it applies to the trip, flight or hotel total.
- `conversations` and `messages` hold assistant chats. `feature_flags` and `app_settings` hold switches an admin can change without a redeploy.

## 6. Patterns

- **Durable workflows:** Temporal runs multi-step work, retries temporary failures and keeps partial results.
- **Outbox:** a price drop is stored once per snapshot before anything is sent, so a retry does not create it twice.
- **Idempotency:** `POST /v1/trips` needs an `X-Idempotency-Key`, kept in Redis for 24 hours.
- **Workflow versioning:** changes to running workflows sit behind `workflow.patched(...)`, so runs already in progress can still replay.

## 7. Deployment

- **Local:** `docker-compose.yml` runs every service.
- **Production:** self-hosted from [`infra/docker-compose.prod.yml`](../infra/docker-compose.prod.yml), with images built on each merge to `main`. All ports bind to loopback, and a Cloudflare Tunnel brings in public traffic for the web app and API.
- **Matrix worker:** runs on the host network. Matrix keeps a connection silent for up to a minute, and the Docker bridge on the current host drops connections idle that long.
- **Mobile:** EAS, described in [`mobile-cicd.md`](mobile-cicd.md).
