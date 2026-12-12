#!/usr/bin/env bash
# Wayfinding redesign screenshots (P3-T5) on iOS simulators.
#
#   e2e/scripts/redesign-shots.sh [screen]
#
# screen: sign-in | trips | chat | trip | new | edit | settings (all seven
# when omitted). For each screen it runs e2e/flows/redesign-shots.yaml on an
# iPhone and an iPad simulator, portrait and landscape, light and dark, plus
# one extra pass on the iPhone in portrait light at the largest standard
# Dynamic Type size (extra-extra-extra-large), and writes
#
#   shots/<screen>-<device>-<orientation>-<scheme>.png
#
# device is iphone | ipad, orientation portrait | landscape, scheme light |
# dark, and light-xxxl for the large-text pass (always iphone-portrait).
#
# PREREQUISITES — this script does NOT build the app or mint sessions:
# - The app installed on the simulators must be an E2E build, so one tap on
#   "Continue with Google" signs in: EXPO_PUBLIC_E2E_MODE=1 plus
#   EXPO_PUBLIC_E2E_TEST_TOKEN and EXPO_PUBLIC_E2E_TEST_USER_JSON (see
#   lib/auth/e2e.ts), or a dev client whose Metro was started with those vars.
#   The token's user needs at least one trip for the trip and edit screens.
# - Rotation and the dark scheme only take effect on a native build made
#   after P3's app.config change (orientation "default", userInterfaceStyle
#   "automatic"); an older build stays portrait and light.
# - maestro (2.x) and Xcode's simctl.
#
# Environment:
#   IPHONE_SIM  iPhone simulator name or UDID (default "iPhone 17 Pro")
#   IPAD_SIM    iPad simulator name or UDID (default "iPad Pro 11-inch (M5)")
#   APP_ID      iOS bundle id (default me.ethanasm.vacation-price-tracker)
#   APP_PATH    optional .app to install on each simulator first
#   SHOTS_DIR   output directory (default apps/mobile/shots)
#   MAESTRO     maestro binary (default: maestro on PATH, else ~/.maestro/bin/maestro)
#   ORIENTATIONS  space-separated subset of "portrait landscape" (default both).
#               Use ORIENTATIONS=portrait on a build made before P3's
#               app.config change: rotating a portrait-locked app breaks
#               Maestro's iOS element lookup until the device is reset.
#
# Simulators that were shut down are booted, then shut down again at the end.
# Already-running simulators are left running. Nothing is ever erased. Each
# simulator's appearance, text size and portrait orientation are restored on
# exit.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MOBILE_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
FLOW="$MOBILE_DIR/e2e/flows/redesign-shots.yaml"

ALL_SCREENS=(sign-in trips chat trip new edit settings)
IPHONE_SIM="${IPHONE_SIM:-iPhone 17 Pro}"
IPAD_SIM="${IPAD_SIM:-iPad Pro 11-inch (M5)}"
APP_ID="${APP_ID:-me.ethanasm.vacation-price-tracker}"
APP_PATH="${APP_PATH:-}"
SHOTS_DIR="${SHOTS_DIR:-$MOBILE_DIR/shots}"
LARGE_TEXT_SIZE="extra-extra-extra-large"
read -r -a ORIENTATION_LIST <<<"${ORIENTATIONS:-portrait landscape}"
for o in "${ORIENTATION_LIST[@]}"; do
  [[ "$o" == portrait || "$o" == landscape ]] || { echo "redesign-shots: unknown orientation '$o'" >&2; exit 1; }
done

if [[ -z "${MAESTRO:-}" ]]; then
  if command -v maestro >/dev/null 2>&1; then
    MAESTRO="maestro"
  else
    MAESTRO="$HOME/.maestro/bin/maestro"
  fi
fi

die() {
  echo "redesign-shots: $*" >&2
  exit 1
}

command -v xcrun >/dev/null 2>&1 || die "xcrun not found (needs Xcode)"
command -v jq >/dev/null 2>&1 || die "jq not found"
command -v "$MAESTRO" >/dev/null 2>&1 || [[ -x "$MAESTRO" ]] || die "maestro not found (set MAESTRO)"
[[ -f "$FLOW" ]] || die "flow not found: $FLOW"

