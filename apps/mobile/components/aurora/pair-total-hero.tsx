import React, { type ReactNode } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { ArrowDown, ArrowUp, BedDouble, Plane } from '@/lib/icons';
import { useTheme, formatUsd } from '@/lib/theme';
import { Pictogram } from './pictogram';

/**
 * The pick panel leading trip detail (wf.css `.panel.pick`): a label naming
 * the tracked sides, the pair total as the display price, and the change since
 * the previous check (a go/hold arrow tile and words). `total` null is a trip
 * with no prices: a dash instead of $0. `waiting` adds the waiting line for a
 * new trip whose first check has not landed.
 * The total keeps the canonical E2E testID the Maestro flows read.
 */
export function PairTotalHero({
  total,
  label,
  trend,
  waiting = false,
  updating = false,
}: {
  total: number | null;
  label: string;
  trend: { percent: string; down: boolean } | null;
  waiting?: boolean;
  /** The total is the last pick's, shown muted while the new pick is priced. */
  updating?: boolean;
}): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  const display = tokens.type.priceDisplay;
  const size = display.byWidth?.[widthClass] ?? display.fontSize;
  const words = trend ? `${trend.percent.replace(/^[-+]/, '')} since the last check` : null;
  const unknown = waiting || total === null;
  const below = waiting || updating || (!unknown && trend !== null);
  return (
    <View>
      <Text style={[styles.label, { color: c.ink, fontFamily: tokens.font[700] }]}>{label}</Text>
      <Text
        testID="trip-detail-total-stat"
        accessibilityLabel={unknown ? 'Trip total not known yet' : `Trip total ${formatUsd(total)}`}
        numberOfLines={1}
        adjustsFontSizeToFit
        style={{
          color: unknown || updating ? c.muted : c.ink,
          fontFamily: tokens.font[display.weight],
          fontSize: size,
          lineHeight: Math.round(size * 1.05),
          letterSpacing: -0.03 * size,
          marginTop: 6,
          // Room for the line under the price, when there is one.
          marginBottom: below ? 10 : 0,
        }}
      >
        {unknown ? '$ —' : formatUsd(total)}
      </Text>
      {waiting ? (
        <Text style={[styles.delta, { color: c.muted, fontFamily: tokens.font[700] }]}>
          Waiting for the first check.
        </Text>
      ) : updating ? (
        <Text accessibilityLiveRegion="polite" style={[styles.delta, { color: c.muted, fontFamily: tokens.font[700] }]}>
          Updating for your new pick
        </Text>
      ) : !unknown && trend && words ? (
        <View
          testID="pair-total-trend"
          accessible
          accessibilityLabel={`${trend.down ? 'Down' : 'Up'} ${trend.percent.replace(/^[-+]/, '')} since the previous check`}
          style={styles.deltaRow}
        >
          <View
            style={[
              styles.deltaTile,
              { backgroundColor: trend.down ? c.go : c.hold, borderRadius: tokens.radius.chip },
            ]}
          >
            {trend.down ? (
              <ArrowDown size={16} color={c.onStatus} strokeWidth={3} />
            ) : (
              <ArrowUp size={16} color={c.onStatus} strokeWidth={3} />
            )}
          </View>
          <Text style={[styles.delta, { color: trend.down ? c.go : c.hold, fontFamily: tokens.font[700] }]}>
            {words}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const SIDE = {
  flight: { icon: Plane, kicker: 'Flights', testID: 'trip-detail-flight-stat', speak: 'Flight' },
  hotel: { icon: BedDouble, kicker: 'Hotel', testID: 'trip-detail-hotel-stat', speak: 'Hotel' },
} as const;

/**
 * One tracked side of the pick (wf.css `.side`): pictogram, "Flights" or
 * "Hotel", the pick's name, its price, and an action under it (the mark
 * bought button). The price keeps the canonical E2E testID and speaks the
 * full name, since a long name wraps or is cut on screen. `price` null is a
 * side with no offer yet: a dash.
 */
export function PairSide({
  kind,
  price,
  label,
  action,
}: {
  kind: 'flight' | 'hotel';
  price: number | null;
  label: string;
  action?: ReactNode;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const side = SIDE[kind];
  return (
    <View style={styles.side}>
      <Pictogram icon={side.icon} />
      <View style={styles.sideBody}>
        <View style={styles.sideTop}>
          <View style={styles.sideNames}>
            <Text style={[styles.kicker, { color: c.muted, fontFamily: tokens.font[700] }]}>{side.kicker}</Text>
            <Text numberOfLines={2} style={[styles.sideName, { color: c.ink, fontFamily: tokens.font[800] }]}>
              {label}
            </Text>
          </View>
          <Text
            testID={side.testID}
            accessibilityLabel={
              price === null ? `${side.speak} price not known yet, ${label}` : `${side.speak} ${formatUsd(price)}, ${label}`
            }
            style={[styles.amount, { color: price === null ? c.muted : c.ink, fontFamily: tokens.font[900] }]}
          >
            {price === null ? '—' : formatUsd(price)}
          </Text>
        </View>
        {action ? <View style={styles.action}>{action}</View> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 14.5 },
  deltaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  deltaTile: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  delta: { fontSize: 14.5, flexShrink: 1 },
  side: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  sideBody: { flex: 1, minWidth: 0 },
  sideTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  sideNames: { flex: 1, minWidth: 0, gap: 2 },
  kicker: { fontSize: 13 },
  sideName: { fontSize: 15, lineHeight: 20 },
  amount: { fontSize: 22 },
  action: { flexDirection: 'row', marginTop: 10 },
});
