/**
 * Reader-chosen text size. iOS's ordinary sizes end at 1.35 times the design
 * size; its accessibility sizes start near 1.8. Rows laid out side by side fit
 * the first group and stack for the second.
 */
import { useWindowDimensions } from 'react-native';

export const LARGE_TEXT_SCALE = 1.5;

export function isLargeText(fontScale: number): boolean {
  return fontScale >= LARGE_TEXT_SCALE;
}

export function useLargeText(): boolean {
  return isLargeText(useWindowDimensions().fontScale);
}

/**
 * How far text may grow where the space around it can't: `chart` for labels
 * inside the price chart, `bar` for the header that stays while a trip
 * scrolls, `control` for the segments of a switch, `title` for page titles,
 * which start large, `section` for the headings under them, whose longest word
 * must fit a phone's width, `row` for the words beside a switch. The same text
 * is in the page at full size, or is a title.
 */
export const MAX_TEXT_SCALE = { chart: 1.3, bar: 1.35, control: 1.6, title: 1.5, section: 2, row: 2.4 } as const;
