import React from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { Check, Plane } from '@/lib/icons';
import { StatusChip, type ChipKind } from './status-chip';
import { Button } from './button';
import { Pictogram } from './pictogram';
import { TripVerdict } from './trip-verdict';
import { displayLineHeight, useTheme } from '@/lib/theme';
import { useLargeText } from '@/lib/layout/text-size';
import { alertListLine, alertPrices } from '@/lib/alert-line';
import { formatMoneyString, isRefreshStale, parsePrice } from '@/lib/aurora';
import { routeLine } from '@/lib/leg-board';
import type { TripSummary } from '@/lib/api/client';
import type { SideInsight } from '@/lib/insights';
import type { TripRowLayout } from '@/lib/layout/trips-layout';
import { bookedCardTotal, nothingLeftToTrack, orderedPurchases, purchaseChipLabel } from '@/lib/purchases';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'Aug 12 – Aug 19' style range from ISO date strings (YYYY-MM-DD). */
function dateRange(depart: string, ret?: string | null): string {
  const fmt = (d?: string | null): string => {
    if (!d) return '';
    const [, mo, dom] = d.split('-');
    const idx = Number.parseInt(mo, 10) - 1;
    return MONTHS[idx] && dom ? `${MONTHS[idx]} ${Number.parseInt(dom, 10)}` : d;
  };
  const start = fmt(depart);
  const end = fmt(ret);
  return end ? `${start} – ${end}` : start;
}

/**
 * Chip for a trip that needs attention. A healthy active trip gets none;
 * paused / error / expired, and active trips whose prices have gone stale,
 * get the matching status chip (words + glyph; web twin: the trips list Chip).
 */
function statusChip(trip: TripSummary): ChipKind | null {
  if (trip.status !== 'active') return trip.status;
  if (isRefreshStale(trip.last_refreshed)) return 'stale';
  return null;
}

/**
 * A single trip row on the Trips list (wf.css `.row`). `stacked` (compact):
 * route codes and total on line one, name and chips, then dates and the
 * Actions button. `line` (medium and up): pictogram tile, codes, name over
 * dates, total, Actions on one line.
 *
 * The name, codes, dates and total sit in one pressable (bare testID
 * `trip-card`, the Maestro selector) that opens the trip; a long press there
 * still opens the trip action sheet. The labelled "Actions" button
 * (`trip-card-actions`) is a sibling, not a child, so screen readers reach
 * it on its own. The total (`trip-card-total`) reads `Booked · {paid}` once
 * nothing is left to track, else the formatted total, else "—"; a bought
 * side gets a `Flights bought` / `Hotel booked` chip.
 *
 * `verdict` goes under the row at every width, in the words the trip page
 * shows.
 */
