# apps/web — Next.js Frontend

Next.js 16 (App Router) + Tailwind + shadcn/ui. Talks to the
FastAPI backend over HTTP (`NEXT_PUBLIC_API_URL`); it never touches Postgres
directly. Nx project name: `vacation-price-tracker-web`.

See the root `CLAUDE.md` for repo-wide conventions (commit style, `pnpm verify`,
Docker dev stack).

## File naming

**Use kebab-case for all new files** in `apps/web/` (`trip-form.tsx`, not
`TripForm.tsx`).

## Layout

```
apps/web/src/
├── app/                 # App Router routes (/, /chat, /trips/[tripId])
├── components/          # ui/ (shadcn), chat/, dashboard/, trip-form/
├── hooks/  lib/         # hooks, api client (lib/api), fixtures
├── context/  data/
└── __tests__/           # Jest tests (components, hooks, lib, integration)
```

## Trip page, two versions

`trip_detail_v2` (off) swaps the trip page for the approved redesign.
`app/trips/[tripId]/page.tsx` keeps the data and the saving for both and returns
`components/trip-detail/trip-board.tsx` when the flag is on. What it shows is worked
out in `lib/trip-board.ts`, which the app copies (`apps/mobile/lib/trip-board.ts`):
change both. `BoardBand`, `BoardTabs`, `Flaps` and `Sheet` are for other pages in the
same design. Delete the old page's components once the flag is on for good.

The chart is `price-board.tsx`, and with compared flights `price-lines.tsx`. Their days, gaps, letters and words are in
`lib/compare-flights.ts`, which is the same in the app below its first lines: change both.

Buying a side is `purchase-sheet.tsx` and `bought-group.tsx` there. What they say is in
`lib/bought.ts`, `lib/purchases.ts` and `lib/cancellation.ts`; the app keeps copies, and
`lib/time-zones.ts` is the same file in both. A cutoff time is only ever the traveler's
own answer: a listing's date is a hint. New deadlines need `hotel_cancellation_reminders`
(off); one already saved can always be changed.

## Best Week Finder and Nearby Dates

`/trips/compare` and `/trips/[tripId]/nearby` are one page (`components/compare/compare-page.tsx`),
behind `compare_weeks` (off). Its words, dates and sums are in `lib/compare.ts`, which the app copies
(`apps/mobile/lib/compare.ts`): change both. Show the plan's remaining comparisons only as the server
gives them (`comparisons.left`), never as a promised number. Only a verified week can be tracked. A
saving isn't shown when the hotel nights differ.

## New trip, Review prices and the trips list

`journeys_v2` (off) swaps `/trips` and `/trips/new` for the approved redesign and adds `/trips/review`, all in
`components/journeys/`. Until `useFeatures().ready`, also
after a failed read, a page under `/trips` draws `PageWait`, never the old design: it would flash by first.

- A new trip becomes a server draft (`api.drafts`) on **See prices** and is tracked only from Review prices. The form
  itself is kept in this browser until then (`lib/trip-form-store.ts`), per account, and dropped on sign-out.
- **Never pause a trip to make room in a call of its own.** `drafts.track(id, pauseId)` and
  `trips.updateStatus(id, "active", pauseId)` do both in one save, so a refusal leaves the other trip tracked. Say "is
  still tracked" only after the server's refusal (`pauseProblem`): without an answer it may have been saved.
- **A pick is never swapped quietly.** The server lists what an edit let go (`draft.dropped_picks`); Review prices
  names it and waits for an answer before the trip can be tracked.
- Words and sums are `lib/{new-trip,review,trips-list}.ts`, which the app copies: change both.
- **Sign-in, plan, settings, AI consent and account deletion** are behind the same switch: `components/landing/welcome.tsx`,
  `components/journeys/{plan-page,settings-page,leave-sheet}.tsx`, `components/chat/ai-consent.tsx`. Nobody is signed in on
  the first screen, so it reads `journeys_v2` from `GET /v1/auth/options`: `app/page.tsx` asks on the server on every
  visit, and the browser asks when that had no answer. Until then it shows `WelcomeWait`, and without any answer the new one.
  Hooks both designs use: `use-checkout.ts`, `use-delete-account.ts`, `use-leave.ts`. Words about a plan are
  `lib/plan.ts` (`planStatus`, `planOffer`) on both clients.
