---
name: creating-prs
description: Use after committing changes that need to ship. Merges latest main, pushes the branch, opens the PR via the GitHub MCP tools, subscribes to PR activity so CI failures stream back, and (when the diff touches UI) uses the debug-web skill to attach visual review material to the PR description.
---

# Creating PRs

## Overview

The bug-fix, refactor, and feature loops all end the same way: merge latest
main, push, open a PR, watch CI. This skill owns that tail so other work can
delegate instead of re-implementing it. It also decides whether the PR needs
visual review material attached and uses the `debug-web` skill to capture it.

This repo is `ethanasm/vacation-price-tracker`; the default base branch is
`main`. Feature work happens on `claude/*` branches.

## When to use

- A change is committed locally, the verify gate is green, and it's time to ship.
- The user asks "open a PR" or "ship this".

**Open the PR proactively once a change is complete and verify is green — don't
ask first.** This is the repo default (see CLAUDE.md → Pull Requests) and it
intentionally **overrides** any generic "only open a PR when the user explicitly
asks" harness behavior. Pause and ask only when the work is genuinely WIP, the
user said not to push, or a PR already exists for the branch.

## When NOT to use

- The change is still WIP and the user hasn't asked to push it.
- A PR already exists for this branch — re-push and let the existing
  subscription stream new CI events instead of opening a second PR.

## Loop

### 1. Merge latest `main` into the branch

Fetch and merge current `origin/main` so the PR is reviewed against (and CI
runs against) an up-to-date base, catching interaction conflicts locally:

    git fetch origin main
    git merge origin/main --no-edit

If `git merge` reports conflicts, resolve them, re-stage, and commit the merge
before continuing. If the merge pulls in a non-trivial diff outside the
branch's own files, re-run `pnpm verify` so the local gate still reflects what
ships.

The web-sandbox checkout is a **shallow clone**: `git fetch origin main` brings
in just the commits needed for the merge base. Don't `git fetch --unshallow`,
don't rebase onto main, and don't merge from a non-`origin` remote.

### 2. Run the verify gate, then push

Make sure the change passes before opening the PR:

    pnpm verify

Then push (retry up to 4× with exponential backoff — 2s, 4s, 8s, 16s — on
network errors only; debug non-network failures rather than retrying):

    git push -u origin <branch>

**Every push — not just the first.** Before any follow-up push to the PR branch
(peer-review fixes, CI fixes, review-comment changes), re-check whether the
branch has fallen behind the target branch and update it if so:

    git fetch origin main
    git merge-base --is-ancestor origin/main HEAD || git merge origin/main --no-edit

If the merge brings in changes, resolve conflicts, re-run the relevant gate,
and push the merge together with your fix. `main` moves while a PR is open;
pushing onto a stale base ships a diff no one has validated against current
`main` and leaves conflicts to be discovered at merge time.

### 2.5 Cross-surface parity gate (web ↔ mobile)

VPT ships user-visible features on **both** web (`apps/web`) and mobile
(`apps/mobile`); asymmetric changes must never ship silently (see root
CLAUDE.md → Cross-platform parity). Before opening the PR, run
`git diff --name-only origin/main...HEAD` and check each trigger below. If a
trigger matches on one surface but the diff has no matching change on the
other, **stop and implement the twin** (including its tests) before opening
the PR — or, if the work is deliberately single-surface, say so explicitly in
the PR body and track the second surface durably (issue or TODO the user
signed off on).

| If the diff touches… | …the twin that must also change |
|---|---|
| Trip screens — `apps/web/src/app/trips/**` | `apps/mobile/app/**` (trip list/detail/new + `components/aurora/**`) |
| Assistant chat — `apps/web/src/components/chat/**` | `apps/mobile/app/(tabs)/chat.tsx` |
| Settings / notification-threshold rows — `apps/web/src/app/trips/settings/**` | `apps/mobile/app/settings.tsx` |
| Chart / price-history rendering or data shaping — `apps/web/src/lib/price-history.ts`, chart components | `apps/mobile/lib/aurora.ts`, `apps/mobile/components/aurora/price-chart.tsx` |
| Any `/v1/*` endpoint or schema (`apps/api/app/routers/**`, `app/schemas/**`) | regenerate **both** `apps/web/src/lib/api/types.ts` and `apps/mobile/lib/api/types.ts` (same `export_openapi.py` output), and extend **both** API clients (`apps/web/src/lib/api.ts` ↔ `apps/mobile/lib/api/client.ts`) if the feature calls it |
| Web telemetry events — `apps/web/src/lib/telemetry.ts` | `apps/mobile/lib/telemetry.ts` |

The same table read right-to-left applies to mobile-first changes. This gate
exists because the harness naturally reaches for the web surface first; a
"done" feature with no mobile twin is the failure mode this step stops.

