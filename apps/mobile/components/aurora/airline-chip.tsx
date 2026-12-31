import React, { useState } from 'react';
import { View, Text, Image, StyleSheet } from 'react-native';
import { useTheme } from '@/lib/theme';
import { airlineLogoUrl } from '@/lib/airlines';
import { airlineChip } from '@/lib/aurora';

const SIZE = 40;

/**
 * Airline chip: the carrier's real logo when we know the airline
 * (see airlineLogoUrl), else a flat monogram tile (wf.css `.mono`: ink tile,
 * surface letters) for unknown carriers or when the image fails to load. The
 * logo sits on a near-white tile in both schemes (surface in light, ink in
 * dark) so coloured marks stay legible.
 */
export function AirlineChip({ code, size = SIZE }: { code?: string | null; size?: number }): React.JSX.Element {
  const { tokens, scheme } = useTheme();
  const c = tokens.color;
  // Track the URL that failed (not a boolean) so a re-render with a different
  // carrier on the same component instance retries that carrier's logo.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const logoUrl = airlineLogoUrl(code);
  const tile = { width: size, height: size, borderRadius: tokens.radius.chip };

  if (logoUrl && failedUrl !== logoUrl) {
    return (
      <View
        style={[
          styles.center,
          tile,
          { backgroundColor: scheme === 'dark' ? c.ink : c.surface, borderWidth: 2, borderColor: c.line },
        ]}
      >
        <Image
          source={{ uri: logoUrl }}
          onError={() => setFailedUrl(logoUrl)}
          resizeMode="contain"
          style={{ width: size * 0.7, height: size * 0.7 }}
          accessibilityIgnoresInvertColors
        />
      </View>
    );
  }

  return (
    <View style={[styles.center, tile, { backgroundColor: c.ink }]}>
      <Text allowFontScaling={false} style={{ color: c.surface, fontFamily: tokens.font[900], fontSize: Math.round(size * 0.33) }}>
        {airlineChip(code).label}
      </Text>
    </View>
  );
}

/** Two overlapping chips for a multi-carrier itinerary (2px surface ring; 32 tiles overlap by 12). */
export function AirlineChipPair({ codes, size = 32 }: { codes: [string, string] | string[]; size?: number }): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <View style={styles.pairRow}>
      {codes.slice(0, 2).map((code, i) => (
        <View
          key={`${code}-${i}`}
          style={[
            { borderRadius: tokens.radius.chip + 2, borderWidth: 2, borderColor: tokens.color.surface },
            i > 0 ? { marginLeft: -Math.round(size * 0.375) } : null,
          ]}
        >
          <AirlineChip code={code} size={size} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  pairRow: { flexDirection: 'row', alignItems: 'center' },
});
