import React from 'react';
import { View, Image, StyleSheet } from 'react-native';
import { BedDouble } from 'lucide-react-native';
import { useTheme } from '@/lib/theme';

/**
 * Hotel cover photo, or (no URL / on error) a flat pictogram tile: soft fill,
 * ink bed glyph (wf.css `.pict.sm.mute`). Decorative.
 */
export function HotelPhoto({
  uri,
  size = 36,
}: {
  uri?: string | null;
  size?: number;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const [failed, setFailed] = React.useState(false);
  const radius = tokens.radius.chip;
  if (!uri || failed) {
    return (
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.ph, { width: size, height: size, borderRadius: radius, backgroundColor: tokens.color.soft }]}
      >
        <BedDouble size={Math.round(size * 0.55)} color={tokens.color.ink} strokeWidth={2.5} />
      </View>
    );
  }
  return (
    <Image
      source={{ uri }}
      onError={() => setFailed(true)}
      style={{ width: size, height: size, borderRadius: radius }}
      resizeMode="cover"
    />
  );
}

const styles = StyleSheet.create({ ph: { alignItems: 'center', justifyContent: 'center', flexShrink: 0 } });
