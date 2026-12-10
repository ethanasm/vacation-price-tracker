import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Plane, Building2 } from 'lucide-react-native';
import { useTheme, formatUsd } from '@/lib/theme';

/**
 * The picked pair's total, leading the trip screen: a large total under a
 * "YOUR PICK" label with the change since the previous check beside it, then
 * one quieter line naming the flight and hotel it adds up from. A null label
 * means that side is not tracked and is left out (see `pairLabels`). Mirrors
 * the web trip detail's pair hero. The three value `Text`s keep the canonical
 * E2E testIDs the Maestro flows read.
 */
export function PairTotalHero({
  flight,
  hotel,
  total,
  flightLabel,
  hotelLabel,
  trend,
}: {
  flight: number;
  hotel: number;
  total: number;
  flightLabel: string | null;
  hotelLabel: string | null;
  trend: { percent: string; down: boolean } | null;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const muted = { color: c.textMuted, fontFamily: tokens.font[600] };
  const price = { color: c.textStrong, fontFamily: tokens.font[800] };
  return (
    <View style={[styles.card, { backgroundColor: c.surface, borderRadius: tokens.radius.inner }]}>
      <Text style={[styles.label, { color: c.textMuted, fontFamily: tokens.font[700] }]}>YOUR PICK</Text>
      <View style={styles.totalRow}>
        <Text
          testID="trip-detail-total-stat"
          accessibilityLabel={`Trip total ${formatUsd(total)}`}
          style={[styles.total, { color: c.primary, fontFamily: tokens.font[800] }]}
        >
          {formatUsd(total)}
        </Text>
        {trend ? (
          <Text
            testID="pair-total-trend"
            accessibilityLabel={`${trend.down ? 'Down' : 'Up'} ${trend.percent.replace(/^[-+]/, '')} since the previous check`}
            style={[styles.trend, { color: trend.down ? c.success : c.destructive, fontFamily: tokens.font[700] }]}
          >
            {`${trend.down ? '▼' : '▲'} ${trend.percent}`}
          </Text>
        ) : null}
      </View>
      <View style={styles.breakdown}>
        {flightLabel !== null ? (
          <View style={styles.part}>
            <Plane size={13} color={c.textMuted} strokeWidth={2} />
            <Text
              testID="trip-detail-flight-stat"
              accessibilityLabel={`Flight ${formatUsd(flight)}, ${flightLabel}`}
              style={[styles.partPrice, price]}
            >
              {formatUsd(flight)}
            </Text>
            <Text numberOfLines={1} style={[styles.partName, muted]}>
              {flightLabel}
            </Text>
          </View>
        ) : null}
        {hotelLabel !== null ? (
          <View style={styles.part}>
            {flightLabel !== null ? <Text style={[styles.plus, muted]}>+</Text> : null}
            <Building2 size={13} color={c.textMuted} strokeWidth={2} />
            <Text
              testID="trip-detail-hotel-stat"
              accessibilityLabel={`Hotel ${formatUsd(hotel)}, ${hotelLabel}`}
              style={[styles.partPrice, price]}
            >
              {formatUsd(hotel)}
            </Text>
            <Text numberOfLines={1} style={[styles.partName, muted]}>
              {hotelLabel}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { paddingHorizontal: 14, paddingVertical: 12 },
  label: { fontSize: 10, letterSpacing: 0.6 },
  totalRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 2 },
  total: { fontSize: 36, letterSpacing: -1 },
  trend: { fontSize: 13 },
  breakdown: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 4, marginTop: 6 },
  part: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1, maxWidth: '100%' },
  partPrice: { fontSize: 14 },
  partName: { fontSize: 12, flexShrink: 1 },
  plus: { fontSize: 13, marginRight: 4 },
});
