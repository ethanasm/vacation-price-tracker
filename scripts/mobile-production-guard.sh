#!/usr/bin/env bash
# Refuse a production build or update whose native code differs from the build
# testers got. Mirrors showbook's scripts/mobile-production-guard.sh.
#
# Preview and production builds of one version share an update runtime
# (`runtimeVersion: appVersion`), so the public build has to match the
# `mobile-v<version>` build that went to TestFlight. The same check keeps a
# production over-the-air update from sending JavaScript that needs native code
# the installed app doesn't have.
#
# The tag is pushed when a preview release starts, so it doesn't prove that the
# build finished: look in TestFlight before approving.
set -euo pipefail

VERSION="$(node scripts/bump-mobile-version.mjs --print)"
TAG="mobile-v$VERSION"
if ! git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  echo "::error::No $TAG tag: version $VERSION has not been through a preview release. Run that first."
  exit 1
fi
if ! git merge-base --is-ancestor HEAD origin/main; then
  echo "::error::This commit is not on main."
  exit 1
fi

# Separate assignments: `set -e` misses a failure inside a list or a test.
CHANGED="$(xargs git diff --name-only "$TAG" HEAD -- < scripts/mobile-native-paths.txt)"

# Only eas.json's build profiles reach the app; its submit settings don't.
build_profiles() { git show "$1:apps/mobile/eas.json" | jq -S .build; }
THEN="$(build_profiles "$TAG")"
NOW="$(build_profiles HEAD)"
if [ "$THEN" != "$NOW" ]; then
  CHANGED="$CHANGED
apps/mobile/eas.json (build)"
fi

# The resolved versions of the app's own packages, and of every Expo, React
# Native and Hermes package, because native modules such as expo-modules-core
# come in through others. The whole lockfile would refuse a release after every
# web-only update.
mobile_packages() {
  git show "$1:pnpm-lock.yaml" | awk '
    /^  apps\/mobile:$/ { app = 1; next }
    /^  [^ ]/ { app = 0 }
    /^[^ ]/ { packages = ($0 == "packages:") }
    app || (packages && /^  [^ ]*:$/ && /[ \x27\/@-](expo|react-native|hermes)[\/@-]/)'
}
THEN="$(mobile_packages "$TAG")"
NOW="$(mobile_packages HEAD)"
if [ "$THEN" != "$NOW" ]; then
  CHANGED="$CHANGED
pnpm-lock.yaml (apps/mobile)"
fi

if [ -n "$CHANGED" ]; then
  echo "::error::Native files changed since $TAG. Ship a new preview release first. (A build, but not an update, can also run from the $TAG tag.)"
  echo "$CHANGED"
  exit 1
fi
echo "Version $VERSION has the native code of $TAG."