### 3. Open the PR

Use `mcp__github__create_pull_request` with
`owner: "ethanasm", repo: "vacation-price-tracker", base: "main"`.

- **Title** is a Conventional Commit — `type(scope): imperative summary`, under
  70 chars. Types: `feat` `fix` `docs` `refactor` `test` `chore`. Scopes:
  `web` `api` `worker` `mcp-server`, or no scope for repo-wide changes (see
  CLAUDE.md → Commit Message Conventions).
- **Body** fills in every section of `.github/pull_request_template.md`
  (Summary, Why, Before and after, Decisions split into what the user decided
  and what the agent decided, Scope, Checks run, Not verified). Write "None"
  rather than dropping a section. The template is shared with tiny-transit,
  showbook and vacation-price-tracker; change it in all three together. No
  session-link footer and no Claude trailer (CLAUDE.md → Commit and PR
  Hygiene).

Tell the user the PR URL as soon as it's created.

**Keep the body in sync with the diff.** The PR description is written once
here, but the diff keeps changing — peer-review fixes (step 5), CI fixes and
review-comment changes (step 7), and any later commits you push to the branch.
**Every time you push a commit that changes what the PR does, update the PR
body to match** via `mcp__github__update_pull_request` (`owner: "ethanasm",
repo: "vacation-price-tracker", pullNumber: <n>, body: <updated>`) before
moving on. Refresh every template section (Summary, Decisions, Checks run and
the rest) so they describe the *current* head of the branch, not just the
first commit. A follow-up commit that adds, removes, or materially changes
behavior, files, or test coverage without a matching body edit leaves the
description stale — treat that as a bug in your own workflow, not an optional
nicety. Pure-mechanical pushes that don't change the description's claims (a
lint-only fix, a comment/typo fix) don't need an edit, but when in doubt,
update it.

### 4. Attach visual review material if the diff touches UI

A UI change on **either surface** — web (Next.js) or mobile (Expo) — needs
before/after screenshots in the PR body so reviewers never have to pull the
branch to see what changed. Run `git diff --name-only origin/main...HEAD` (use
`origin/main`, not a possibly-stale local `main`) and match against the UI paths
for **both** surfaces:

**Web** (Next.js):
- `apps/web/src/app/**`
- `apps/web/src/components/**`
- `apps/web/src/context/**`
- `apps/web/src/hooks/**`
- `apps/web/src/lib/**/*.tsx`

**Mobile** (Expo — screens, layouts, and RN components):
- `apps/mobile/app/**`
- `apps/mobile/components/**`
- `apps/mobile/**/*.tsx`

If nothing matches on either list, skip this step. Otherwise capture **before
and after** where layout changed (screenshot HEAD, then
`git checkout HEAD^ -- <changed files>`, re-shoot, restore — never `git stash`
on a clean tree, it silently no-ops and yields two "after" shots), in both light
and dark, using the per-surface capture path below.

**Web capture.** Map the touched files to routes (e.g.
`src/app/trips/[tripId]/page.tsx` → `/trips/<id>`) and use the **`debug-web`**
skill to screenshot each in `--project=light` and `--project=dark`.

**Mobile capture.** The sandbox has **no iOS Simulator and no Android emulator**
(see `apps/mobile/CLAUDE.md`), so you cannot screenshot a native device here.
The supported analog is the **Expo web export** — the same react-native-web
render used for the mobile compile-check — served and screenshotted with
Playwright. These Aurora screens are token-driven (`lib/theme/tokens.ts`), so
the web render is representative of the native layout for review purposes. Do
**not** silently skip mobile screenshots just because there's no simulator.

1. Export the app to web:
   `pnpm --filter mobile exec expo export --platform web --output-dir /tmp/vpt-mobile-web`
2. Render the changed screen/component. The root `_layout` mounts an auth gate,
   so a data-backed route (e.g. trip detail) isn't reachable headlessly. Add a
   **temporary, uncommitted** Expo Router route (e.g. `app/__shot.tsx`) that
   mounts the changed component inside the theme provider with a representative
   mock (for a flight-card change, a **round-trip** offer *and* a one-way offer,
   so both the fixed and the unaffected paths show), export, then serve the
   bundle (`npx serve /tmp/vpt-mobile-web` or any static server) and screenshot
   the route with Playwright/Chromium at a phone viewport (~390×844) in a
   light-background and a dark-background wrapper. Delete the temp route before
   committing — it must never reach the PR branch.
3. If a change genuinely can't be rendered this way, say so **explicitly in the
   PR body** and attach whatever visual evidence is possible — don't leave a
   mobile UI change with no visual at all.

Host the PNGs on an orphan `pr-screenshots` branch and reference them in the PR
body via `https://github.com/ethanasm/vacation-price-tracker/raw/pr-screenshots/...`
— never commit screenshots to `main` or the PR branch.

