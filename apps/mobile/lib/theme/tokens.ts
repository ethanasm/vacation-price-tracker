/**
 * Wayfinding design tokens — the single source of truth the mobile screens
 * consume. Pure data + helpers, no React Native imports, so node:test can
 * import this file directly. Colour, radius, spacing and type values are copied
 * verbatim from the redesign spec (brain: plans/2026-12-11-vpt-redesign-design-
 * system.md) and the mockup stylesheet (wf.css).
 *
 * `lightTokens` and `darkTokens` share one shape (both come out of
 * `buildTokens`). Every key the Aurora-era screens still read (color.textStrong,
 * gradient.primary, shadow.cardOnCanvas, radius.card, font[400], type.h1, …)
 * survives as an alias re-pointed at a Wayfinding value, so screens keep
 * compiling until they are restyled. Aliases are marked "alias: remove in P6".
 */

/** The spec's colour table for one scheme. */
interface Palette {
  /** Header band, "Your pick" tag, primary fill in dark. Same in both schemes. */
  sign: string;
  /** Text and controls on the band. */
  signInk: string;
  /** Secondary text on the band. */
  signMuted: string;
  /** Neutral chip fill on the band (wf.css `.band { --soft }`): light soft in both schemes. */
  signSoft: string;
  /** Page. */
  bg: string;
  /** Panels, rows, fields, menus. */
  surface: string;
  /**
   * White in both schemes: the sign-in card on the yellow screen (wf.css
   * `.gcard`). Content on paper uses the light palette.
   */
  paper: string;
  /** Neutral chips, dividers, skeletons. Only ever carries ink text. */
  soft: string;
  /** Text, control borders. */
  ink: string;
  /** Secondary text. */
  muted: string;
  /** Links, focus ring. */
  blue: string;
  /** Low price, bought, price down. */
  go: string;
  /** Above usual, stale, stops. */
  hold: string;
  /** Delete, errors. */
  stop: string;
  /** Text on go, hold, stop fills. */
  onStatus: string;
  /** Primary button / selected segment fill. */
  primary: string;
  /** Text on the primary fill. */
  onPrimary: string;
  /** Overlay backdrop behind dialogs and sheets. */
  scrim: string;
}

const LIGHT: Palette = {
  sign: '#FFCE00',
  signInk: '#1B1D21',
  signMuted: '#4A4530',
  signSoft: '#D9DDE2',
  bg: '#EEF0F2',
  surface: '#FFFFFF',
  paper: '#FFFFFF',
  soft: '#D9DDE2',
  ink: '#1B1D21',
  muted: '#555B66',
  blue: '#0057B8',
  go: '#00794F',
  hold: '#C2410C',
  stop: '#B3261E',
  onStatus: '#FFFFFF',
  // Light: ink fill, sign text.
  primary: '#1B1D21',
  onPrimary: '#FFCE00',
  // The spec names no scrim; this is wf.css's --scrim (translucent ink).
  scrim: 'rgba(17,19,22,0.55)',
};

const DARK: Palette = {
  // The band keeps its light values in dark.
  sign: '#FFCE00',
  signInk: '#1B1D21',
  signMuted: '#4A4530',
  signSoft: '#D9DDE2',
  bg: '#111316',
  surface: '#1E2126',
  paper: '#FFFFFF',
  soft: '#33383F',
  ink: '#F4F5F6',
  muted: '#A9AFB8',
  blue: '#7DB7FF',
  go: '#4ADE9B',
  hold: '#FF9A62',
  stop: '#FF8F85',
  onStatus: '#111316',
  // Dark: sign fill, ink text.
  primary: '#FFCE00',
  onPrimary: '#1B1D21',
  // wf.css's dark --scrim.
  scrim: 'rgba(0,0,0,0.62)',
};

/** Overpass weights the app loads (lib/fonts.ts). Nothing lighter than 500. */
export type FontWeight = 500 | 600 | 700 | 800 | 900;

