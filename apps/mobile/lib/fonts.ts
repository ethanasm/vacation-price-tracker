/**
 * Loads the Overpass family (weights 500–900) used across the Wayfinding UI.
 * Called once during root-layout mount with the splash screen held up until
 * it resolves (see app/_layout.tsx). Re-exports FONT so screens can reference
 * family names without importing tokens twice.
 */
import { useFonts } from 'expo-font';
import {
  Overpass_500Medium,
  Overpass_600SemiBold,
  Overpass_700Bold,
  Overpass_800ExtraBold,
  Overpass_900Black,
} from '@expo-google-fonts/overpass';
import { tokens } from './theme/tokens';

export const FONT = tokens.font;

export const APP_FONTS = {
  Overpass_500Medium,
  Overpass_600SemiBold,
  Overpass_700Bold,
  Overpass_800ExtraBold,
  Overpass_900Black,
};

/** Hook form — returns true once fonts are ready. Used by the root layout. */
export function useAppFonts(): boolean {
  const [loaded] = useFonts(APP_FONTS);
  return loaded;
}