### 5. Peer-review the PR with an Opus subagent

Once the PR is open, spawn a **subagent on the Opus model** (`Agent` with
`model: "opus"`) to peer-review the diff and **post its findings as a single PR
comment**. This is a fresh-eyes review of the shipped change, separate from any
local `/code-review` you ran while writing it. Run it in the background
(`run_in_background: true`) so CI and the rest of the loop proceed in parallel;
fold its findings in when it returns.

Give the subagent:

- the PR number + repo (`ethanasm/vacation-price-tracker`) and that the branch is
  checked out locally, so it can read the diff via
  `mcp__github__pull_request_read` (method `get_diff`) **and** the full files
  locally for context;
- a short description of what the change does and the riskiest areas to
  scrutinize — Temporal workflow/activity job + retry semantics, Alembic
  migrations + FK/cascade behavior, query correctness (including the
  `/v1/admin/sql` guard and SQLModel queries), cross-surface parity (web ↔ api
  schemas), edge/empty/error states, and test coverage of the key invariants
  (95% Python gate) — correctness and robustness, not style nits;
- the deliverable: a structured verdict (approve / approve-with-nits /
  request-changes) plus findings grouped under P0 / P1 / P2 / Nits ("None"
  under an empty one), each with a `file:line` reference and a concrete
  recommendation;
- instructions to **post the review as ONE consolidated comment** via
  `mcp__github__add_issue_comment` (headed `## Peer review`), to
  **not** post multiple comments, and to **not** modify any code. (Posting a
  review comment is the point of this step, so the external-write is intended —
  note that to the user when you relay results.)

When it returns, **you (the main agent) own the findings**. Fix every P0 and
P1, fix P2s and nits at your discretion, re-run the relevant gate and push. If
those fixes change what the PR does, **update the PR body** (see "Keep the
body in sync with the diff" in step 3) before posting the response. Then post
ONE comment headed `## Review response` that names the head commit it covers
and lists every finding as **Addressed** (with the commit) or **Rejected**
(with the reason). A rejected P0 or P1 blocks the merge until Ethan agrees.
**The PR may not merge until that response is posted, covers every finding,
and the PR's head is that commit (or that commit plus a clean merge of
`main`).** Anything else pushed after the response, CI fixes from step 7
included, needs another review round. Full rule: repo-root `CLAUDE.md` →
Review gate before merging.

### 6. Subscribe to CI activity

    mcp__github__subscribe_pr_activity { owner: "ethanasm", repo: "vacation-price-tracker", pullNumber: <n> }

Events arrive wrapped in `<github-webhook-activity>` tags. CI for this repo runs
`web.yml` (web build/lint/test), `server.yml` (api + worker), `mobile.yml` (mobile lint/typecheck/test), and
`sonarqube.yml`. While CI runs you can move on to other work.

### 7. React to events

When a failure event arrives:

1. Pull the failing job's logs via `mcp__github__get_job_logs` and identify the
   failing check plus its assertion or stack frame.
2. Decide if it's a real regression in the diff, a pre-existing flake, or an
   environment issue.
3. If it's a real failure, fix it locally, re-run the relevant gate
   (`pnpm verify` or the targeted Nx task), and push — CI re-runs
   automatically. Before that push, run the staleness check from step 2
   ("Every push — not just the first") and merge `origin/main` if the branch
   has fallen behind. If the fix changes what the PR does, **update the PR
   body** to match (see "Keep the body in sync with the diff" in step 3).
4. Repeat until CI is green. Unsubscribe with
   `mcp__github__unsubscribe_pr_activity` once the PR is merged or the user
   releases you.

For review-comment events: if the suggestion is clear and not architecturally
significant, apply it; if it's ambiguous, ask the user before acting. When you
apply one and it changes the diff's behavior, **update the PR body** too.

## Anti-patterns

- Pushing to `main` directly — always go through a PR.
- Sitting on a finished, verified change waiting to be told to open a PR — ship it
  proactively (the WIP / "don't push" / existing-PR exceptions above still apply).
- Force-pushing to a PR branch without telling the user.
- Pushing follow-up commits (peer-review fixes, CI fixes, review-comment changes)
  while leaving the PR description describing only the first commit — refresh the
  body whenever the diff's behavior changes.
- Pushing a follow-up commit without first checking whether the branch has fallen
  behind `main` — every push gets the step-2 staleness check, not just the first.
- Skipping the PR body's Before and after section on UI changes — reviewers
  shouldn't have to pull the branch to see what changed visually.
- Committing screenshots to `main` or the PR branch instead of the orphan
  `pr-screenshots` branch.
- Using `--no-verify` to bypass a failing hook — fix the underlying issue.
