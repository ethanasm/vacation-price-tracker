/**
 * Width classes shared by web and mobile. Each class starts at its threshold
 * in CSS pixels: compact under 700, medium 700 to 1099, expanded 1100 to 1399,
 * wide 1400 and up. Tailwind breakpoints in globals.css mirror these values.
 */
export const WIDTH_CLASS = {
  compact: 0,
  medium: 700,
  expanded: 1100,
  wide: 1400,
} as const;

export type WidthClass = keyof typeof WIDTH_CLASS;

/** Returns the largest width class whose threshold is <= px. */
export function widthClassFor(px: number): WidthClass {
  let match: WidthClass = "compact";
  for (const [name, threshold] of Object.entries(WIDTH_CLASS) as [WidthClass, number][]) {
    if (px >= threshold) match = name;
  }
  return match;
}
