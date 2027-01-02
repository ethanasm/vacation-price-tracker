import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { Action, Hint, useSpoken } from '@/components/compare/parts';
import { problemText } from '@/components/compare/use-comparison';
import { Note } from '@/components/trip-detail/sheets';
import { T } from '@/components/trip-detail/text';
import type { TripSummary } from '@/lib/api/client';
import { useApiClient } from '@/lib/api/provider';
import { capacityText } from '@/lib/new-trip';
import { useTheme } from '@/lib/theme';
import { dateSpan } from '@/lib/trip-board';
import { usesPlace } from '@/lib/trips-list';

/**
 * The plan is full. Nothing is paused here: `onPause` pauses that trip in the same save as the
 * new one, so a save that fails leaves every trip as it was.
 */
export function Capacity({
  why,
  onPause,
  onClose,
}: {
  /** What the server said there is no room for. */
  why: string;
  /** Resolves to what went wrong, or null once it is done. */
  onPause: (trip: TripSummary) => Promise<string | null>;
  onClose: () => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const api = useApiClient();
  const trips = useQuery({
    queryKey: ['trips', 'places'],
    queryFn: async () => (await api.listTrips({ limit: 50 })).filter(usesPlace),
    staleTime: 0,
  });
  // Only for the wording: without it the trips can still be paused.
  const plan = useQuery({ queryKey: ['plan'], queryFn: () => api.getPlan() });
  const full = plan.data ? { trial: plan.data.state === 'trial', allowed: plan.data.trips_allowed } : null;
  const [pausing, setPausing] = React.useState<string | null>(null);
  const [failed, setFailed] = React.useState<string | null>(null);
  const here = React.useRef(true);
  React.useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const wrong = failed ?? (trips.error && !trips.data ? problemText(trips.error) : null);
  useSpoken(wrong);
  const pause = async (trip: TripSummary) => {
    if (pausing) return;
    setPausing(trip.id);
    setFailed(null);
    const problem = await onPause(trip);
    if (!here.current) return;
    setFailed(problem);
    setPausing(null);
  };
  return (
    <View testID="capacity">
      {trips.data ? (
        <Note>{capacityText(trips.data.length, full, why)}</Note>
      ) : wrong ? null : (
        <Note>Loading your active trips…</Note>
      )}
      {wrong ? (
        <T size={15} weight={700} c="stop" accessibilityLiveRegion="polite" style={styles.wrong}>
          {wrong}
        </T>
      ) : null}
      {wrong && !trips.data ? <Action quiet label="Try again" onPress={() => void trips.refetch()} /> : null}
      {trips.data?.map((trip) => (
        <Pressable
          key={trip.id}
          testID={`pause-${trip.id}`}
          accessibilityRole="button"
          accessibilityLabel={`Pause ${trip.name}`}
          accessibilityState={{ disabled: pausing !== null }}
          disabled={pausing !== null}
          onPress={() => void pause(trip)}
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
            {pausing === trip.id ? 'Pausing…' : 'Pause'}
          </T>
        </Pressable>
      ))}
      <View style={styles.keep}>
        <Action quiet label="Keep my trips" testID="keep-trips" disabled={pausing !== null} onPress={onClose} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrong: { marginBottom: 12 },
  trip: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, paddingVertical: 8, borderBottomWidth: 1 },
  grow: { flex: 1 },
  keep: { marginTop: 14 },
});
