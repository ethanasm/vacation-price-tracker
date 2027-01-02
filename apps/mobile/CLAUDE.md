# Vacation Price Tracker Mobile (`apps/mobile`)

Expo SDK 58 + Expo Router app (iOS + Android). Read the
[repo-root `CLAUDE.md`](../../CLAUDE.md) first for project-wide conventions and
the **Cross-platform parity** rules; this file covers what's specific to the
mobile app.

## Layout

- `app/` — Expo Router routes. `(auth)/sign-in.tsx` is the Google and Apple sign-in gate;
  `(tabs)/` is the 2-tab shell **Trips** (`index.tsx`) · **Chat**
  (`chat.tsx`). Stack routes `trip/[id].tsx` (detail), `trip/[id]/chat.tsx`
  (the assistant about that trip)
  and `trip/new.tsx` (create) live alongside the tab group. The root
  `_layout.tsx` mounts the provider chain (theme → auth → query client → api
  client) and the auth gate that redirects signed-out users to `(auth)/sign-in`.
- `components/` — shared RN components (the Aurora screen primitives; P3 fills
  these in).
- `lib/` — non-UI code (this is the coverage-gated scope):
  - `api/client.ts` — typed REST client over VPT's `/v1/*`; bearer-JWT auth with
    refresh-on-401. `api/types.ts` is the **regenerated** OpenAPI types (kept in
    lockstep with `apps/web/src/lib/api/types.ts`). `api/provider.tsx` binds the
    client to the session.
  - `auth/` — Google sign-in (`expo-auth-session`) → `exchange.ts` (pure
    ID-token → session) → `storage.ts` (`expo-secure-store`). `contract.ts` is
    the `POST /v1/auth/mobile-token` request/response contract.
  - `theme/tokens.ts` — the **Wayfinding design tokens**: `lightTokens` and
    `darkTokens` (same shape — colours, radii, spacing, Overpass type scale).
    `theme/index.tsx` exposes `useTheme()` (`{ tokens, scheme, widthClass }`,
    scheme from the OS) / `useThemedStyles()`. `layout/width-class.ts` holds
    the shared width classes (compact < 700, medium 700–1099, expanded
    1100–1399, wide ≥ 1400; `widthClassFor`, `useWidthClass`).
  - `fonts.ts` — Overpass 500–900 loader. It loads the patched files in
    `assets/fonts/`, not `@expo-google-fonts/overpass` directly: upstream
    Overpass gives the " · " separator no width, so it sits on the space after
    it. `scripts/patch-overpass-fonts.py` (repo root) rebuilds them, and the
    web's `src/app/fonts/` copies, from that package. `env.ts` —
    `EXPO_PUBLIC_*` access.
- `eas.json` sets no iOS image, so EAS picks its `auto` image for the SDK
  (Xcode 27.x for SDK 58). The SDK 58 template adopts the UIScene life cycle
  itself, which iOS 27 builds need to launch; don't add a config plugin for it.
- `e2e/flows/` — Maestro flow YAML. `redesign-shots.yaml` is a no-op unless
  run with `-e SHOTS=true`; drive it with `e2e/scripts/redesign-shots.sh`
  (iOS simulators, both schemes and orientations, large-text pass; output in
  the gitignored `shots/`).

## Auth bridge

Native Google OAuth via `expo-auth-session`. The Google ID token is POSTed to
the API's **`POST /v1/auth/mobile-token`** endpoint, which returns a JWT pair
(`access_token` + `refresh_token`) + the user, stored in `expo-secure-store`.
Every API request attaches the access token as `Authorization: Bearer`; a 401
triggers a refresh against `POST /v1/auth/refresh` and a single retry.

The API side reads the bearer header (mobile) in addition to the
`access_token_cookie` (web); the API env must set `GOOGLE_OAUTH_MOBILE_AUDIENCES`
to the comma-separated iOS + Android + web Google OAuth client IDs allowed to
mint a mobile token.

Google sign-in **cannot** be validated in Expo Go (it produces an `exp://…`
redirect URI Google rejects for the native flow). Use a development build
(`pnpm mobile:ios`, then `pnpm mobile:start` for JS-only reloads).

Sign in with Apple (`expo-apple-authentication`, iPhone only) sends Apple's one-time
code to `POST /v1/auth/apple/mobile-token`. The button shows only when the phone
supports it and `GET /v1/auth/options` says the server has it on, so an
over-the-air update is safe on builds without the permission. A first sign-in
makes the account at once, so the terms and privacy links stay on the sign-in screen.