export function TripCard({
  trip,
  onPress,
  onLongPress,
  onActions,
  layout = 'stacked',
  verdict,
  multiCity = false,
}: {
  trip: TripSummary;
  onPress: () => void;
  onLongPress?: () => void;
  /** Opens the trip action sheet. Without it there is no Actions button. */
  onActions?: () => void;
  layout?: TripRowLayout;
  /** The trip's verdict, shown under the row. */
  verdict?: SideInsight | null;
  /** Multi-city trips are on: the codes become the legs' airports in order. */
  multiCity?: boolean;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const chip = statusChip(trip);
  const purchases = orderedPurchases(trip.purchases);
  const booked = nothingLeftToTrack(trip);
  const total = booked
    ? bookedCardTotal(purchases)
    : trip.total_price != null
      ? formatMoneyString(trip.total_price)
      : '—';
  const alertLine =
    booked || trip.status === 'expired'
      ? null
      : alertListLine(
          trip.alert,
          alertPrices(
            {
              total: parsePrice(trip.total_price),
              flight: parsePrice(trip.current_flight_price),
              hotel: parsePrice(trip.current_hotel_price),
            },
            {
              trackFlights: trip.track_flights !== false && !purchases.some((p) => p.kind === 'flight'),
              trackHotels: trip.track_hotels !== false && !purchases.some((p) => p.kind === 'hotel'),
            },
          ),
        );
  const line = layout === 'line';
  const largeText = useLargeText();

  const codes = (
    <Text
      numberOfLines={largeText ? undefined : 2}
      style={[styles.codes, line ? styles.codesLine : null, { color: c.ink, fontFamily: tokens.font[900] }]}
    >
      {/* A no-break space ties each → to the code after it, so a long chain wraps between stops. */}
      {routeLine(trip, multiCity).replaceAll(' → ', ' →\u00a0')}
    </Text>
  );
  const nameAndChips = (
    <View style={styles.main}>
      <Text numberOfLines={largeText ? undefined : 2} style={[styles.name, { color: c.ink, fontFamily: tokens.font[800] }]}>
        {trip.name}
      </Text>
      {chip ? <StatusChip kind={chip} /> : null}
      {purchases.map((p) => (
        <StatusChip key={p.kind} kind="done" label={purchaseChipLabel(p.kind)} />
      ))}
    </View>
  );
  const dates = (
    <Text numberOfLines={largeText ? undefined : 1} style={[styles.dates, { color: c.muted, fontFamily: tokens.font[500] }]}>
      {dateRange(trip.depart_date, trip.return_date)}
    </Text>
  );
  const totalText = (
    <Text
      testID="trip-card-total"
      style={[styles.total, { color: c.ink, fontFamily: tokens.font[900] }]}
    >
      {total}
    </Text>
  );
  const alertText = alertLine ? (
    <Text
      testID="trip-card-alert"
      style={[
        styles.alert,
        { color: alertLine.reached ? c.go : c.muted, fontFamily: tokens.font[alertLine.reached ? 700 : 600] },
      ]}
    >
      {alertLine.text}
    </Text>
  ) : null;
  const actions = onActions ? (
    <Button
      label="Actions"
      variant="secondary"
      onPress={onActions}
      testID="trip-card-actions"
      accessibilityLabel={`Actions for ${trip.name}`}
    />
  ) : null;

  const press = (
    <Pressable
      // Bare canonical row testID the Maestro flows match (they tap/assert the
      // first `trip-card`). A `trip-card-${id}` form would NOT full-match Maestro's
      // bare `id: "trip-card"`, and a `trip-card.*` regex would collide with the
      // always-present `trip-card-total` below — so the row stays bare and
      // per-trip targeting uses accessibilityLabel.
      testID="trip-card"
      accessibilityRole="button"
      accessibilityLabel={`Trip ${trip.name}`}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [line ? styles.pressLine : styles.pressStacked, { opacity: pressed ? 0.7 : 1 }]}
    >
      {line ? (
        <>
          <Pictogram icon={booked ? Check : Plane} />
          {codes}
          <View style={styles.mainLine}>
            {nameAndChips}
            {dates}
          </View>
          <View style={styles.totalLine}>
            {totalText}
            {alertText}
          </View>
        </>
      ) : (
        <>
          <View style={styles.topRow}>
            {codes}
            {totalText}
          </View>
          {alertText ? <View style={styles.alertStacked}>{alertText}</View> : null}
          {nameAndChips}
          {/* Leaves room for the Actions button, drawn over this row's end (under it in large text). */}
          <View style={[styles.datesRow, actions && !largeText ? styles.datesRowWithActions : null]}>{dates}</View>
        </>
      )}
    </Pressable>
  );

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: c.surface, borderColor: c.line, borderRadius: tokens.radius.panel },
      ]}
    >
      {line ? (
        <View style={styles.cardLine}>
          {press}
          {actions}
        </View>
      ) : (
        <View>
          {press}
          {actions ? <View style={largeText ? styles.actionsBelow : styles.actionsStacked}>{actions}</View> : null}
        </View>
      )}
      {verdict ? <TripVerdict verdict={verdict} tripId={trip.id} onPress={onPress} /> : null}
    </View>
  );
}

/** Room the stacked layout keeps free for the Actions button (label + padding + border). */
const ACTIONS_ROOM = 112;
const CARD_PAD = 14;

const styles = StyleSheet.create({
  card: { borderWidth: 2, paddingVertical: 12, paddingHorizontal: CARD_PAD },
  cardLine: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  pressStacked: { gap: 6 },
  pressLine: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 14 },
  // Wraps rather than squeezing: a long "Booked · $…" total drops below the codes.
  topRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
  },
  codes: { fontSize: 24, lineHeight: displayLineHeight(24), letterSpacing: -0.24 },
  // Shrinks (and wraps) so a long multi-city chain can't push the total off the card.
  codesLine: { flexShrink: 1, minWidth: 150 },
  main: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, rowGap: 6 },
  // The floor keeps the name and dates readable beside a long chain, which shrinks instead.
  mainLine: { flex: 1, minWidth: 160, gap: 4 },
  name: { flexShrink: 1, fontSize: 16, lineHeight: 21 },
  dates: { fontSize: 14 },
  datesRow: { minHeight: 20, justifyContent: 'center' },
  datesRowWithActions: { minHeight: 44, paddingRight: ACTIONS_ROOM },
  total: { flexShrink: 0, fontSize: 20, letterSpacing: -0.2, textAlign: 'right' },
  totalLine: { flexShrink: 0, alignItems: 'flex-end', gap: 2 },
  alert: { fontSize: 13, textAlign: 'right' },
  alertStacked: { alignItems: 'flex-end', marginTop: -4 },
  actionsBelow: { alignItems: 'flex-start', marginTop: 8 },
  actionsStacked: { position: 'absolute', right: 0, bottom: 0 },
});
