/**
 * Width classes — same thresholds as the web twin (`WIDTH_CLASS` there).
 * iPhone portrait is compact, iPhone landscape and iPad portrait medium,
 * iPad landscape expanded. `widthClassFor` is pure; `useWidthClass` reads the
 * live window width.
 */
import { useWindowDimensions } from 'react-native';

export const WIDTH_CLASS = { compact: 0, medium: 700, expanded: 1100, wide: 1400 } as const;

export type WidthClass = keyof typeof WIDTH_CLASS;

export function widthClassFor(px: number): WidthClass {
  if (px >= WIDTH_CLASS.wide) return 'wide';
  if (px >= WIDTH_CLASS.expanded) return 'expanded';
  if (px >= WIDTH_CLASS.medium) return 'medium';
  return 'compact';
}

export function useWidthClass(): WidthClass {
  return widthClassFor(useWindowDimensions().width);
}
