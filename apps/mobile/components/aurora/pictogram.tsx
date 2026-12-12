import React from 'react';
import { StyleSheet, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { useTheme, type Tokens } from '@/lib/theme';
import { useOnSign } from './sign-band';

export type PictogramTone = 'sign' | 'go' | 'hold' | 'stop' | 'mute';

/**
 * Tile fill + glyph colour for a tone (wf.css `.pict`): `sign` is the primary
 * pair (ink tile + sign glyph in light, sign tile + ink glyph in dark), the
 * status tones are a solid status fill with on-status glyph, `mute` is soft
 * with ink. On the sign band `sign` keeps its light pair in both schemes
 * (wf.css's `.band` re-scopes `--pict-bg`/`--pict-ink`), so it never draws a
 * sign tile on the sign band in dark.
 */
export function pictogramColors(
  color: Tokens['color'],
  tone: PictogramTone,
  onSign = false,
): { bg: string; fg: string } {
  if (onSign && tone === 'sign') return { bg: color.signInk, fg: color.sign };
  switch (tone) {
    case 'go':
      return { bg: color.go, fg: color.onStatus };
    case 'hold':
      return { bg: color.hold, fg: color.onStatus };
    case 'stop':
      return { bg: color.stop, fg: color.onStatus };
    case 'mute':
      return { bg: color.soft, fg: color.ink };
    default:
      return { bg: color.primary, fg: color.onPrimary };
  }
}

const SIZE = { md: 44, sm: 36 } as const;

/** Pictogram tile: a lucide glyph on a 6-radius square. Decorative (hidden from screen readers). */
export function Pictogram({
  icon: Icon,
  tone = 'sign',
  size = 'md',
}: {
  icon: LucideIcon;
  tone?: PictogramTone;
  size?: 'md' | 'sm';
}): React.JSX.Element {
  const { tokens } = useTheme();
  const onSign = useOnSign();
  const { bg, fg } = pictogramColors(tokens.color, tone, onSign);
  const side = SIZE[size];
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.tile, { width: side, height: side, borderRadius: tokens.radius.chip, backgroundColor: bg }]}
    >
      <Icon size={20} color={fg} strokeWidth={2.5} />
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
});
