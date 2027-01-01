/**
 * Where the redesigned trip page puts things and how big, from the window and
 * the reader's text size. Pure, and the twin of the media and container rules in
 * apps/web/src/components/trip-detail/trip-detail.module.css.
 */

/** `WIDTH_CLASS`'s medium and expanded, which live beside a React Native import. */
const TABLET = 700;
const ROOMY = 1100;

/** `phone`: one column. `upright`: the board over full-width rows. `beside`: the board next to them. */
export type TripBoardShape = 'phone' | 'upright' | 'beside';

export interface TripBoardLayout {
  shape: TripBoardShape;
  /** A landscape iPad or wider: the largest type, and comparisons in a side panel. */
  roomy: boolean;
  /** Space at the page's sides. */
  pad: number;
  /** Between the board and the rows when they are side by side. */
  gap: number;
  board: number;
  /** The board's chart goes under its price instead of beside it. */
  stackedFace: boolean;
  /** Compare goes under its row instead of beside it. */
  stackedRows: boolean;
  /** An option's price goes under its flight. */
  stackedOptions: boolean;
  /** The price's type size, already scaled for the reader: it must fit the board. */
  amount: number;
  /** The same for the words in its place. */
  pending: number;
  /** How wide a comparison is. */
  picker: number;
}

export const PAGE_MAX_WIDTH = 1216;
const REM = 16;
const clamp = (low: number, value: number, high: number) => Math.max(low, Math.min(value, high));

export function tripBoardLayout({
  width,
  height,
  fontScale,
  sideInsets = 0,
}: {
  width: number;
  height: number;
  fontScale: number;
  /** Left and right safe areas together. */
  sideInsets?: number;
}): TripBoardLayout {
  const tablet = width >= TABLET;
  const roomy = width >= ROOMY;
  const shape: TripBoardShape = !tablet ? 'phone' : !roomy && height > width ? 'upright' : 'beside';
  const pad = shape === 'phone' ? 16 : shape === 'upright' ? width * 0.05 : clamp(28, width * 0.04, 52);
  const content = Math.min(width - sideInsets, PAGE_MAX_WIDTH) - 2 * pad;
  const gap = clamp(32, width * 0.048, 72);
  const board = shape === 'beside' ? content * 0.4 : content;
  const list = shape === 'beside' ? content - board - gap : content;
  const rem = REM * fontScale;
  const stackedFace = shape === 'beside' || board <= 15.8 * rem;
  const picker = !tablet ? width : roomy ? Math.min(680, width * 0.56) : Math.min(670, width * 0.84);
  let amount = clamp(1.8 * rem, width * 0.093, 2.66 * rem);
  if (shape === 'upright') amount = Math.min(3.65 * rem, board * 0.09);
  else if (shape === 'beside') amount = Math.min(4 * rem, board * 0.144);
  else if (stackedFace) amount = Math.min(2.4 * rem, board * 0.18);
  return {
    shape,
    roomy,
    pad,
    gap,
    board,
    stackedFace,
    stackedRows: list <= 17 * rem,
    stackedOptions: picker - (tablet ? 32 : 24) <= 19 * rem,
    amount,
    pending: tablet ? Math.min(2.5 * rem, board * 0.11) : Math.min(2 * rem, board * 0.09),
    picker,
  };
}
