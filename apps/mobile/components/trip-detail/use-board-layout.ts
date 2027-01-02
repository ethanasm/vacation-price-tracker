import { useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type TripBoardLayout, tripBoardLayout } from '@/lib/layout/trip-board-layout';

/** The page's layout now, and `by`, which picks the value for it. */
export function useBoardLayout(): TripBoardLayout & {
  by: <V>(phone: V, beside: V, upright: V, roomy: V) => V;
} {
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const layout = tripBoardLayout({ width, height, fontScale, sideInsets: insets.left + insets.right });
  return {
    ...layout,
    by: (phone, beside, upright, roomy) =>
      layout.shape === 'phone' ? phone : layout.shape === 'upright' ? upright : layout.roomy ? roomy : beside,
  };
}
