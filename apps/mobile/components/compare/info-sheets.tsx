import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useMutation, useQuery } from '@tanstack/react-query';
import { T } from '@/components/trip-detail/text';
import { useApiClient } from '@/lib/api/provider';
import {
  allowanceText,
  type ComparisonSearch,
  type ComparisonsLeft,
  type DayView,
  detailFlights,
  fareLine,
  HOW_IT_WORKS,
  partyText,
  stayLine,
  type Week,
  weekName,
} from '@/lib/compare';
import { Bed, Plane } from '@/lib/icons';
import { useTheme } from '@/lib/theme';
import { dateSpan, formatDateTime, formatPrice } from '@/lib/trip-board';
import { Action, Head, Hint, useSpoken } from './parts';
import { problemText } from './use-comparison';

const Money = ({ value }: { value: string | number | null }) => (
  <T size={17} weight={700}>
    {formatPrice(value)}
  </T>
);

const Words = ({ children }: { children: React.ReactNode }) => (
  <T size={15.4} line={1.45} c="muted" style={styles.words}>
    {children}
  </T>
);

/** The flights and the hotel behind a verified price. */
export function PriceDetails({
  place,
  day,
  week,
  search,
  onClose,
}: {
  place: string;
  day: DayView;
  week: Week;
  search: ComparisonSearch;
  onClose: () => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { hotel } = week;
  const fare = fareLine(week.fare);
  const party = partyText(search.adults);
  return (
    <View testID="price-details">
      <T size={18.2} weight={700}>
        {weekName(place, day)}
      </T>
      <Hint>{[party, week.checked_at && `Checked ${formatDateTime(week.checked_at)}`].filter(Boolean).join(' · ')}</Hint>
      <View style={styles.section}>
        <Head icon={Plane} size={17.6} right={<Money value={week.flights ?? null} />}>
          Round trip
        </Head>
        {detailFlights(week, search).map((flight) => (
          <View key={flight.title} accessible>
            <T size={16} weight={700} line={1.45}>
              {flight.title}
            </T>
            <T size={16} line={1.45}>
              {flight.times}
            </T>
            <T size={16} line={1.45}>
              {flight.facts}
            </T>
          </View>
        ))}
        {fare ? <Hint>{fare}</Hint> : null}
      </View>
      {hotel ? (
        <View style={styles.section}>
          <Head icon={Bed} size={17.6} right={<Money value={hotel.total} />}>
            Hotel
          </Head>
          <View accessible>
            <T size={16} weight={700} line={1.45}>
              {hotel.name}
            </T>
            <T size={16} line={1.45}>
              {stayLine(hotel)}
            </T>
          </View>
          <Hint>
            {`Sold by ${hotel.seller}${search.hotel && !search.hotel.token ? '. The lowest we found in up to three sample hotels' : ''}`}
          </Hint>
        </View>
      ) : null}
      <View accessible style={[styles.total, { borderTopColor: c.soft }]}>
        <T size={16} weight={700} style={styles.shrink}>
          {`Total in USD · ${party}`}
        </T>
        <Money value={day.total} />
      </View>
      <Words>
        Prices can change. Tracking saves these exact dates and leaves existing trips alone. No booking is made.
      </Words>
      <Action quiet label="Done" onPress={onClose} />
    </View>
  );
}

export function HowItWorks({ left, onClose }: { left: ComparisonsLeft; onClose: () => void }): React.JSX.Element {
  const allowance = allowanceText(left);
  return (
    <View>
      {allowance ? (
        <T size={18.2} weight={700} style={styles.words}>
          {allowance}
        </T>
      ) : null}
      {HOW_IT_WORKS.map((line) => (
        <Words key={line}>{line}</Words>
      ))}
      <Action quiet label="Got it" onPress={onClose} />
    </View>
  );
}

/** The plan is full: pause another trip to make room, without losing the comparison. */
export function MakeRoom({
  reason,
  onPaused,
  onClose,
}: {
  /** The server's own words for what is full. */
  reason: string;
  onPaused: () => void;
  onClose: () => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const api = useApiClient();
  const trips = useQuery({
    queryKey: ['trips', 'active'],
    queryFn: () => api.listTrips({ status: 'active', limit: 50 }),
  });
  const pause = useMutation({
    mutationFn: (id: string) => api.updateTripStatus(id, 'paused'),
    onSuccess: onPaused,
  });
  const error = pause.error ?? trips.error;
  useSpoken(error ? problemText(error) : null);
  return (
    <View testID="make-room">
      <Words>{`${reason} Your prices and date comparison stay here.`}</Words>
      {error ? (
        <T size={15} weight={700} c="stop" accessibilityLiveRegion="polite" style={styles.words}>
          {problemText(error)}
        </T>
      ) : null}
      {(trips.data ?? []).map((trip) => (
        <Pressable
          key={trip.id}
          testID={`pause-${trip.id}`}
          accessibilityRole="button"
          accessibilityLabel={`Pause ${trip.name}`}
          disabled={pause.isPending}
          onPress={() => pause.mutate(trip.id)}
          style={({ pressed }) => [
            styles.trip,
            { borderBottomColor: c.soft, backgroundColor: pressed ? c.surfaceAlt : 'transparent' },
          ]}
        >
          <View style={styles.grow}>
            <T size={16} weight={700}>
              {trip.name}
            </T>
            <Hint>{dateSpan(trip.depart_date, trip.return_date)}</Hint>
          </View>
          <T size={16} weight={700} c="blue">
            {pause.isPending && pause.variables === trip.id ? 'Pausing…' : 'Pause'}
          </T>
        </Pressable>
      ))}
      <View style={styles.back}>
        <Action quiet label="Go back" onPress={onClose} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  words: { marginBottom: 14 },
  section: { marginTop: 16, gap: 8 },
  total: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 18,
    marginBottom: 14,
    paddingTop: 12,
    borderTopWidth: 1,
  },
  shrink: { flexShrink: 1 },
  trip: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, paddingVertical: 8, borderBottomWidth: 1 },
  grow: { flex: 1 },
  back: { marginTop: 14 },
});
