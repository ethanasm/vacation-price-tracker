/**
 * Liquid Glass gating — pure, React-Native-free logic so it can be unit
 * tested under plain Node. `components/aurora/glass-surface.tsx` wires it to
 * `Platform`, `AccessibilityInfo` and `expo-glass-effect`.
 *
 * Glass is drawn only when all three hold:
 *   1. the platform is iOS (Android keeps the solid Wayfinding surface),
 *   2. Liquid Glass is available (iOS 26+, built with the iOS 26 SDK, and the
 *      app has not opted out via UIDesignRequiresCompatibility),
 *   3. the user has not turned on Reduce Transparency.
 * Anything else renders the solid Wayfinding surface, unchanged.
 */

/** The facts the glass decision depends on. */
export interface GlassEnv {
  os: string;
  liquidGlass: boolean;
  reduceTransparency: boolean;
}

/** Pure: whether chrome should render as Liquid Glass for this environment. */
export function glassEnabledFor(env: GlassEnv): boolean {
  return env.os === 'ios' && env.liquidGlass && !env.reduceTransparency;
}

/**
 * Whether the Liquid Glass components exist on this device. `probe` is
 * `expo-glass-effect`'s `isLiquidGlassAvailable`; it is only consulted on iOS
 * (the module has no Android/web implementation worth asking), and a probe
 * that throws — e.g. a dev client built before the native module was added —
 * counts as unavailable rather than crashing the tab bar.
 */
export function isGlassAvailable(os: string, probe: () => boolean): boolean {
  if (os !== 'ios') return false;
  try {
    return probe() === true;
  } catch {
    return false;
  }
}

/** The slice of RN's `AccessibilityInfo` the subscription needs. */
export interface ReduceTransparencySource {
  isReduceTransparencyEnabled: () => Promise<boolean>;
  addEventListener: (
    event: 'reduceTransparencyChanged',
    handler: (enabled: boolean) => void,
  ) => { remove: () => void };
}

/**
 * Reports the Reduce Transparency setting now and on every change. Returns an
 * unsubscribe. A late initial answer never overwrites a newer event, and
 * nothing is reported after unsubscribing. A failed query reports `false`
 * (the OS default).
 */
export function subscribeReduceTransparency(
  source: ReduceTransparencySource,
  onChange: (enabled: boolean) => void,
): () => void {
  let active = true;
  let heardEvent = false;
  const sub = source.addEventListener('reduceTransparencyChanged', (enabled) => {
    heardEvent = true;
    if (active) onChange(enabled);
  });
  source.isReduceTransparencyEnabled().then(
    (enabled) => {
      if (active && !heardEvent) onChange(enabled);
    },
    () => {
      if (active && !heardEvent) onChange(false);
    },
  );
  return () => {
    active = false;
    sub.remove();
  };
}

/**
 * `#RRGGBB` + alpha (0–1) → `#RRGGBBAA`, for the glass tint. Built from a theme
 * token at runtime so no colour literal enters the screens (style audit).
 * Anything that is not a 6-digit hex is returned unchanged (opaque).
 */
export function withAlpha(hex: string, alpha: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  const a = Math.round(Math.min(1, Math.max(0, alpha)) * 255);
  return `${hex}${a.toString(16).padStart(2, '0').toUpperCase()}`;
}
