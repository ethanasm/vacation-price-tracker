/**
 * Where the Best Week Finder and Nearby Dates put things, from the window and the
 * reader's text size. Pure, and the twin of the media rules in
 * apps/web/src/components/compare/compare.module.css.
 */
import { PAGE_MAX_WIDTH } from './trip-board-layout';

/** `WIDTH_CLASS`'s medium and `LARGE_TEXT_SCALE`, which live beside a React Native import. */
const TABLET = 700;
const LARGE_TEXT = 1.5;
const THREE_ACROSS = 930;
const clamp = (low: number, value: number, high: number) => Math.max(low, Math.min(value, high));

export interface CompareLayout {
  /** 1: one under another. 2: the card beside the options. 3: the calendar beside both. */
  columns: 1 | 2 | 3;
  /** The calendar starts folded away. */
  folds: boolean;
  /** How wide the dark card is. */
  card: number;
  /** Between what is side by side. */
  gap: number;
  /** The price's type size, already scaled for the reader: it must fit the card. */
  amount: (text: string) => number;
}

export const cardPadding = (layout: Pick<CompareLayout, 'columns'>) => (layout.columns === 3 ? 26 : 18);

export function compareLayout({
  width,
  fontScale,
  pad,
  sideInsets = 0,
}: {
  width: number;
  fontScale: number;
  /** Space at each side of the page. */
  pad: number;
  sideInsets?: number;
}): CompareLayout {
  const tablet = width >= TABLET;
  const columns = fontScale >= LARGE_TEXT || !tablet ? 1 : width >= THREE_ACROSS ? 3 : 2;
  const content = Math.min(width - sideInsets, PAGE_MAX_WIDTH) - 2 * pad;
  const gap = columns === 3 ? clamp(38, width * 0.05, 76) : 26;
  const card = columns === 1 ? content : columns === 2 ? ((content - gap) * 1.1) / 2.1 : (content - gap) / 2.42;
  const inner = card - 2 * cardPadding({ columns });
  return {
    columns,
    folds: !tablet,
    card,
    gap,
    amount: (text) => {
      const long = text.length > 6;
      const most = tablet ? (long ? 48 : 51) : long ? 42 : 46;
      return Math.min(most * fontScale, inner * (long ? 0.13 : tablet ? 0.15 : 0.16));
    },
  };
}

/** Where a sideways list has to stand for all of one thing in it to show, moving no more than it must. */
export function offsetToShow(
  { from, size }: { from: number; size: number },
  { offset, width }: { offset: number; width: number },
): number {
  if (from + size > offset + width) return from + size - width;
  return Math.min(offset, from);
}
