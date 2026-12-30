# Mobile CI/CD — one-time setup

This is the operator runbook for the mobile pipeline added in plan P4
(now in the knowledge vault:
`brain/projects/vacation-price-tracker/plans/2026-06-23-mobile-cicd.md`). The two workflows are
`mobile-deploy.yml` (EAS OTA + gated store release) and `mobile.yml`
(lint / typecheck / test + audit, plus the self-hosted Android Maestro **E2E
Test** job). None of this runs until the prerequisites below are provisioned.

## 1. One-time EAS project setup

The EAS project is already linked — `extra.eas.projectId` and `updates.url` are
set to the real project UUID (`6ab19d8f-51fd-4bce-b47f-4b2828209c04`) in
`apps/mobile/app.config.ts`. **Do not run `eas init`** — doing so would
overwrite the existing project link.

The only one-time steps remaining are:

**a) Generate an EAS access token for CI:**

```bash
eas-cli token:create   # or expo.dev → Account Settings → Access Tokens
```

Save it as the `EXPO_TOKEN` GitHub repo secret.

**b) Validate the build profiles resolve (no build is queued):**

```bash
EXPO_TOKEN=… pnpm dlx eas-cli config --profile preview-store --platform android
EXPO_TOKEN=… pnpm dlx eas-cli config --profile preview-store --platform ios
```

`preview-store` and `production` set `VPT_ANDROID_STORE_BUILD=1`, so their
Android binaries build for ARM ABIs only and skip the release lint pass (see
"Store-build trims" in `apps/mobile/app.config.ts`). The CI release job builds
in one `eas build` call (`--platform all` for automatic releases, the chosen
platform for a manual dispatch), so a two-platform release waits for the
slower build (Android) rather than Android plus iOS back to back. Because it's
one call, a failed iOS build also holds back the Android submit.

