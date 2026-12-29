/**
 * Loads the Overpass family (weights 500–900, and the two italics chat uses) used across the Wayfinding UI.
 * Called once during root-layout mount with the splash screen held up until
 * it resolves (see app/_layout.tsx).
 *
 * The files in assets/fonts are upstream Overpass with one fix: the " · "
 * separator had no width, so it sat on the space after it. They are built by
 * scripts/patch-overpass-fonts.py from @expo-google-fonts/overpass, which
 * stays a dependency as that script's source.
 */
import { useFonts } from 'expo-font';

/* eslint-disable @typescript-eslint/no-require-imports */
export const APP_FONTS = {
  Overpass_500Medium: require('../assets/fonts/Overpass-500Medium.ttf'),
  Overpass_500Medium_Italic: require('../assets/fonts/Overpass-500Medium_Italic.ttf'),
  Overpass_600SemiBold: require('../assets/fonts/Overpass-600SemiBold.ttf'),
  Overpass_700Bold: require('../assets/fonts/Overpass-700Bold.ttf'),
  Overpass_800ExtraBold: require('../assets/fonts/Overpass-800ExtraBold.ttf'),
  Overpass_800ExtraBold_Italic: require('../assets/fonts/Overpass-800ExtraBold_Italic.ttf'),
  Overpass_900Black: require('../assets/fonts/Overpass-900Black.ttf'),
};
/* eslint-enable @typescript-eslint/no-require-imports */

/** Hook form — returns true once fonts are ready. Used by the root layout. */
export function useAppFonts(): boolean {
  const [loaded] = useFonts(APP_FONTS);
  return loaded;
}