- **A route from Pinpoints** (same switch): `components/journeys/{pinpoints-trip,pinpoints-start}.tsx`, its words and the form
  it fills in `lib/pinpoints.ts` (copied in mobile, tested against the API's `contract.json`), where it waits in
  `lib/pinpoints-store.ts`. It waits in `sessionStorage`, never a cookie, for 30 minutes from its arrival, and `noteRoute`
  takes it out of the address, so a reload doesn't start the time again. The first account that sees it owns it. Opening
  the form uses it up; from then on the saved form's `arrival` carries the source and the end. Middleware passes only
  `ROUTE_FIELDS` on to the landing page. `lib/way-back.ts` keeps the map's address by trip id until sign-out, for the trip
  page's "Return to Pinpoints"; whatever turns a route into something else (a draft, a comparison) must hand it on. There is no "Get the app" button until the app is in the App Store.

## Nx targets

| Command | What it does |
|---------|--------------|
| `pnpm nx run web:build` | Production build |
| `pnpm nx run web:lint` | Biome lint |
| `pnpm nx run web:typecheck` | `tsc --noEmit` and web image input check |
| `pnpm nx run web:test` | Jest |
| `pnpm nx run web:test:coverage` | Jest with coverage (feeds SonarQube) |
| `pnpm nx run web:dev` | HTTPS dev server (uses `./certs` if present) |
| `pnpm nx run web:dev:http` | Plain HTTP dev server |

## Lockfile rule

**Single root `pnpm-lock.yaml`.** Run pnpm from the repo root, or use
`pnpm --filter vacation-price-tracker-web …`. Never run bare `pnpm install` inside
`apps/web/` — it generates a stray `apps/web/pnpm-lock.yaml` that breaks the
frozen-lockfile CI step.

## shadcn CLI — run it, don't install it

Add or update shadcn/ui primitives with `npx shadcn@latest add <component>` (the
same invocation `.mcp.json` uses for the shadcn MCP server). **Do not add
`shadcn` to `devDependencies`** in either manifest: the CLI drags in
`@modelcontextprotocol/sdk` → `express` / `hono` / `undici` / `ip-address`, a
subtree that contributed 11 Dependabot alerts while nothing in the repo imported
or scripted it. Generated components are checked into `src/components/ui/`, so
the CLI is only ever needed ad hoc.

Run it **from the repo root**, not from `apps/web/`: `shadcn add` installs any
missing Radix peer itself, and a bare install inside `apps/web/` trips the
lockfile rule above (stray `apps/web/pnpm-lock.yaml` → frozen-lockfile CI
failure). Check `git status` for one after adding a component.

## Flight offer rendering

Each flight offer card must show **all segments** of the complete itinerary,
rendered by `ItinerarySection` and `SegmentRow` in
`src/app/trips/[tripId]/page.tsx`:

- **Outbound:** every segment origin → destination (including connections).
- **Return:** every segment back to origin (round trips).
- **Per segment:** flight number (e.g. `AC744`), route (`SFO → DEN`), departure/arrival times, duration.
- **Layovers:** time + airport between connecting segments
  (`1h 30m layover in DEN`).
- **Price:** total for the entire itinerary (all segments combined).

Flight numbers arrive complete from the API (`FlightSegment` /
`FlightItinerary` schemas) — the web app does not build them.

## Signing out

`AuthContext`'s `signedOut` says a session is known to be over, and only then does
`app/trips/layout.tsx` blank the page and leave. A server that can't be reached is not a
sign-out. Ending a session calls `markSignOut()` (`lib/sign-out-mark.ts`), which clears the
other open tabs at once; a tab that slept through it looks when it comes back into view.

## Error UX

Transient errors → toasts (error boundaries). Load failures → empty states. Live
price updates stream in over SSE from the API.

Site-wide pages: `src/app/not-found.tsx` (unknown addresses), `error.tsx` (any page
outside `/trips`, which has its own) and `global-error.tsx` (the root layout itself;
it replaces the document, so it loads its own styles and theme).

## Security headers and link previews

`security-headers.mjs` sets the headers for every page, through `next.config.mjs`.
They are written at build time. **A new outside script, frame, picture or request
target needs its origin added to the Content-Security-Policy there**, or the
browser blocks it. Pictures come only from this site and the airline logo host, so
a chat reply can't load one from elsewhere. Inline scripts are allowed because
Next needs them on static pages.

Link previews use `src/app/opengraph-image.png` (1200x630) and each page's own title
and description. `NEXT_PUBLIC_SITE_URL`, a build argument in
`build-prod-images.yml`, makes the image address absolute.

## Subscriptions

`trips/layout.tsx` shows `components/billing/subscribe-screen.tsx` instead of the page
when `user.locked`, except on `/trips/settings` and `/trips/subscribed` (where Stripe
sends people back). Any 403 `subscription-required` locks the open page at once
(`LOCKED_EVENT` in `lib/api.ts`). The wording is in `lib/plan.ts`, kept in step with
`apps/mobile/lib/plan.ts`.

A link from the Pinpoints iPhone app (`?from=pinpoints_ios`) turns the website's offer into "Subscribe in the Vacation
Price Tracker iPhone app" for as long as that tab is open. `lib/arrival.ts` keeps it in the tab's `sessionStorage`,
which survives the Google and Apple pages; the middleware only carries `from` through its redirects. Never a cookie:
tabs share those, so one link would change another's offer. `from=pinpoints` ends it; our own `from=billing`
doesn't. `notSold` in `lib/plan.ts` decides. Subscribers and failed payments see no change.

`components/billing/thank-you.tsx` thanks once after a website purchase. Going to Stripe's page
notes the account in this browser (`lib/thanks.ts`); fixing a failed payment never does.

## Client telemetry (Axiom)

The browser never ships to Axiom directly. Report genuine client errors with
`logClientEvent(event, { message, level, context })` from `src/lib/telemetry.ts`
(best-effort `fetch(keepalive)` to `POST /v1/telemetry/client`, swallows network
errors). The API prefixes the event with `web.` and ships it to the shared dataset
under `component=web.telemetry`. `context` keys are server-allowlisted (status,
http_status, code, path, route, trip_id, conversation_id, stage, type, elapsed_ms,
reason). Keep existing `console.error` for local dev visibility; add the
`logClientEvent` call alongside it.

## Deployment

The web app is self-hosted: the `web` container in `infra/docker-compose.prod.yml`,
behind the Cloudflare Tunnel. `NEXT_PUBLIC_API_URL` is inlined into the client
bundle, so `build-prod-images.yml` sets it as a build argument.

The prod image (`build-prod-images.yml`) builds from the **repo root** so its
install is `pnpm install --frozen-lockfile` against the root lockfile and
overrides; dev compose still builds the `development` target from `apps/web`.
It ships Next's standalone output, traced from the workspace root (inside the
image the generated server is `/app/apps/web/server.js`, not the repo's HTTPS
dev `server.js`). `images.unoptimized` is on and sharp is excluded from the
trace: the only `next/image` is an unoptimized SVG. If you ever need the image
optimizer, remove both settings in `next.config.mjs`.

The production builder copies only the web app and workspace manifests. The Web job
uses the same `tsc --noEmit` pass to check the list of resolved files, including tests.
Keep imports inside `apps/web` or use installed dependencies. Tests can read a shared
fixture at runtime with `readFileSync` if they also declare it as an Nx test input.
This check cannot detect files read at runtime or missing production dependencies.

## Debugging the running UI

Use the **debug-web** skill (`.claude/skills/debug-web/`) to screenshot a route and
read console/pageerror output via Playwright against `https://localhost:3000`.

## Commit scope

Use `feat(web): …`, `fix(web): …`, etc.