**c) iOS credentials (one-time, interactive — CI can't answer the prompts):**

```bash
pnpm dlx eas-cli build --profile preview-store --platform ios
```

Let EAS generate the App Store distribution cert + provisioning profile. With
`appVersionSource: "remote"`, this first interactive build also prompts once to
initialize the remote iOS build number — accept the default. The prompt is a
property of interactive runs, not of iOS: non-interactive CI builds
auto-initialize the remote build number / `versionCode` on either platform, so
Android (built only in CI) needs no equivalent step. To seed either explicitly,
use `pnpm dlx eas-cli build:version:set`.

Run the same command once after a permission (an Apple "capability") is added to
the app, such as Sign in with Apple: the saved provisioning profile doesn't have
it, and a CI build can't make a new one.

## 2. Confirm bundle ids match store records

The prod domain, all three Google OAuth client IDs and RevenueCat's public iPhone
key are already configured in `apps/mobile/eas.json` (real values, not placeholders).
These same values appear in the OTA step of `.github/workflows/mobile-deploy.yml`; if
any of them changes, update both files in sync. A new Google ID also needs a new app
version (section 5).

The only remaining confirmation before the first store submit is that the bundle
ids in `apps/mobile/eas.json` and `apps/mobile/app.config.ts` match the app
records in App Store Connect and Play Console:

- **iOS:** `me.ethanasm.vacation-price-tracker`
- **Android:** `me.ethanasm.vacation_price_tracker`

## 3. GitHub repo secrets

Settings → Secrets and variables → Actions → Secrets:

| Secret | Used by | Notes |
|---|---|---|
| `EXPO_TOKEN` | both workflows | EAS access token. |
| `PLAY_SERVICE_ACCOUNT_JSON` | mobile-deploy (Android submit) | Service-account key JSON, Play "Manage testing track releases". |
| `ASC_API_KEY_P8` | mobile-deploy (iOS submit) | App Store Connect API .p8 contents. |
| `ASC_API_KEY_ID` | mobile-deploy (iOS submit) | Key id of the .p8. |
| `ASC_API_KEY_ISSUER_ID` | mobile-deploy (iOS submit) | Issuer id from ASC Integrations. |
| `ASC_APP_ID` | mobile-deploy (iOS submit) | Numeric Apple ID of the VPT app record. |
| `RELEASE_DEPLOY_KEY` | mobile-deploy (version bump push) | Recommended. Write-access deploy key; check "Deploy keys" in the branch ruleset bypass list. |
| `RELEASE_PUSH_TOKEN` | mobile-deploy (version bump push) | Alternative to the deploy key: a fine-grained PAT (Contents: read/write) from a bypass-listed actor. |
| `VPT_E2E_BACKEND_TOKEN` | mobile-e2e (session mint) | Shared secret the e2e backend's `/v1/e2e/mint-token` endpoint checks against the `X-E2E-Token` request header. Same value set on the `vpt-e2e` api service. |
| `RESEND_API_KEY` | mobile-deploy (failure email, optional) | Same value as `.env.prod`. |
| `EMAIL_FROM` | mobile-deploy (failure email, optional) | Verified Resend sender. |
| `ADMIN_EMAILS` | mobile-deploy (failure email, optional) | Comma-separated recipients. |

## 4. Release approval gate (`mobile-release` environment)

`mobile-deploy.yml`'s `release` job targets the `mobile-release` environment.
So does its `ota` job when the target is `production` (section 6). GitHub auto-creates it (no protection) on first run, so releases ship
immediately until you arm the gate:

Settings → Environments → `mobile-release` → check **Required reviewers** → add
yourself → Save protection rules.

With a reviewer set, every store release pauses before the version bump / EAS
build / store submit until approved. Reject (or let the 30-day window lapse) and
the run dies clean — no bump, no tag, no build, no upload.

## 5. Versioning — branch-ruleset bypass for the version-bump push

The bump commit (`chore(release): mobile vX.Y.Z [skip ci]`) is pushed back to
`main`, which has a required-PR ruleset. The built-in `github-actions` app
cannot be bypass-listed, so either:

- (recommended) add a write-access **deploy key** to the repo, check **Deploy
  keys** in the ruleset's bypass list, and save the private half as
  `RELEASE_DEPLOY_KEY`; or
- save a bypass-listed actor's fine-grained PAT as `RELEASE_PUSH_TOKEN`.

`[skip ci]` in the bump message prevents the push from re-triggering CI.

**Expo SDK upgrades bump `version` by hand, in the same PR.** OTA updates go to
every install with the same `version`, so new-SDK JavaScript must never ship
under a version an old-SDK binary uses. Pick one that no waiting release run
could still compute. The release job keeps a manual bump and tags it
`mobile-vX.Y.Z` when it builds.

**New Google client IDs need the same hand-set `version`.** Android's sign-in return
address is built into the app from its client ID, so the new IDs must never reach an
older install over the air.

- Hours before the build ships, turn on "Enable custom URI scheme" in the new Android
  client's advanced settings, or Google refuses Android sign-in.
- Before the build ships, add the new IDs to `GOOGLE_OAUTH_MOBILE_AUDIENCES` on the
  API. Keep the old ones until nobody runs an older version.

**Right before merging a hand-set version,** check that its `mobile-v` tag doesn't exist
and that no Mobile Deploy run is waiting or running. If either is true, move to the next
unused minor version. After merging, check that a release run is waiting for approval.

## 6. Production releases and updates

There are two update channels, and an installed app listens only to the one it was
built with (`apps/mobile/eas.json`):

| Channel | Who has it | What reaches it |
|---|---|---|
| `preview` | TestFlight and Play internal testing (`preview-store` profile) | Every JavaScript-only merge to `main`, automatically |
| `production` | The App Store app (`production` profile) | Only what someone sends by hand and approves |

Production updates and builds both start from **Actions → Mobile Deploy → Run
workflow** with target `production`, and both wait at the `mobile-release` gate (section 4). With no required reviewer on
that environment they would run at once.

**Send a production update** (JavaScript only, no store review):

1. Try the change on TestFlight first. A JavaScript-only merge is
   sent there once its Mobile Deploy run succeeds.
2. Run the workflow from `main`: target `production`, mode `update`. It sends
   everything on that commit, not only the latest merge.
3. Approve it. Phones download it on the next cold start and run it on the one after.

An update reaches only installs with the same `version`. The run's summary names it.
Once `main` has moved to a newer version, an update from `main` no longer reaches the
version in the App Store: release the newer version instead.

**Make an App Store build:**

Before the first one, open TestFlight's internal group in App Store Connect and check
whether it gets every new build automatically. If it does, testers get this build too.

1. The version must have been through TestFlight, and its `mobile-vX.Y.Z` tag must
   exist. The workflow never bumps a production build.
2. Run the workflow: target `production`, mode `build`, platform `ios`.
3. Approve it. It uploads to App Store Connect and stops there.
4. Attach that build to the version and send it for review by hand. The TestFlight build
   has the same version, so go by the build number: the build's page on expo.dev, linked
   in the run's log, shows the `production` profile and its number.

Android production isn't set up. The workflow would leave a draft on Play's production
track, but the upload account is only known to have access to the testing tracks. Give it
permission to release to production first, or the upload fails after the build.

Apple also lists that build in TestFlight. A tester who installs it moves to the
`production` channel and stops getting the automatic updates until they install the next
preview build.

`scripts/mobile-production-guard.sh` refuses both modes when the version has no tag, the
commit is not on `main`, or native code changed since the tag. In the last case, make a
new preview release first. A build can also run from the tag. Never run an update from the
tag: it would send that version's original JavaScript and undo every update since.

**Undo a production update** from `apps/mobile`, signed in to Expo:

```bash
pnpm dlx eas-cli update:rollback   # pick an earlier update on the production branch, or the embedded one
```

A production build and a preview release never run together. One waiting for approval
holds back the next, and GitHub cancels a queued one when a newer one arrives. Before
starting a production build, check that no release is waiting.

## 7. Self-hosted Android runner (mobile-e2e)

`mobile.yml` runs on the self-hosted `vpt-prod` runner. Despite the label, that
machine no longer runs production (section 8), and `pnpm prod:up` must not be run
there: it would start a second live worker. If `DEPLOY_RUNNER_LABELS` is unset,
`deploy.yml` falls back to that machine, so keep it set. Add Android tooling once:

```bash
# On the e2e box:
bash scripts/setup-runner-android.sh   # Android SDK + AVD (vpt_e2e) + Maestro
```

Optionally set repo variables `ANDROID_SDK_ROOT` (default `/opt/android-sdk`)
and `ANDROID_AVD_HOME`.

## 8. VPT e2e backend stack (one-time bring-up)

`mobile.yml` mints its bearer session from an **isolated** VPT e2e backend,
NOT prod. The compose file `infra/docker-compose.e2e.yml` is authored by P4
(Task 5) — it defines the `vpt-e2e` stack (own database `vacation_tracker_e2e`,
own `SECRET_KEY`, `E2E_MODE=1` on the api, a sign-in allowlist pinned to
`e2e@vpt.test`, the api on loopback `127.0.0.1:8010` which the emulator reaches
at `http://10.0.2.2:8010`).

**One-time operator bring-up on the e2e box** (this is the human/ops step; the
compose file itself is already in the repo):

Create `.env.e2e` directly (no example template exists; mirror the structure of
`.env.prod`). It must define at minimum:

```
POSTGRES_PASSWORD=<strong-random-password>
SECRET_KEY=<strong-random-secret>
VPT_E2E_BACKEND_TOKEN=<shared-secret-matching-the-GitHub-repo-secret>
AUTH_ALLOWED_EMAILS=e2e@vpt.test
```

`.env.e2e` is gitignored — do not commit it.

Then bring up the stack (helper scripts wrap the compose invocations):

```bash
pnpm e2e:up          # docker compose --env-file .env.e2e -f infra/docker-compose.e2e.yml up -d
pnpm e2e:db:migrate  # alembic upgrade head inside the api image
# The api boots before the migrate lands and skips create_all (this schema is
# Alembic-owned), so restart it once so its startup seeding (feature flags /
# app settings) runs against the migrated schema:
docker compose --env-file .env.e2e -f infra/docker-compose.e2e.yml restart api worker
```

**Refreshes after that are automatic.** While prod deploys run on this same box,
`deploy.yml` re-pulls the e2e stack on every one, pinned via `IMAGE_TAG` to the same commit SHA prod just
rolled to, then migrates and checks `/ready`. The deploy job fails loudly if
the stack exists but `.env.e2e` has gone missing (a silent skip is how a stale
e2e backend goes unnoticed for weeks), and warns — without failing the prod
deploy — if the refresh itself errors or `/ready` doesn't come back.

That covers deploys that run on the e2e box. When the `DEPLOY_RUNNER_LABELS`
repo variable sends prod deploys to another host, `mobile.yml` rolls this stack
to the `latest` images at the start of each e2e run instead, and fails the run if
the stack won't start, migrate or answer `/ready`. `.env.e2e` stays in
`/opt/vacation-price-tracker` on the e2e box either way. The deploy host's runner
must not carry the `vpt-prod` label, because e2e runs pull request code.

A label only routes jobs. This repo is public, and a pull request can name any
label in its own copy of a workflow, so keep both of these on:

- **Fork pull requests need approval** (Settings → Actions → General → "Require
  approval for all external contributors").
- **The deploy host refuses other jobs.** Install `scripts/runner-deploy-only.sh`
  there, owned by root, and point the runner's `.env` at it with
  `ACTIONS_RUNNER_HOOK_JOB_STARTED=/path/to/runner-deploy-only.sh`. It fails any
  job that isn't `deploy.yml` from `main` before a step runs.

**If `e2e:db:migrate` fails, the refresh resets the e2e database** via
`pnpm e2e:db:reset` (`scripts/e2e-db-reset.sh`: stop api/worker so no pooled or
idle-in-transaction connection can block the drop, `DROP SCHEMA public CASCADE`
under a 15s `lock_timeout` with `ON_ERROR_STOP`, `alembic upgrade head`, echo
the stamped `alembic_version`, start api/worker so flag/setting seeding
re-runs). The e2e data is
throwaway by design — only the Maestro test user's fixtures live there — and an
unmigratable schema is worse than an empty one: the stack once ran for weeks on
a database born from SQLModel `create_all` (tables but no `alembic_version`
stamp, and `create_all` never adds columns to existing tables), so every
refresh's migrate failed at `001_initial` on "users already exists" while the
api 500'd on schema the migrations had never delivered. The api's startup
`create_all` is now skipped for `ENVIRONMENT=e2e` (Alembic owns this schema,
like prod), so a reset database stays migration-shaped. Prod is never
auto-reset: a prod migration failure fails the deploy loudly in the earlier
"Run database migrations" step.

**The `POST /v1/e2e/mint-token` endpoint is owned by P5.** It lives in
`apps/api/**`, is gated on `E2E_MODE=1` so it never exists in prod, and is
authenticated via the `X-E2E-Token` header checked against
`VPT_E2E_BACKEND_TOKEN`. It mints a fixed configured user (`e2e@vpt.test`),
ignores any request body, and returns `{ access_token, user }`. P4 owns the
compose file + the workflow that calls it; the endpoint implementation is P5's.

**The minted access token must outlive the whole job.** It is minted before the
Gradle build (Metro inlines it into the APK), and the app has no usable refresh
token in e2e mode, so an expired token signs the app out mid-suite. The e2e api
service therefore sets `ACCESS_TOKEN_EXPIRE_MINUTES=180` (prod keeps 15).

**The emulator phase is serialized with showbook's.** Both repos' runners share
this box, its single adb server (port 5037, which Maestro 2.x requires) and
Maestro's driver port (7001). Booting one emulator while the other repo's suite
was running reset the adb server and failed both jobs. Both workflows now hold
the host-wide flock `/home/ethan/.android-e2e-emulator.lock` from emulator boot
to shutdown. Gradle builds still overlap; only the emulator phase is
serialized. The lock path must stay identical in both repos.

**Dependency on P5:** the minted token is attached as `Authorization: Bearer`,
which authenticates only once P5's Bearer-header support lands in
`get_current_user`. Until then the e2e read/write flows 401 (the sign-in bypass
still passes — it loads the baked session without validating it).
