import React from 'react';
import { AccessibilityInfo, Platform, View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { useTheme } from '@/lib/theme';
import { glassEnabledFor, isGlassAvailable, subscribeReduceTransparency, withAlpha } from '@/lib/glass';

/**
 * Tint strength over the glass. High enough that ink and muted text on the
 * glass keep their Wayfinding contrast against whatever scrolls behind it
 * (the tint, not the blur, carries the contrast), low enough that the
 * material still reads as glass.
 */
export const GLASS_TINT_ALPHA = 0.72;

/** Device-constant: iOS 26+ with the native module present. */
const LIQUID_GLASS = isGlassAvailable(Platform.OS, isLiquidGlassAvailable);

/**
 * Whether system chrome should draw as Liquid Glass right now: iOS 26+ and
 * Reduce Transparency off. Follows the accessibility setting live.
 */
export function useGlassEnabled(): boolean {
  const [reduceTransparency, setReduceTransparency] = React.useState(false);
  React.useEffect(() => {
    if (!LIQUID_GLASS) return undefined;
    return subscribeReduceTransparency(AccessibilityInfo, setReduceTransparency);
  }, []);
  return glassEnabledFor({ os: Platform.OS, liquidGlass: LIQUID_GLASS, reduceTransparency });
}

export interface GlassSurfaceProps extends Omit<ViewProps, 'style' | 'children'> {
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Pressable glass (buttons, chips): the system's interactive highlight. */
  interactive?: boolean;
}

/**
 * Wayfinding's one translucent surface, for system chrome only (tab bar,
 * sheets). On iOS 26+ it is Liquid Glass tinted with the theme's surface
 * colour; on older iOS, Android, or with Reduce Transparency it is the plain
 * solid surface — byte-for-byte the pre-glass look. Borders, radii and
 * padding come from `style` and apply in both modes; never put content
 * panels on it (they stay flat with ink borders). Import it directly, not
 * via the aurora barrel, so screens that never draw glass don't load the
 * native module (component tests stub it in `_setup-rn-mocks.cjs`).
 */
export function GlassSurface({ children, style, interactive, ...rest }: GlassSurfaceProps): React.JSX.Element {
  const { tokens, scheme } = useTheme();
  const glass = useGlassEnabled();
  if (!glass) {
    return (
      <View {...rest} style={[{ backgroundColor: tokens.color.surface }, style]}>
        {children}
      </View>
    );
  }
  return (
    <GlassView
      {...rest}
      glassEffectStyle="regular"
      colorScheme={scheme}
      tintColor={withAlpha(tokens.color.surface, GLASS_TINT_ALPHA)}
      isInteractive={interactive}
      style={style}
    >
      {children}
    </GlassView>
  );
}