App Review signs in with a username and password (`components/review-sign-in.tsx`). The
button shows only while `GET /v1/auth/options` says `review`. The website has none on
purpose: only the app is reviewed.

## Subscriptions

`GET /v1/auth/me` says `locked` when the account needs a subscription, and any 403
`subscription-required` sets it too (`onLocked` in `api/client.ts`). The gate in
`app/_layout.tsx` then allows only `/subscribe` and `/settings`.

- `lib/store.ios.ts` is Apple's store through `react-native-purchases`; `lib/store.ts`
  (Android, web, tests) is null, and Android builds leave the SDK out
  (`expo.autolinking` in `package.json`). The store is also null without
  `EXPO_PUBLIC_REVENUECAT_IOS_KEY`, and on an installed app from before the SDK was
  added, which an over-the-air update still reaches. Keep that check.
- `react-native-purchases` stays on exactly 11.1.1, the last release whose iPhone part
  is on CocoaPods, which Expo SDK 58 builds with. No check here builds for iPhone, so CI
  would not notice a newer one failing.
- The phone never decides who gets in. After a purchase or restore, `lib/subscribe.ts`
  asks the server to read RevenueCat (`POST /v1/billing/refresh`).
- `components/thank-you.tsx` thanks when a locked account opens while the app runs, wherever it
  was paid, but not when only a failed payment was fixed (`lib/thanks.ts`).
- RevenueCat learns who someone is only on the subscribe screen and on **Restore purchase** in
  the new settings, which free accounts don't have, so they never reach it. The privacy page says so.
- Apple's rules: a web subscription is named without a link, and no screen links to the
  website's payment page.

## Push notifications

`lib/push-registration.ts` (pure, tested) keeps the server's device-token row in
step with the session; `components/push-registration.tsx` binds it to the app
(sign-in, launch, foreground, token rotation, sign-out) and opens the tapped
trip; `components/push-toggle-row.tsx` is the Settings toggle, shown on iOS only
until Android has Firebase credentials. Rules:

- Only the **Push notifications** toggle in Settings asks for permission.
  Registration itself never prompts.
- Signing out erases the saved session, or blanks it, and ends it on the server. If the
  phone's storage refuses both, the sign-in screen offers to try again, and a note in the
  iPhone's settings (`lib/auth/signed-out-note.ts`) keeps the next start signed out.
  Android has no such note.
- Sign out through `usePushRegistration().signOut`, not `useAuth().signOut`,
  which only ends the local session and leaves the phone registered. (An expired
  session and a deleted account have no session left to unregister with, so
  those two do use `useAuth().signOut`.)
- The payload is a contract with `apps/worker/worker/activities/notifications.py`:
  `data.trip_id`, and on Android the `price-drops` channel and `price-drop`
  category. Android shows nothing for a channel the app didn't create.
- Remote push needs a physical device or a simulator with push support, an
  APNs key in EAS (iOS), and Firebase credentials plus `googleServicesFile`
  (Android; **not set up yet**, so Android never gets a token).

## Environment variables

`EXPO_PUBLIC_`-prefixed so Expo inlines them at build time.

