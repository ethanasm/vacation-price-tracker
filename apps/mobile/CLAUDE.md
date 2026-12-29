# Vacation Price Tracker Mobile (`apps/mobile`)

Expo SDK 57 + Expo Router app (iOS + Android). Read the
[repo-root `CLAUDE.md`](../../CLAUDE.md) first for project-wide conventions and
the **Cross-platform parity** rules; this file covers what's specific to the
mobile app.

## Layout

- `app/` — Expo Router routes. `(auth)/sign-in.tsx` is the Google sign-in gate;
  `(tabs)/` is the 2-tab shell **Trips** (`index.tsx`) · **Chat**
  (`chat.tsx`). Stack routes `trip/[id].tsx` (detail)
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
- `plugins/` — local config plugins. `with-ios-scene-lifecycle.js` adopts the
  UIScene life cycle at prebuild (wires expo's `ExpoAppSceneDelegate` into the
  SDK 57 template); without it, iOS 27 SDK builds crash at launch on iOS 27.
  **Delete it when upgrading to Expo SDK 58+**, whose template does this
  itself: prebuild fails with a "delete this plugin" error once the template
  adopts UIScene, and with a mismatch error if the AppDelegate changes shape.
- `eas.json` pins `build.base.ios.image` to `macos-tahoe-26.6-xcode-27.2`
  (every profile inherits it). EAS's default `auto` image for SDK 57 is
  Xcode 26.6 with the iOS 26 SDK, and an iOS 26 SDK build runs on iPhone Duo
  in compatibility mode instead of using the full display. The pin depends on
  the scene plugin above: without it, Xcode 27 builds crash at launch on
  iOS 27. `ios.cocoapods` is pinned to 1.16.2, the version the local Xcode
  27.2 builds were tested with. On Expo SDK 58, delete the image and
  CocoaPods pins and the scene plugin, and go back to the `auto` image.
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

## Push notifications

`lib/push-registration.ts` (pure, tested) keeps the server's device-token row in
step with the session; `components/push-registration.tsx` binds it to the app
(sign-in, launch, foreground, token rotation, sign-out) and opens the tapped
trip; `components/push-toggle-row.tsx` is the Settings toggle, shown on iOS only
until Android has Firebase credentials. Rules:

- Only the **Push notifications** toggle in Settings asks for permission.
  Registration itself never prompts.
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
| `EXPO_PUBLIC_GOOGLE_OAUTH_CLIENT_ID_WEB` | Sign-in on every platform (used as the ID-token audience even on native). |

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
the chat composer. New screens consume the tokens via `useTheme()` — never
hard-code colors; `lib/__tests__/style-audit.test.ts` enforces this and fails
on any finding (each occurrence reported with its line). `redesign-fixmes.json`
must stay `[]`: the audit fails on any row.

On a phone (compact) each trip is **one card** on the Trips tab: `TripCard`
shows the trip's insight reads under the row (`insight` prop, rows from
`TripInsightRows`), and `InsightsSection` renders only the summary
(`cards={false}`). Separate insight cards exist from medium up
(`lib/layout/trips-layout.ts`, `insightsInRows`). Trip detail scrolls as one
page at every width on both platforms; `CollapsedBar` keeps the total in view.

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