if [[ $# -gt 1 ]]; then
  die "usage: $0 [screen]  (screen: ${ALL_SCREENS[*]})"
elif [[ $# -eq 1 ]]; then
  case " ${ALL_SCREENS[*]} " in
    *" $1 "*) SCREENS=("$1") ;;
    *) die "unknown screen '$1' (expected one of: ${ALL_SCREENS[*]})" ;;
  esac
else
  SCREENS=("${ALL_SCREENS[@]}")
fi

# Resolve a simulator name or UDID to the UDID of an available device.
resolve_udid() {
  local wanted="$1" udid
  udid="$(xcrun simctl list devices available -j |
    jq -r --arg w "$wanted" '[.devices[][] | select(.udid == $w or .name == $w)][0].udid // empty')"
  [[ -n "$udid" ]] || die "no available simulator named '$wanted' (see: xcrun simctl list devices available)"
  echo "$udid"
}

device_state() {
  xcrun simctl list devices -j | jq -r --arg u "$1" '[.devices[][] | select(.udid == $u)][0].state'
}

BOOTED_BY_US=()
RESTORE=()

restore() {
  local entry udid appearance size portrait_flow
  portrait_flow="$(mktemp -t redesign-shots-portrait)"
  printf 'appId: %s\n---\n- setOrientation: PORTRAIT\n' "$APP_ID" >"$portrait_flow"
  for entry in ${RESTORE[@]+"${RESTORE[@]}"}; do
    IFS='|' read -r udid appearance size <<<"$entry"
    "$MAESTRO" --device "$udid" test "$portrait_flow" >/dev/null 2>&1 ||
      echo "restore: could not reset orientation on $udid" >&2
    case "$appearance" in light | dark) xcrun simctl ui "$udid" appearance "$appearance" || true ;; esac
    case "$size" in unknown | unsupported | "") ;; *) xcrun simctl ui "$udid" content_size "$size" || true ;; esac
  done
  rm -f "$portrait_flow"
  for udid in ${BOOTED_BY_US[@]+"${BOOTED_BY_US[@]}"}; do
    echo "Shutting down $udid (booted by this script)"
    xcrun simctl shutdown "$udid" || true
  done
}
trap restore EXIT

prepare() {
  local udid="$1"
  if [[ "$(device_state "$udid")" != "Booted" ]]; then
    echo "Booting $udid"
    xcrun simctl boot "$udid"
    BOOTED_BY_US+=("$udid")
  fi
  xcrun simctl bootstatus "$udid" -b >/dev/null
  RESTORE+=("$udid|$(xcrun simctl ui "$udid" appearance)|$(xcrun simctl ui "$udid" content_size)")
  if [[ -n "$APP_PATH" ]]; then
    echo "Installing $APP_PATH on $udid"
    xcrun simctl install "$udid" "$APP_PATH"
  fi
}

# shoot <udid> <screen> <device> <orientation> <scheme-slot>
shoot() {
  local udid="$1" screen="$2" device="$3" orientation="$4" slot="$5"
  local out="$SHOTS_DIR/$screen-$device-$orientation-$slot"
  echo "==> $screen $device $orientation $slot"
  "$MAESTRO" --device "$udid" test \
    -e SHOTS=true \
    -e APP_ID="$APP_ID" \
    -e SCREEN="$screen" \
    -e ORIENTATION="$orientation" \
    -e OUT="$out" \
    "$FLOW"
  [[ -f "$out.png" ]] || die "flow passed but wrote no screenshot at $out.png"
}

mkdir -p "$SHOTS_DIR"
IPHONE_UDID="$(resolve_udid "$IPHONE_SIM")"
IPAD_UDID="$(resolve_udid "$IPAD_SIM")"
prepare "$IPHONE_UDID"
prepare "$IPAD_UDID"

for device in iphone ipad; do
  if [[ "$device" == "iphone" ]]; then udid="$IPHONE_UDID"; else udid="$IPAD_UDID"; fi
  for scheme in light dark; do
    xcrun simctl ui "$udid" appearance "$scheme"
    for orientation in "${ORIENTATION_LIST[@]}"; do
      for screen in "${SCREENS[@]}"; do
        shoot "$udid" "$screen" "$device" "$orientation" "$scheme"
      done
    done
  done
done

# Large-text pass: iPhone, portrait, light, largest standard Dynamic Type size.
xcrun simctl ui "$IPHONE_UDID" appearance light
xcrun simctl ui "$IPHONE_UDID" content_size "$LARGE_TEXT_SIZE"
for screen in "${SCREENS[@]}"; do
  shoot "$IPHONE_UDID" "$screen" iphone portrait light-xxxl
done

echo "Screenshots in $SHOTS_DIR"
