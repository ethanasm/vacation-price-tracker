import type { WidthClass } from './width-class';

/**
 * Page gutter by width class (spec: 16, 24, 32). SignBand and every screen
 * share it. Kept free of react-native so pure layout helpers can import it.
 */
export const PAGE_GUTTER: Readonly<Record<WidthClass, number>> = { compact: 16, medium: 24, expanded: 32, wide: 32 };