| Var | Required for |
|---|---|
| `EXPO_PUBLIC_API_URL` | API target. Use `https://localhost:8000` for an iOS simulator against the local API; a LAN/tunnel URL for a physical device. |
| `EXPO_PUBLIC_GOOGLE_OAUTH_CLIENT_ID_IOS` | iOS sign-in |
| `EXPO_PUBLIC_GOOGLE_OAUTH_CLIENT_ID_ANDROID` | Android sign-in |
| `EXPO_PUBLIC_GOOGLE_OAUTH_CLIENT_ID_WEB` | Required on every platform, but the ID-token audience only in the browser build. iOS and Android tokens carry their own client ID. |
| `EXPO_PUBLIC_REVENUECAT_IOS_KEY` | Buying in the iPhone app (RevenueCat's public key, `appl_…`). Unset: the subscribe screen sells nothing. |

A variable goes in **both** `eas.json` (builds) and the `Push OTA update` step of
`.github/workflows/mobile-deploy.yml`: `eas update` doesn't read `eas.json`, so one missing
there is empty after the next over-the-air update. `lib/__tests__/ota-env.test.ts` compares them.

## Commands

From the repo root:

```bash
pnpm mobile:start      # Metro bundler for the development client
pnpm mobile:ios        # build + install iOS development client
pnpm mobile:android    # build + install Android development client
pnpm mobile:ios:go     # Expo Go only; Google sign-in will NOT work
pnpm mobile:typecheck
pnpm mobile:lint
pnpm mobile:test
pnpm mobile:test:coverage
```

Or from `apps/mobile/`: `pnpm start` / `pnpm ios` / `pnpm typecheck` /
`pnpm lint` / `pnpm test`.

**Icons:** import them from `@/lib/icons`, and add new ones there (one deep
import per icon). Metro doesn't tree-shake, so the `lucide-react-native` barrel
ships every icon (~1.4 MB, about 27% of the JS bundle before this rule); ESLint
rejects barrel imports.

**Store builds** (`preview-store`, `production`) set
`VPT_ANDROID_STORE_BUILD=1`, which makes `app.config.ts` build ARM ABIs only
and skip Android `lintVital*` tasks. Emulator-facing builds keep x86_64. No
automated build runs Android lint any more (the mobile.yml e2e build already
skipped it), so after bumping a native dependency run
`./gradlew :app:lintRelease` locally from a prebuilt `android/`.

**R8** shrinks and obfuscates Android release builds by default since SDK 58.
A library that uses reflection can then crash in release builds only; add its
keep rules with `expo-build-properties` (`android.extraProguardRules`). The
e2e APK is a release build, so the Maestro job catches crashes on the screens
it opens. It does not cover real Google sign-in, notifications or OTA updates;
check those by hand on a store build.

## Privacy page

The website's privacy page says this app has no advertising, social network or
cross-site tracking code, and what each outside service receives. Before adding
an SDK, or turning on RevenueCat's ad attribution, check that page
(`apps/web/src/app/(legal)/privacy/page.tsx`) and change it in the same PR.

## Test coverage

An **80%** line / branch / function gate **scoped to `apps/mobile/lib/**` only** —
layout-heavy code under `app/` and `components/` is intentionally excluded. The
pure helpers (`api/client.ts`, `api/errors.ts`, `auth/exchange.ts`,
`auth/storage.ts`, `auth/contract.ts`, `theme/tokens.ts`) carry the coverage;
unit tests use `node --test` + `@testing-library/react-native` under
`lib/**/__tests__/`. This gate is independent from web's gate.

```bash
pnpm --filter mobile test:coverage   # writes coverage/mobile-unit.info
```

## Navigation map

2-tab bar **Trips · Chat** (`app/(tabs)/_layout.tsx`, labelled tabs with a
lucide `Plane`/`MessageCircle` pictogram tile, 52pt bar, Wayfinding tokens). Stack:
`trip/[id]` (detail, card), `trip/new` (create, modal), `settings` (card),
`(auth)/sign-in`. Every signed-in screen except the form modals (`trip/new`,
`trip/[id]/edit` — their headers carry only the ✕ close control) renders a
`SettingsCog` (`components/aurora/settings-cog.tsx`, imported directly — not
via the barrel): a labelled "Settings" button (testID `settings-cog`) in its
top-right header that pushes `/settings`. `SignBand`
(`components/aurora/sign-band.tsx`) is the Wayfinding page header every
screen opens with (its `back` slot takes a contract testID such as
`settings-back` / `create-trip-close`); page gutters come from
`lib/layout/page-gutter.ts`. `GlassSurface` (imported directly) draws iOS 26
Liquid Glass on system chrome only: tab bar, New-trip button, the two sheets,
the chat composer. Every card that comes up from the bottom uses `BottomSheet`
(`components/aurora/bottom-sheet.tsx`): a Modal that slides drags its scrim along as a
dark block, and a test rejects one. A screen
with a typing box scrolls with `KeyboardScrollView` (`components/keyboard-scroll.tsx`), or the
keyboard covers the box; wrap a box and its button in `KeepAboveKeyboard`. New screens consume the tokens via `useTheme()` — never
hard-code colors; `lib/__tests__/style-audit.test.ts` enforces this and fails
on any finding (each occurrence reported with its line). `redesign-fixmes.json`
must stay `[]`: the audit fails on any row.

Each trip is **one card** on the Trips tab at every width: `TripCard` shows the
trip's verdict under the row (`TripVerdict`), and `InsightsSection` is only the
summary above the list. The verdict's words come from the API
(`TripInsight.verdict`, `TripDetail.verdict`), so the list and trip detail
always agree; don't word or judge a price here. The questions under trip
detail's verdict open `trip/[id]/chat.tsx`, the same `Assistant`
(`components/chat/assistant.tsx`) as the Chat tab, with the trip's id. Trip detail scrolls as one
page at every width on both platforms; `CollapsedBar` keeps the total in view.

**The redesigned trip page** is behind `trip_detail_v2` (off). `trip/[id].tsx` keeps the
data and the saving for both versions and returns `components/trip-detail/trip-board.tsx`
when the flag is on. Its layout (phone, or the board above or beside the itinerary) is
`lib/layout/trip-board-layout.ts`, its words and numbers `lib/trip-board.ts`, a copy of
the web's: change both. Its three gradients are in `gradients.tsx`, the one file the
style audit lets draw any. iOS drops a modal shown while another fades out, so wait
`MODAL_CLOSE_MS` between two.

The chart with compared flights is `price-lines.tsx`, with its numbers and words in `lib/compare-flights.ts`, the same as
the web's below its first lines: change both.

Buying a side and a booked hotel's cancellation deadline are `purchase-sheet.tsx`,
`purchase-fields.tsx` and `bought-group.tsx` there, with words in `lib/bought.ts`,
`lib/purchases.ts` and `lib/cancellation.ts`, copies of the web's. Only the app has
`lib/cutoff-time.ts`: it reads a time typed on a number pad and finds a time zone by city.

**Best Week Finder and Nearby Dates** (`trip/compare.tsx`, `trip/[id]/nearby.tsx`) are one screen,
`components/compare/compare-screen.tsx`, behind `compare_weeks` (off). Columns are
`lib/layout/compare-layout.ts`; words, dates and sums are `lib/compare.ts`, a copy of the web's: change both.

**New trip, Review prices and the trips list** are behind `journeys_v2` (off), in `components/journeys/`:
`trip/new.tsx` and `(tabs)/index.tsx` choose between them and the old screens, `trip/review.tsx` is new. The chat
still opens the old form. Rules are the web's (`apps/web/CLAUDE.md`): track and pause in one save, and never swap a
pick quietly. Words and sums are `lib/{new-trip,review,trips-list}.ts`, copies of the web's: change both. The form is
kept in the phone's secure storage (`form-store.ts`) until its draft is saved, and dropped on sign-out. `say()` shows
a short message over whichever screen is open.

**Sign-in, plan, settings and AI consent** are behind the same switch: `components/journeys/{welcome,plan-screen,
settings-screen,account-sheets}.tsx` and `components/chat/ai-consent.tsx`. The sign-in screen reads it from `GET
/v1/auth/options` (`useAuth().journeysV2`, null until known), the rest from `useFeatures()`. Until `ready`, also after a
failed read, every screen with two designs shows `PageWait`, never the old one: it would flash by first. Buying, restoring, unlocking and deleting are
`components/use-purchase.ts` and `use-delete-account.ts`, shared with the old screens. The plan screen never links to the
website's checkout. A chosen light or dark look (`appearance.ts`) is kept on the phone and put back before the splash
screen leaves. One sheet at a time: wait `MODAL_CLOSE_MS` before opening another.

**A route from Pinpoints** (same switch): `components/journeys/{pinpoints-trip,pinpoints-start,route-store}`,
`lib/pinpoints.ts` (a copy of web's) and `lib/pinpoints-store.ts`. `app/+native-intent.tsx` takes the route out of
`vpt://trip/new?from=pinpoints…` (and the website's address, once universal links are on) and keeps it in secure storage for
30 minutes, through sign-in and paying, so the router only ever sees `/trip/new?pinpoints=1`. Signing out drops it only when
an account owns it: the signed-out effect also runs when the app starts. `lib/way-back.ts` keeps the map's address by trip
id until sign-out, for the trip page's "Return to Pinpoints", as on the web.

## Maestro E2E flows

E2E flows live under `e2e/flows/` (added by P4). Maestro selects elements by
`testID`; keep the **E2E testID contract** stable when restyling a screen (e.g.
`sign-in-google`, the tab labels). The native runner is **label-gated** — it runs
on the self-hosted runner against the isolated `vpt-e2e` stack. See
`docs/mobile-cicd.md` (P4) for the full runbook.

## Sandbox verification (Claude on the web)

The sandbox has **no iOS Simulator and no KVM Android emulator**, so the
inner-loop verification target is the Expo **web** compile-check (forces Metro to
resolve every import + compile the route tree without a device):

```bash
pnpm --filter mobile exec expo export --platform web --output-dir /tmp/vpt-mobile-web
```

Use this to confirm the provider chain, routes, and `@/*` aliases resolve. Real
device e2e is the **label-gated native Maestro runner** (P4) — use the web
compile-check to iterate fast; let Maestro be the gate.
