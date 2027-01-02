/**
 * Wayfinding design tokens — the single source of truth the mobile screens
 * consume. Pure data + helpers, no React Native imports, so node:test can
 * import this file directly. Colour, radius, spacing and type values are copied
 * verbatim from the redesign spec (brain: plans/2026-12-11-vpt-redesign-design-
 * system.md) and the mockup stylesheet (wf.css).
 *
 * `lightTokens` and `darkTokens` share one shape (both come out of
 * `buildTokens`). Screens read the scheme's set through `useTheme()`.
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
  /** Neutral chips, dividers, skeletons. */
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
  /** The redesigned trip page (Trip Detail v1), and what it draws on. */
  page: string;
  /** Its header band, which goes dark with the scheme. */
  band: string;
  bandInk: string;
  bandTile: string;
  bandTileInk: string;
  /** Opened rows, search fields, the space behind option cards. */
  surfaceAlt: string;
  /** Behind go text and hold text. */
  goBg: string;
  holdBg: string;
  /** Notices, and the saved pick above a comparison. */
  signTint: string;
  /** Behind its sheets. */
  veil: string;
  /** The price board, the same in both schemes. */
  board: string;
  boardTop: string;
  boardFlap: string;
  boardFlapLow: string;
  boardInk: string;
  boardMuted: string;
  boardLine: string;
  boardSign: string;
  boardUp: string;
  boardGo: string;
  /** The flights compared with the tracked ones on the price chart. */
  boardA: string;
  boardB: string;
  boardC: string;
  /** Under white letters: the sample board's BUY NOW. */
  boardBuy: string;
}

const BOARD = {
  board: '#191B20',
  boardTop: '#22252B',
  boardFlap: '#424750',
  boardFlapLow: '#343841',
  boardInk: '#FFFFFF',
  boardMuted: '#C5C8CF',
  boardLine: '#3E4045',
  boardSign: '#FFD327',
  boardUp: '#FFBC94',
  boardGo: '#7FE0B4',
  boardA: '#4C9AFF',
  boardB: '#8FE3D0',
  boardC: '#E8609A',
  boardBuy: '#006B46',
};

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
  go: '#006B46',
  hold: '#A8380A',
  stop: '#B3261E',
  onStatus: '#FFFFFF',
  // Light: ink fill, sign text.
  primary: '#1B1D21',
  onPrimary: '#FFCE00',
  // wf.css's --scrim: light, since the 2px ink border already sets a card apart.
  scrim: 'rgba(17,19,22,0.15)',
  page: '#FFFFFF',
  band: '#FFCE00',
  bandInk: '#1B1D21',
  bandTile: '#1B1D21',
  bandTileInk: '#FFCE00',
  surfaceAlt: '#F6F7F9',
  goBg: '#E3F5ED',
  holdBg: '#FCECE4',
  signTint: '#FFF8D6',
  veil: 'rgba(18,23,34,0.5)',
  ...BOARD,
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
  scrim: 'rgba(0,0,0,0.2)',
  page: '#111316',
  band: '#181B20',
  bandInk: '#F4F5F6',
  bandTile: '#FFCE00',
  bandTileInk: '#1B1D21',
  surfaceAlt: '#252930',
  goBg: '#112D23',
  holdBg: '#341C13',
  signTint: '#2D2812',
  veil: 'rgba(0,0,0,0.68)',
  ...BOARD,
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

// Overpass family names, the keys lib/fonts.ts registers the files under
// (loaded in lib/fonts.ts). Weight key -> RN fontFamily string.
const FONT = Object.freeze({
  500: 'Overpass_500Medium',
  600: 'Overpass_600SemiBold',
  700: 'Overpass_700Bold',
  800: 'Overpass_800ExtraBold',
  900: 'Overpass_900Black',
} as Readonly<Record<FontWeight, string>>);

const RADIUS = Object.freeze({
  panel: 8,
  control: 8,
  chip: 6,
  tag: 4,
  sheet: 16,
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
      page: p.page,
      band: p.band,
      bandInk: p.bandInk,
      bandTile: p.bandTile,
      bandTileInk: p.bandTileInk,
      surfaceAlt: p.surfaceAlt,
      goBg: p.goBg,
      holdBg: p.holdBg,
      signTint: p.signTint,
      veil: p.veil,
      board: p.board,
      boardTop: p.boardTop,
      boardFlap: p.boardFlap,
      boardFlapLow: p.boardFlapLow,
      boardInk: p.boardInk,
      boardMuted: p.boardMuted,
      boardLine: p.boardLine,
      boardSign: p.boardSign,
      boardUp: p.boardUp,
      boardGo: p.boardGo,
      boardA: p.boardA,
      boardB: p.boardB,
      boardC: p.boardC,
      boardBuy: p.boardBuy,
    }),
    radius: RADIUS,
    space: SPACE,
    font: FONT,
    type: TYPE,
  });
}

export type Tokens = ReturnType<typeof buildTokens>;
export type ColorScheme = 'light' | 'dark';

export const lightTokens: Tokens = buildTokens(LIGHT);
export const darkTokens: Tokens = buildTokens(DARK);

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

/**
 * The tightest line height for large Overpass text. iOS cuts the tops off
 * letters when the line is shorter: capitals need 1.1 times the font size and
 * the dollar sign 1.17. The app's browser build never shows the cut. Accented
 * capitals need 1.31, so trip and hotel names take a taller line than this.
 */
export function displayLineHeight(fontSize: number): number {
  return Math.ceil(fontSize * 1.17);
}

/** Format a whole-dollar amount as the UI shows it: `$789`, `$1,838`. */
export function formatUsd(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}