/**
 * One type role. `fontSize` is the compact (phone) size in points; roles that
 * grow with the width class carry the per-class sizes in `byWidth`.
 * `letterSpacing` is in points (wf.css's em tracking × the compact size).
 */
export interface TypeRole {
  readonly fontSize: number;
  readonly weight: FontWeight;
  readonly letterSpacing: number;
  readonly lineHeight?: number;
  readonly byWidth?: Readonly<{ compact: number; medium: number; expanded: number; wide: number }>;
}

const role = <R extends TypeRole>(r: R): Readonly<R> => {
  if (r.byWidth) Object.freeze(r.byWidth);
  return Object.freeze(r);
};

/** Flat stand-in for an Aurora gradient: two stops of one colour. */
const flat = (c: string): readonly [string, string] => Object.freeze([c, c] as const);

/** The design has no elevation; legacy shadow keys collapse to this. */
const NO_SHADOW = Object.freeze({
  shadowColor: 'transparent',
  shadowOffset: Object.freeze({ width: 0, height: 0 }),
  shadowOpacity: 0,
  shadowRadius: 0,
  elevation: 0,
});

// Airline monogram gradients are owned by a later task (P4); unchanged here.
const AIRLINE = Object.freeze({
  AS: Object.freeze({ colors: Object.freeze(['#10617F', '#093247'] as const), label: 'AS' }),
  UA: Object.freeze({ colors: Object.freeze(['#2456C9', '#13357F'] as const), label: 'UA' }),
  DL: Object.freeze({ colors: Object.freeze(['#C8102E', '#7A0A1C'] as const), label: 'DL' }),
});

// Overpass family names exactly as @expo-google-fonts/overpass exports them
// (loaded in lib/fonts.ts). Weight key -> RN fontFamily string.
const FONT = Object.freeze({
  500: 'Overpass_500Medium',
  600: 'Overpass_600SemiBold',
  700: 'Overpass_700Bold',
  800: 'Overpass_800ExtraBold',
  900: 'Overpass_900Black',
  // alias: remove in P6 — nothing renders under 500.
  400: 'Overpass_500Medium',
} as Readonly<Record<FontWeight | 400, string>>);

const RADIUS = Object.freeze({
  panel: 8,
  control: 8,
  chip: 6,
  tag: 4,
  sheet: 16,
  // alias: remove in P6
  card: 8, // -> panel
  inner: 8, // -> control
  pill: 8, // -> control (buttons, segments)
  badge: 6, // -> chip
});

const SPACE = Object.freeze({ 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 8: 32 });

const TYPE = Object.freeze({
  priceDisplay: role({
    fontSize: 64,
    weight: 900,
    letterSpacing: -1.92,
    byWidth: { compact: 64, medium: 64, expanded: 58, wide: 80 },
  }),
  routeCodesHeader: role({
    fontSize: 44,
    weight: 900,
    letterSpacing: -0.88,
    byWidth: { compact: 44, medium: 56, expanded: 64, wide: 64 },
  }),
  pageTitle: role({
    fontSize: 32,
    weight: 900,
    letterSpacing: -0.32,
    byWidth: { compact: 32, medium: 44, expanded: 44, wide: 44 },
  }),
  routeCodesRow: role({ fontSize: 24, weight: 900, letterSpacing: -0.24 }),
  verdictHeadline: role({ fontSize: 24, weight: 800, letterSpacing: 0 }),
  rowTotal: role({ fontSize: 20, weight: 900, letterSpacing: 0 }),
  dialogTitle: role({ fontSize: 20, weight: 800, letterSpacing: 0 }),
  sectionTitle: role({ fontSize: 18, weight: 800, letterSpacing: 0 }),
  body: role({ fontSize: 15, weight: 500, letterSpacing: 0, lineHeight: 21 }),
  secondary: role({ fontSize: 14.5, weight: 500, letterSpacing: 0 }),
  secondarySmall: role({ fontSize: 13.5, weight: 500, letterSpacing: 0 }),
  caption: role({ fontSize: 13, weight: 500, letterSpacing: 0 }),
  chip: role({ fontSize: 12.5, weight: 800, letterSpacing: 0 }),
  // alias: remove in P6
  h1: role({ fontSize: 32, weight: 900, letterSpacing: -0.32 }), // -> pageTitle (compact)
  statValue: role({ fontSize: 20, weight: 900, letterSpacing: 0 }), // -> rowTotal
  label: role({ fontSize: 12.5, weight: 800, letterSpacing: 0 }), // -> chip
});

