/**
 * Trips tab layout by width class (spec "Layout by width class", wf.css
 * `.home` / `.row` / `.icards` / `.sheetp` / `.tabbar`). Pure, so the screen
 * and its components only read the answer.
 *
 * - compact: trip rows stack (codes + total, name + chips, dates + Actions)
 *   and each row carries its own insight reads, so a trip is one card and
 *   the list starts on the first screen. Only the summary heads the list.
 *   The action sheet is a bottom sheet.
 * - medium: trip rows go one line (tile, codes, name, total, Actions),
 *   insight cards pair up, the action sheet is centred.
 * - expanded and wide: Insights moves to a 300 column beside the list, its
 *   cards one per row again.
 * - a big medium window (an open iPhone Duo at about 950x670, a 13" iPad
 *   in portrait) also gets the column: a full-width Insights block above
 *   the list leaves most of such a screen empty. Height tells it apart from
 *   a phone in landscape, which is as wide but under 500 tall.
 */
import { PAGE_GUTTER } from './page-gutter';
import type { WidthClass } from './width-class';

export type TripRowLayout = 'stacked' | 'line';

export interface TripsLayout {
  /** Page gutter (spec: 16, 24, 32). */
  gutter: number;
  /** Trip card arrangement. */
  row: TripRowLayout;
  /** Each trip row shows its own insight reads; there are no separate insight cards. */
  insightsInRows: boolean;
  /** Insights beside the list (a column of `insightsWidth`) rather than above it. */
  insightsBeside: boolean;
  insightsWidth: number;
  /** Insight cards per row. */
  insightColumns: 1 | 2;
  /** Action sheet placement: bottom sheet when compact, centred from medium. */
  sheet: 'bottom' | 'centered';
}

export const INSIGHTS_COLUMN_WIDTH = 300;
/** Gap between the Insights column and the list (the screen's `beside` row). */
export const INSIGHTS_COLUMN_GAP = 20;

/** Smallest medium window that also puts Insights beside the list. */
export const MEDIUM_BESIDE_MIN = { width: 900, height: 600 } as const;

/** Widest the centred action sheet gets (wf.css `.sheetp` from 700). */
export const CENTERED_SHEET_MAX_WIDTH = 520;

export function tripsLayout(
  widthClass: WidthClass,
  window: { width: number; height: number } = { width: 0, height: 0 },
): TripsLayout {
  const compact = widthClass === 'compact';
  const bigMedium =
    widthClass === 'medium' &&
    window.width >= MEDIUM_BESIDE_MIN.width &&
    window.height >= MEDIUM_BESIDE_MIN.height;
  const beside = widthClass === 'expanded' || widthClass === 'wide' || bigMedium;
  return {
    gutter: PAGE_GUTTER[widthClass],
    row: compact ? 'stacked' : 'line',
    insightsInRows: compact,
    insightsBeside: beside,
    insightsWidth: INSIGHTS_COLUMN_WIDTH,
    insightColumns: widthClass === 'medium' && !beside ? 2 : 1,
    sheet: compact ? 'bottom' : 'centered',
  };
}

/** Widest a tab bar item gets (wf.css `.tabbar a { max-width: 240px }`). */
export const TAB_ITEM_MAX_WIDTH = 240;
const TAB_BAR_MIN_PAD = 16;
const TAB_BAR_GAP = 8;

/**
 * Side padding that centres `tabCount` tab items of at most
 * `TAB_ITEM_MAX_WIDTH` in a bar `windowWidth` wide. On a phone the items
 * fill the bar; on an iPad they sit together in the middle instead of half
 * the bar apart.
 */
export function tabBarSidePadding(windowWidth: number, tabCount = 2): number {
  const content = tabCount * TAB_ITEM_MAX_WIDTH + (tabCount - 1) * TAB_BAR_GAP;
  return Math.max(TAB_BAR_MIN_PAD, Math.floor((windowWidth - content) / 2));
}
