/**
 * Trips tab layout by width class (spec "Layout by width class", wf.css
 * `.home` / `.row` / `.sheetp` / `.tabbar`). Pure, so the screen and its
 * components only read the answer.
 *
 * - compact: trip rows stack (codes + total, name + chips, dates + Actions).
 *   The action sheet is a bottom sheet.
 * - medium and up: trip rows go one line (tile, codes, name, total, Actions)
 *   and the action sheet is centred.
 *
 * Accessibility text sizes stack the rows at every width: one line can't hold
 * them.
 *
 * At every width a trip's card carries its own verdict, and the summary
 * across the trips heads the list.
 */
import { PAGE_GUTTER } from './page-gutter';
import type { WidthClass } from './width-class';

export type TripRowLayout = 'stacked' | 'line';

export interface TripsLayout {
  /** Page gutter (spec: 16, 24, 32). */
  gutter: number;
  /** Trip card arrangement. */
  row: TripRowLayout;
  /** Action sheet placement: bottom sheet when compact, centred from medium. */
  sheet: 'bottom' | 'centered';
}

/** Widest the centred action sheet gets (wf.css `.sheetp` from 700). */
export const CENTERED_SHEET_MAX_WIDTH = 520;

export function tripsLayout(widthClass: WidthClass, largeText = false): TripsLayout {
  const compact = widthClass === 'compact';
  return {
    gutter: PAGE_GUTTER[widthClass],
    row: compact || largeText ? 'stacked' : 'line',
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