function buildTokens(p: Palette) {
  return Object.freeze({
    color: Object.freeze({
      sign: p.sign,
      signInk: p.signInk,
      signMuted: p.signMuted,
      signSoft: p.signSoft,
      bg: p.bg,
      surface: p.surface,
      paper: p.paper,
      soft: p.soft,
      line: p.soft,
      ink: p.ink,
      muted: p.muted,
      blue: p.blue,
      go: p.go,
      hold: p.hold,
      stop: p.stop,
      onStatus: p.onStatus,
      primary: p.primary,
      onPrimary: p.onPrimary,
      scrim: p.scrim,
      // alias: remove in P6 — Aurora colour keys re-pointed at Wayfinding.
      // (`primary` and `surface` are shared names and take the new values.)
      primaryDeep: p.primary,
      accentPink: p.blue,
      accentPinkLight: p.soft,
      accentCyan: p.blue,
      pageBg: p.bg,
      surfaceAlt: p.surface,
      chipBg: p.soft,
      card: p.surface,
      hairline: p.soft,
      hairlineAlt: p.soft,
      selectedBorder: p.ink,
      textStrong: p.ink,
      textBody: p.muted,
      textBodyAlt: p.muted,
      textMuted: p.muted,
      textFaint: p.muted,
      success: p.go,
      // Status tints map to surface, not soft: go/hold text fails 4.5:1 on
      // light soft, and these backgrounds carry status-coloured text.
      successBg: p.surface,
      destructive: p.stop,
      warning: p.hold,
      warningBg: p.surface,
      layover: p.hold,
      layoverBg: p.surface,
      layoverBorder: p.soft,
      star: p.ink,
      starEmpty: p.soft,
    }),
    // alias: remove in P6 — no gradients in Wayfinding; flat two-stop tuples
    // keep expo-linear-gradient callers working.
    gradient: Object.freeze({
      primary: flat(p.primary),
      totalCard: flat(p.primary),
    }),
    airline: AIRLINE,
    radius: RADIUS,
    space: SPACE,
    // alias: remove in P6 — no elevation in Wayfinding.
    shadow: Object.freeze({
      cardOnCanvas: NO_SHADOW,
      primaryButton: NO_SHADOW,
      totalCard: NO_SHADOW,
    }),
    font: FONT,
    type: TYPE,
  });
}

export type Tokens = ReturnType<typeof buildTokens>;
export type ColorScheme = 'light' | 'dark';

export const lightTokens: Tokens = buildTokens(LIGHT);
export const darkTokens: Tokens = buildTokens(DARK);

/** alias: remove in P6 — static light set for screens not yet scheme-aware. */
export const tokens: Tokens = lightTokens;

/**
 * Resolve react-native's `useColorScheme()` result to a scheme. Anything that
 * is not exactly "dark" (null, undefined, "unspecified") falls back to light.
 */
export function resolveScheme(raw: string | null | undefined): ColorScheme {
  return raw === 'dark' ? 'dark' : 'light';
}

/** The token set for a scheme. */
export function tokensFor(scheme: ColorScheme): Tokens {
  return scheme === 'dark' ? darkTokens : lightTokens;
}

/** Format a whole-dollar amount as the UI shows it: `$789`, `$1,838`. */
export function formatUsd(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}
