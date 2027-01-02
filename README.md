# Vacation Price Tracker

Track the flights and hotels for a trip you're planning and find out when the total is cheap enough to book. Prices are checked every morning, each trip shows today's total beside its recent low and its typical price, and you get an email or iOS push alert when it drops below your target. It has a web app and an iOS/Android app.

**[vacation-price-tracker.ethanasm.me](https://vacation-price-tracker.ethanasm.me)** (sign-in is limited to invited accounts for now)

![Trips list with each trip's tracked price and its change since the day before](docs/screenshots/web-trips-dark.webp)

## What it does

- **Track a whole trip.** Flights, a hotel, or both, priced as one total. Flights can be one-way, round trip or multi-city.
- **Review prices before you track.** A trip you set up in the New trip form is priced first, so you can compare flights and hotels and pick yours before you save it.
- **See whether today is a good day.** Each trip shows its total, the change since the day before, the 30-day low, the typical price and a chart of its history.
- **Pick your flights and hotel.** Choose a flight for each leg and see the price history of exactly those flights.
- **Compare flights over time.** Add up to three other sets of flights to the price chart, see what each costs against yours on any day, and track one of them instead if it wins.
- **Find the cheapest dates.** Best Week Finder estimates every departure day in a window and checks the real price of the best three. Nearby Dates does the same around a trip you already track.
- **Get alerted.** A daily email digest and iOS push when a trip drops below your target.
- **Book with the seller.** See who sells your flights or hotel now, what each fare includes and what it costs for everyone, then book on the seller's own site.
- **Keep tracking what's left.** Mark the flights or the hotel as bought. That side stops being checked, and the trip shows what you paid and what is left to buy.
- **Don't miss a free cancellation.** Save a booked hotel's cancellation deadline and get a reminder before it passes.
- **Ask in plain language.** A chat assistant creates trips, changes alerts and says whether to book or wait, based on your tracked prices.

## Screenshots

Screens from a demo account; `pnpm screenshots:readme` regenerates them.

**Know when a price is good.** The trip page puts today's total beside its 30-day low, its typical price and your target, with the flights and hotel that make it up. Point at a day on the chart, or drag along it, to see its price.

![Trip page with the tracked total, price history, flights and hotel](docs/screenshots/web-trip-detail-dark.webp)

**Compare flights on the chart.** Each set of flights gets its own line and its own row, with its price and the difference from yours. A dashed line covers days when those flights weren't priced, and an open dot marks where a later history starts.

![Trip page chart with the tracked flights and two other sets of flights](docs/screenshots/web-compare-flights-dark.webp)

**Find your best week.** Give a route, a number of nights and a window of dates. Every day gets an estimate, and the best three get a checked price you can track.

![Best Week Finder calendar for Barcelona with three verified weeks](docs/screenshots/web-best-week-dark.webp)

**Try nearby dates.** From a trip, see what leaving a few days earlier or later would cost for the same travelers, nights and hotel settings.

![Nearby dates for a Maui trip, with a week $527 cheaper than the tracked one](docs/screenshots/web-nearby-dates-light.webp)

**Compare and switch.** Each flight and the hotel has a list of options with filters. Pick one to track it, or follow the cheapest.

![Hotel options for a family trip, priced for the full stay](docs/screenshots/web-trip-hotels-light.webp)

**Ask the assistant.** It answers from your tracked prices. (The reply in these shots is scripted, since the capture runs without a Groq key; its figures match the demo data.)

![Assistant answering which trips to book](docs/screenshots/web-chat-dark.webp)

**Take it with you.** The iOS and Android app has the same screens (captured from its Expo web build).

<p>
  <img src="docs/screenshots/mobile-trips.webp" width="200" alt="Mobile trips list with tracked prices">
  <img src="docs/screenshots/mobile-trip-detail.webp" width="200" alt="Mobile trip page with the tracked total, flights and hotel">
  <img src="docs/screenshots/mobile-compare-flights.webp" width="200" alt="Mobile price chart comparing three sets of flights on one day">
  <img src="docs/screenshots/mobile-nearby-dates.webp" width="200" alt="Mobile nearby dates with three verified weeks">
  <img src="docs/screenshots/mobile-chat.webp" width="200" alt="Mobile assistant chat">
</p>

## Tech stack

| Part | Built with |
|:-----|:-----------|
| Web (`apps/web`) | Next.js 16 (App Router), React 19, Tailwind 4, shadcn/ui |
| Mobile (`apps/mobile`) | Expo SDK 58, Expo Router, React Native; released through EAS |
| API (`apps/api`) | FastAPI, Python 3.12, SQLModel, Alembic |
| Worker (`apps/worker`) | Temporal SDK for Python |
| Storage | PostgreSQL (trips and price history), Redis (idempotency keys, rate limits, spend counters, sessions) |
| Assistant | Groq (GPT OSS 120B) calling the app's own tools |
| Sign-in | Google or Apple, no local passwords |
| Subscriptions | RevenueCat, with Stripe on the web and in-app purchase on iOS |
| Delivery | Resend (email), Expo Push (iOS) |
| Logs | Structured logs to stdout, shipped to Axiom when configured |
| Tests and quality | pytest, Jest, Playwright, Maestro, Ruff, Biome, SonarCloud |

## Architecture

```mermaid
flowchart LR
    web[Web app<br/>Next.js] --> api
    mobile[Mobile app<br/>Expo] --> api
    api[API<br/>FastAPI] --> pg[(PostgreSQL)]
    api --> redis[(Redis)]
    api --> groq[Groq]
    api -- chat searches --> providers
    api -- starts workflows --> temporal[Temporal]
    temporal --> worker[Worker]
    worker --> pg
    worker --> providers[SearchApi]
    worker --> alerts[Resend, Expo Push]
```

1. A daily schedule, a refresh, the assistant or a change to the trip (such as a new flight pick) starts a price check.
2. The worker prices the trip's flights ticket by ticket and its hotels side by side, filters them by your preferences, and saves one price snapshot. If one side fails, the other is still saved.
3. It compares the new price with your threshold and with earlier checks of the same flights. A push goes out right away, and emails go out once a day as a digest.
4. Every fare the check found is kept, so a flight you pick later already has a history.

[`docs/DESIGN_OVERVIEW.md`](docs/DESIGN_OVERVIEW.md) covers the workflows, data model and provider rules in detail.

## Where prices come from

Flights and hotels come from one paid source, [SearchApi](https://www.searchapi.io), which returns what Google Flights and Google Hotels list. Every price is a fare or rate listed for exactly what you track. Nothing is estimated.

- **Flights.** One-way, round-trip and multi-city tickets are each priced as one ticket. A price check finds who sells your flights and at which fares, then uses the cheapest fare your settings allow.
- **Fare settings.** By default VPT tracks the airline's own fare and leaves out basic fares, where choosing a seat costs extra or isn't offered. Two switches per trip include basic fares or travel agencies. When a seller doesn't say what a fare includes, the app says "seat selection not listed".
- **Hotels.** Hotels for your dates, then room rates for the cheapest ones. Vacation rentals are left out. For two or more rooms, the price is one room's rate times the number of rooms.
- **When SearchApi can't answer.** The last price stays, with its date, and the check runs again later that day. There is no second source.
- **Price history.** Each check keeps the fare it found for your flights, and a daily sweep looks up other flight combinations, the ones on your chart first and then the cheapest, so a flight you pick later usually has a history. Prices from before the move to SearchApi are never compared with prices after it.
- **Limits.** The app makes at most `SEARCHAPI_DAILY_SEARCHES` searches a day (320 by default, which keeps a month inside a 10,000-search plan). One user's paid API use (SearchApi and Groq) is capped at `USER_DAILY_USD_CAP`, $0.50 a day by default. The whole app may spend `GROQ_DAILY_USD_LIMIT` on Groq, also $0.50 a day; past that the assistant pauses for everyone until midnight UTC.

### What the assistant can do

The assistant calls these tools, always as the signed-in user:

- `search_flights`, `search_hotels`: search live prices
- `create_trip`, `delete_trip`, `list_trips`, `get_trip_details`: manage trips
- `set_notification`: change an alert threshold
- `pause_trip`, `resume_trip`: stop or restart tracking
- `refresh_trip_prices`, `refresh_all_trip_prices`: check prices now

## Directory structure
```text
vacation-price-tracker/
├── apps/
│   ├── web/              # Next.js frontend (+ Playwright E2E in apps/web/e2e/)
│   ├── mobile/           # Expo app for iOS and Android (+ Maestro flows in apps/mobile/e2e/)
│   ├── api/              # FastAPI backend; owns the database and migrations
│   └── worker/           # Temporal workflows and activities
├── docs/                 # Design overview, API spec, security, setup and operations notes
├── infra/                # Docker Compose for production and mobile E2E
├── scripts/              # Dev, verify, deploy and production query helpers
├── docker-compose.yml    # Local development stack
└── .env.example          # Configuration template (.env.prod.example for production)
```

Each app has a `CLAUDE.md` with its conventions and details.

## Scheduled jobs (cron)

The worker bootstraps two daily Temporal schedules on startup, in `PRICE_CHECK_TIMEZONE`
(default `America/Los_Angeles`):

| Cron (env) | Default | Job |
|:-----------|:--------|:----|
| `DAILY_REFRESH_CRON` | `0 5 * * *` | Refresh all active trips, then send per-user price-drop digests. |
| `DAILY_HEALTH_CRON` | `0 6 * * *` | Run system health checks and email an ops summary to `ADMIN_EMAILS`, with a copy to `HEALTH_EMAIL_CC` and from `HEALTH_EMAIL_FROM` if set. This also runs at the end of each daily refresh; the schedule is the fallback. |

See [`apps/worker/CLAUDE.md`](apps/worker/CLAUDE.md) for details.

## Setup

### Prerequisites
- Python 3.12+
- Node.js 22.13+ (for frontend and mobile)
- pnpm 9+ (frontend package manager)
- [uv](https://github.com/astral-sh/uv) (Python package manager)
- Docker & Docker Compose (for services)

### Installation

1. **Clone the repo:**
   ```bash
   git clone https://github.com/ethanasm/vacation-price-tracker
   cd vacation-price-tracker
   ```

2. **Generate SSL certificates (for HTTPS development):**
   ```bash
   # macOS
   brew install mkcert
   mkcert -install
   mkcert -key-file certs/localhost-key.pem -cert-file certs/localhost-cert.pem localhost 127.0.0.1 ::1
   ```

3. **Install dependencies:**
   ```bash
   uv sync --extra dev
   pnpm install
   ```

4. **Configure `.env`:**
   ```bash
   cp .env.example .env
   # Edit .env with your credentials:
   # - SECRET_KEY: signs sessions (openssl rand -hex 32)
   # - GOOGLE_CLIENT_ID/SECRET: for sign-in
   # - GROQ_API_KEY: for the assistant
   # - SEARCHAPI_KEY: for flight and hotel prices (searchapi.io, paid per search)
   # Without a SearchApi key, set MOCK_PRICES=true for made-up prices.
   ```

5. **Run services with Docker:**
   ```bash
   docker compose up -d db redis temporal temporal-ui
   ```
   `.env.example` uses the Docker host names. To run the API and worker outside Docker, as below, point `DATABASE_URL`, `REDIS_URL` and `TEMPORAL_ADDRESS` in `.env` at `localhost`.

6. **Run database migrations:**
   ```bash
   pnpm db:migrate
   ```

7. **Start development servers:**
   ```bash
   pnpm api:dev      # each in its own terminal
   pnpm worker:dev
   pnpm web:dev
   ```

   **Fallback to HTTP (if needed):** first set `FRONTEND_URL=http://localhost:3000` and `BACKEND_URL=http://localhost:8000` in `.env`, and `NEXT_PUBLIC_API_URL=http://localhost:8000` in the web server's environment.
   ```bash
   pnpm api:dev:http  # API on http://localhost:8000
   pnpm web:dev:http  # Web on http://localhost:3000
   ```

8. **Access:**
   - Web App: `https://localhost:3000`
   - API: `https://localhost:8000`
   - API Docs: `https://localhost:8000/docs`
   - Temporal UI: `http://localhost:8080`

9. **Turn on the current screens and alerts:** a new database starts with both switched off. List your address in `ADMIN_EMAILS` in `.env` and restart the API. Then open Settings in the app and, under Admin, turn on (Settings shows the names without underscores):
   - `trip_detail_v2`, `journeys_v2`, `trip_receipt` and `hotel_cancellation_reminders` for the screens shown above
   - `email_notifications` or `push_notifications` for alerts. Email also needs `RESEND_API_KEY` in `.env` and a worker restart; without it, sends are only logged.

## Development

### Running Tests

#### Backend (pytest)
```bash
uv run pytest apps/api/tests/ -v
uv run pytest apps/worker/tests/ -v
uv run pytest apps/api/tests/ --cov=app --cov-report=html
```

#### Frontend (Jest)
```bash
pnpm web:test
pnpm web:test:watch
```

#### E2E (Playwright)
End-to-end tests live in `apps/web/e2e/` and run against the full Docker stack. They exercise chat flight/hotel search, trip creation + refresh, and theme validation in both light and dark mode.

```bash
# Start the full stack first
docker compose up -d

# Run all E2E tests
pnpm --filter vacation-price-tracker-web test:e2e

# Interactive UI mode
pnpm --filter vacation-price-tracker-web test:e2e:ui
```

#### Full Verification
`pnpm verify` runs dependency install, build, lint, typecheck, unit test coverage and security audits across all projects. Add `--e2e` to run the Playwright tests too (needs the Docker stack).

```bash
pnpm verify
```

### Code Quality

#### Linting & Formatting (Ruff)
```bash
uv run ruff check apps/api/app/
uv run ruff check apps/api/app/ --fix
uv run ruff format apps/api/app/
```

#### Security Scanning
```bash
uv run pip-audit
pnpm --filter vacation-price-tracker-web audit --prod
```

#### Code Quality (SonarQube)
`pnpm sonar:verify` checks that coverage reports map onto the source files. Add `--scan` (needs `SONAR_TOKEN`) to run the full quality gate.
```bash
pnpm sonar:verify
```

#### Local Code Review (mcp-review) — Optional
You can optionally use [mcp-review](https://github.com/ethanasm/mcp-review) for AI-powered, context-aware code review against your local git history — no PR required. It's pre-configured via `.mcp-review.yml`.

```bash
mcp-review --staged
mcp-review --last 3
```

## Deployment

Production runs on a Google Cloud server with Docker Compose ([`infra/docker-compose.prod.yml`](infra/docker-compose.prod.yml)): web, API, worker, PostgreSQL, Redis and Temporal. Every port binds to loopback, and a Cloudflare Tunnel brings in public traffic, including the Google and Apple sign-in callbacks, with no port forwarding.

- **Images.** A merge to `main` builds the web, API and worker images and pushes them to GHCR. `deploy.yml` then backs up the database, runs migrations, rolls the server to that commit and waits for `/ready`. The `DEPLOY_RUNNER_LABELS` repo variable picks the runner; `*_MEM_LIMIT` settings and the `VPT_IMAGES_KEEP` repo variable cap memory and disk on a small host.
- **First run.** Copy `.env.prod.example` to `.env.prod`, fill it in, then run `pnpm prod:up` and `pnpm prod:db:migrate`.
- **Mobile.** EAS ships over-the-air updates and store builds. See [`docs/mobile-cicd.md`](docs/mobile-cicd.md). What is left before the App Store: [`docs/APP_STORE.md`](docs/APP_STORE.md).

[`apps/api/CLAUDE.md`](apps/api/CLAUDE.md) covers sign-in, CORS, CSRF, and the cost and abuse limits.

## License

Copyright © 2026 Ethan Smith. The code is public to read, use, change and share under the
[PolyForm Shield License 1.0.0](LICENSE). In short, it allows any use except providing a product that
competes with Vacation Price Tracker or with another product the owner makes from this code; the
license text decides. Third-party material keeps its own terms, listed in [NOTICE.md](NOTICE.md).
