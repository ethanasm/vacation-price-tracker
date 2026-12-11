import React from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { AuroraCard, StatusChip, type ChipTone } from '@/components/aurora';
import { useTheme } from '@/lib/theme';
import { formatMoneyString, isRefreshStale } from '@/lib/aurora';
import type { TripSummary } from '@/lib/api/client';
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
 * render a "paused"-tone chip (web twin: StatusChip in the trips dashboard).
 */
function statusChip(trip: TripSummary): { tone: ChipTone; label: string } | null {
  if (trip.status !== 'active') return { tone: 'paused', label: trip.status.toUpperCase() };
  if (isRefreshStale(trip.last_refreshed)) return { tone: 'paused', label: 'STALE' };
  return null;
}

/**
 * A single trip row on the Trips list: name (+ a chip only when the trip is
 * not active, or active with stale prices) with the trip Total on the right, and a
 * `${origin} ↔ ${destination} · ${dateRange}` meta line below. The
 * Flight / Hotel breakdown lives on Trip detail, keeping the list scannable
 * (web dashboard twin: apps/web/src/app/trips/page.tsx). Money via
 * formatMoneyString; an absent total renders "—". A bought side gets a
 * `Flights bought` / `Hotel booked` chip, and the total is then the side still
 * tracked; once nothing is left to track it reads `Booked · {paid}`. The whole card is
 * pressable; a long press opens the trip action sheet (web's right-click
 * menu twin).
 */
export function TripCard({
  trip,
  onPress,
  onLongPress,
}: {
  trip: TripSummary;
  onPress: () => void;
  onLongPress?: () => void;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const chip = statusChip(trip);
  const purchases = orderedPurchases(trip.purchases);
  const total = nothingLeftToTrack(trip)
    ? bookedCardTotal(purchases)
    : trip.total_price != null
      ? formatMoneyString(trip.total_price)
      : '—';

  return (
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
    >
      <AuroraCard>
        <View style={styles.topRow}>
          <View style={styles.nameRow}>
            <Text
              numberOfLines={1}
              style={{
                flexShrink: 1,
                color: tokens.color.textStrong,
                fontFamily: tokens.font[700],
                fontSize: 16,
              }}
            >
              {trip.name}
            </Text>
            {chip ? <StatusChip tone={chip.tone} label={chip.label} /> : null}
          </View>
          <Text
            testID="trip-card-total"
            style={{
              color: tokens.color.primary,
              fontFamily: tokens.font[800],
              fontSize: 18,
              letterSpacing: -0.3,
            }}
          >
            {total}
          </Text>
        </View>

        <Text
          numberOfLines={1}
          style={{
            color: tokens.color.textMuted,
            fontFamily: tokens.font[500],
            fontSize: 12,
            marginTop: 4,
          }}
        >
          {`${trip.origin_airport} ↔ ${trip.destination_code} · ${dateRange(trip.depart_date, trip.return_date)}`}
        </Text>
        {/* Bought sides get their own row so the name keeps its room. */}
        {purchases.length > 0 ? (
          <View style={styles.purchaseRow}>
            {purchases.map((p) => (
              <StatusChip key={p.kind} tone="success" label={purchaseChipLabel(p.kind)} />
            ))}
          </View>
        ) : null}
      </AuroraCard>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  topRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  nameRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  purchaseRow: { flexDirection: 'row', gap: 6, marginTop: 8 },
});
