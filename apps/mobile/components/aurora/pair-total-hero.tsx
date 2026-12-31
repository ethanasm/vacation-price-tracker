import React, { type ReactNode } from 'react';
import { AccessibilityInfo, ActivityIndicator, Platform, View, Text, StyleSheet } from 'react-native';
import { ArrowDown, ArrowUp, BedDouble, Plane } from '@/lib/icons';
import { useTheme, displayLineHeight, formatUsd } from '@/lib/theme';
import { useLargeText } from '@/lib/layout/text-size';
import { CHECKING_PRICE } from '@/lib/leg-board';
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
  checking = false,
  lastPicksPrice = false,
}: {
  total: number | null;
  label: string;
  trend: { percent: string; down: boolean } | null;
  waiting?: boolean;
  /** A new pick is being checked: said beside the label, so nothing below moves. */
  checking?: boolean;
  /** The total is still the last pick's, so it is muted. */
  lastPicksPrice?: boolean;
}): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  const display = tokens.type.priceDisplay;
  const size = display.byWidth?.[widthClass] ?? display.fontSize;
  // Android reads the note through its live region; iOS needs an announcement.
  React.useEffect(() => {
    if (checking && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(CHECKING_PRICE);
  }, [checking]);
  const words = trend ? `${trend.percent.replace(/^[-+]/, '')} since the last check` : null;
  const unknown = waiting || total === null;
  const below = waiting || (!unknown && trend !== null && !lastPicksPrice);
  return (
    <View>
      <View style={styles.head}>
        <Text style={[styles.label, { color: c.ink, fontFamily: tokens.font[700] }]}>{label}</Text>
        {checking ? (
          <View testID="checking-price" accessible accessibilityLiveRegion="polite" accessibilityLabel={CHECKING_PRICE} style={styles.checking}>
            <ActivityIndicator size="small" color={c.muted} style={styles.spinner} />
            <Text style={[styles.checkingText, { color: c.muted, fontFamily: tokens.font[700] }]}>{CHECKING_PRICE}</Text>
          </View>
        ) : null}
      </View>
      <Text
        testID="trip-detail-total-stat"
        accessibilityLabel={unknown ? 'Trip total not known yet' : `Trip total ${formatUsd(total)}`}
        numberOfLines={1}
        adjustsFontSizeToFit
        style={{
          color: unknown || lastPicksPrice ? c.muted : c.ink,
          fontFamily: tokens.font[display.weight],
          fontSize: size,
          lineHeight: displayLineHeight(size),
          letterSpacing: -0.03 * size,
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
      ) : !unknown && trend && words && !lastPicksPrice ? (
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
  checking = false,
}: {
  kind: 'flight' | 'hotel';
  price: number | null;
  label: string;
  action?: ReactNode;
  /** The new pick has no price yet: `price` is the last one's, so it is not shown. */
  checking?: boolean;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const side = SIDE[kind];
  // Side by side, large text breaks inside words: each part goes under the last.
  const largeText = useLargeText();
  return (
    <View style={[styles.side, largeText ? styles.stack : null]}>
      <Pictogram icon={side.icon} />
      <View style={largeText ? styles.sideFull : styles.sideBody}>
        <View style={[styles.sideTop, largeText ? styles.stack : null]}>
          <View style={largeText ? styles.sideFull : styles.sideNames}>
            <Text style={[styles.kicker, { color: c.muted, fontFamily: tokens.font[700] }]}>{side.kicker}</Text>
            <Text numberOfLines={largeText ? undefined : 2} style={[styles.sideName, { color: c.ink, fontFamily: tokens.font[800] }]}>
              {label}
            </Text>
          </View>
          <Text
            testID={side.testID}
            accessibilityLabel={
              checking
                ? `Checking the ${side.speak.toLowerCase()} price, ${label}`
                : price === null ? `${side.speak} price not known yet, ${label}` : `${side.speak} ${formatUsd(price)}, ${label}`
            }
            style={[styles.amount, { color: price === null || checking ? c.muted : c.ink, fontFamily: tokens.font[900] }, checking ? styles.amountWord : null]}
          >
            {checking ? 'Checking' : price === null ? '—' : formatUsd(price)}
          </Text>
        </View>
        {action ? <View style={styles.action}>{action}</View> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12 },
  label: { fontSize: 14.5 },
  checking: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  // Smaller than the line beside it, so the row keeps its height.
  spinner: { height: 14, width: 14, transform: [{ scale: 0.7 }] },
  checkingText: { fontSize: 13 },
  deltaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  deltaTile: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  delta: { fontSize: 14.5, flexShrink: 1 },
  side: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  sideBody: { flex: 1, minWidth: 0 },
  sideTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  stack: { flexDirection: 'column', gap: 6 },
  sideFull: { alignSelf: 'stretch' },
  sideNames: { flex: 1, minWidth: 0, gap: 2 },
  kicker: { fontSize: 13 },
  sideName: { fontSize: 15, lineHeight: 20 },
  amount: { fontSize: 22 },
  // A word at the price's size would push the flights' names onto another line.
  amountWord: { fontSize: 15, lineHeight: 26 },
  action: { flexDirection: 'row', marginTop: 10 },
});
