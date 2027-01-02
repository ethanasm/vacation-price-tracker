import React from 'react';
import { View, Text, StyleSheet, FlatList, RefreshControl, Platform, Alert } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Calendar, CircleAlert, Plane, Plus, RefreshCw, type LucideIcon } from '@/lib/icons';
import { AuroraCard, Button, Pictogram, SignBand, type PictogramTone } from '@/components/aurora';
import { SettingsCog } from '@/components/aurora/settings-cog';
import { TripCard } from '@/components/aurora/trip-card';
import { TripActionSheet } from '@/components/aurora/trip-action-sheet';
import { GlassSurface, useGlassEnabled } from '@/components/aurora/glass-surface';
import { InsightsFootnote, InsightsSection } from '@/components/aurora/insights-section';
import { NetworkError } from '@/lib/api/errors';
import { useApiClient } from '@/lib/api/provider';
import { pollRefreshStatus } from '@/lib/api/trip-refresh';
import { refreshErrorCopy } from '@/lib/limits';
import { useTheme } from '@/lib/theme';
import { tripsLayout } from '@/lib/layout/trips-layout';
import { verdictsByTrip } from '@/lib/insights';
import { INSIGHTS_KEY, invalidateTrip, refetchInsights } from '@/lib/trip-queries';
import type { TripSummary } from '@/lib/api/client';
import { useAuth } from '@/lib/auth';
import { useLargeText } from '@/lib/layout/text-size';
import { TripsHome } from '@/components/journeys/trips-screen';
import { PageWait } from '@/components/journeys/page-wait';
import { useTripsList } from '@/components/journeys/use-trips-list';
import { useFeatures } from '@/components/use-features';

/** Grey placeholder card shown while the trip list loads. */
function SkeletonCard(): React.JSX.Element {
  const { tokens } = useTheme();
  const block = (w: number | `${number}%`, h: number, mt = 0): React.JSX.Element => (
    <View
      style={{
        width: w,
        height: h,
        marginTop: mt,
        borderRadius: 4,
        backgroundColor: tokens.color.soft,
      }}
    />
  );
  return (
    <AuroraCard>
      <View style={styles.topRow}>
        {block('55%', 16)}
        {block(64, 18)}
      </View>
      {block('70%', 12, 8)}
    </AuroraCard>
  );
}

/** Centred empty / error panel (wf.css `.panel.empty`). */
function EmptyPanel({
  icon,
  tone,
  title,
  body,
  children,
}: {
  icon: LucideIcon;
  tone?: PictogramTone;
  title: string;
  body: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <AuroraCard style={styles.empty}>
      <Pictogram icon={icon} tone={tone} />
      <Text style={[styles.emptyTitle, { color: tokens.color.ink, fontFamily: tokens.font[800] }]}>{title}</Text>
      <Text style={[styles.emptyBody, { color: tokens.color.muted, fontFamily: tokens.font[500] }]}>{body}</Text>
      <View style={styles.emptyCta}>{children}</View>
    </AuroraCard>
  );
}

/** Release 1's list (`journeys_v2`), or this one. Neither until the server says which. */
export default function TripsScreen(): React.JSX.Element {
  const { ready, journeysV2 } = useFeatures();
  // Read while that is asked, so the list doesn't wait for both in turn.
  useTripsList(!ready);
  if (!ready) return <PageWait title="Trips" home />;
  return journeysV2 ? <TripsHome /> : <TripsList />;
}

function TripsList(): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const layout = tripsLayout(widthClass, useLargeText());
  const glass = useGlassEnabled();
  const router = useRouter();
  const api = useApiClient();
  const { multiCityTrips, compareWeeks } = useFeatures();
  const queryClient = useQueryClient();
  const { user, isLoading: signInLoading } = useAuth();
  const query = useQuery({
    queryKey: ['trips'],
    queryFn: () => api.listTrips(),
    // Asked before the saved sign-in has loaded, the server refuses.
    enabled: !signInLoading && user !== null,
  });

  const focused = React.useRef(false);
  useFocusEffect(
    React.useCallback(() => {
      focused.current = true;
      return () => {
        focused.current = false;
      };
    }, []),
  );

  const trips = query.data ?? [];
  const count = trips.length;
  const emptyList = query.data !== undefined && count === 0 && !query.isError;

  // Trip whose action sheet is open (null = closed). Lives here, not in the
  // sheet, so a rotation that changes the width class re-lays the sheet out
  // without closing it.
  const [actionTrip, setActionTrip] = React.useState<TripSummary | null>(null);

  // The same query as InsightsSection (shared cache): each card shows its trip's
  // verdict, and the section above the list is the summary across them. Both
  // refetch whenever the trips do (lib/trip-queries).
  const insights = useQuery({ queryKey: INSIGHTS_KEY, queryFn: () => api.getInsights(), enabled: count > 0 });
  const verdicts = verdictsByTrip(insights.data);

  const refreshMutation = useMutation({
    // Same poll loop as trip detail's Refresh button (lib/api/trip-refresh);
    // completed/timeout/not_found all fall through to the onSettled
    // invalidation so anything that landed late still shows.
    mutationFn: async (trip: TripSummary) => {
      const { refresh_group_id } = await api.refreshTrip(trip.id);
      return pollRefreshStatus(refresh_group_id, {
        getStatus: (gid) => api.getRefreshStatus(gid),
      });
    },
    onSuccess: (outcome) => {
      if (outcome.kind === 'failed') {
        Alert.alert('Price refresh failed', outcome.error ?? 'Please try again in a moment.');
      }
    },
    onError: (err) => {
      // Daily price check limit, per-trip cooldown, or refresh switched off:
      // say which. Anything else keeps the generic message.
      const specific = refreshErrorCopy(err);
      Alert.alert(specific?.title ?? 'Refresh failed', specific?.message ?? 'Could not refresh prices. Please try again.');
    },
    onSettled: (_data, _err, trip) => void invalidateTrip(queryClient, trip.id),
  });

  const statusMutation = useMutation({
    mutationFn: (trip: TripSummary) =>
      api.updateTripStatus(trip.id, trip.status === 'paused' ? 'active' : 'paused'),
    onSuccess: (_data, trip) => void invalidateTrip(queryClient, trip.id),
    onError: () => Alert.alert('Update failed', 'Could not update the trip. Please try again.'),
  });

  const deleteMutation = useMutation({
    mutationFn: (trip: TripSummary) => api.deleteTrip(trip.id),
    onSuccess: (_data, trip) => void invalidateTrip(queryClient, trip.id),
    onError: () => Alert.alert('Delete failed', 'Could not delete the trip. Please try again.'),
  });

  function confirmDelete(trip: TripSummary): void {
    setActionTrip(null);
    const message = `“${trip.name}” and all its price history will be permanently deleted.`;
    // RN-web has no Alert implementation — fall back to window.confirm so the
    // web export (the sandbox/e2e verification surface) can exercise delete.
    if (Platform.OS === 'web') {
      if (window.confirm(`Delete trip?\n\n${message}`)) deleteMutation.mutate(trip);
      return;
    }
    Alert.alert('Delete trip?', message, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => deleteMutation.mutate(trip) },
    ]);
  }

  const refreshControl = (
    <RefreshControl
      refreshing={query.isRefetching}
      onRefresh={() => {
        void query.refetch().then((result) => {
          // The retries take seconds: by now another screen may be open.
          if (!result.isError || !focused.current) return;
          const offline = result.error instanceof NetworkError;
          Alert.alert('Refresh failed', offline ? 'Check your connection and try again.' : 'Please try again in a moment.');
        });
        void refetchInsights(queryClient);
      }}
      tintColor={tokens.color.primary}
      colors={[tokens.color.primary]}
    />
  );

  const finder = (
    <Button
      label="Best Week Finder"
      icon={Calendar}
      variant="secondary"
      testID="best-week-finder"
      onPress={() => router.push('/trip/compare')}
    />
  );

  function renderBody(): React.JSX.Element {
    // Initial load: skeletons.
    if (query.isPending) {
      return (
        <View style={[styles.listContent, { paddingHorizontal: layout.gutter }]}>
          <SkeletonCard />
          <View style={{ height: 12 }} />
          <SkeletonCard />
          <View style={{ height: 12 }} />
          <SkeletonCard />
        </View>
      );
    }

    // Error with nothing to show: centred panel + Try again. A failed refresh keeps the list.
    if (query.isError && count === 0) {
      return (
        <View style={[styles.center, { paddingHorizontal: layout.gutter }]}>
          <EmptyPanel
            icon={CircleAlert}
            tone="stop"
            title="Couldn’t load your trips"
            body="Check your connection and try again."
          >
            <Button label="Try again" variant="secondary" icon={RefreshCw} onPress={() => void query.refetch()} />
          </EmptyPanel>
        </View>
      );
    }

    // Empty: centred panel + New trip.
    if (count === 0) {
      return (
        <View style={[styles.center, { paddingHorizontal: layout.gutter }]}>
          <EmptyPanel
            icon={Plane}
            title="No trips yet"
            body="Track a vacation’s flight and hotel prices to get started."
          >
            <Button label="New trip" icon={Plus} testID="new-trip-fab" onPress={() => router.push('/trip/new')} />
            {compareWeeks ? <View style={styles.finder}>{finder}</View> : null}
          </EmptyPanel>
        </View>
      );
    }

    return (
      <FlatList<TripSummary>
        testID="trips-list"
        style={styles.fill}
        data={trips}
        keyExtractor={(t) => t.id}
        ListHeaderComponent={
          <>
            {compareWeeks ? <View style={styles.finderRow}>{finder}</View> : null}
            <InsightsSection api={api} />
          </>
        }
        ListFooterComponent={
          verdicts.size > 0 ? (
            <View style={styles.footnote}>
              <InsightsFootnote />
            </View>
          ) : undefined
        }
        renderItem={({ item }) => (
          <TripCard
            trip={item}
            layout={layout.row}
            verdict={verdicts.get(item.id)}
            multiCity={multiCityTrips}
            onPress={() => router.push(`/trip/${item.id}`)}
            onLongPress={() => setActionTrip(item)}
            onActions={() => setActionTrip(item)}
          />
        )}
        ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
        contentContainerStyle={[styles.listContent, { paddingHorizontal: layout.gutter }]}
        showsVerticalScrollIndicator={false}
        refreshControl={refreshControl}
      />
    );
  }
  return (
    <View style={[styles.fill, { backgroundColor: tokens.color.bg }]}>
      {/* No count until the list has loaded: "0 tracked" would be wrong while it loads. */}
      <SignBand title="Your trips" subtitle={query.data ? `${count} tracked` : ' '} actions={<SettingsCog />} />

      <View style={[styles.fill, styles.body]}>{renderBody()}</View>

      {/*
        The labelled "New trip" button (wf.css `.fab`), both platforms. On iOS 26
        (Reduce Transparency off) it floats as interactive Liquid Glass: an ink
        outline on the surface-tinted glass, the tab bar's contrast pair. Elsewhere
        it is the solid primary button. The empty panel has its own New trip
        button, so there the floating one is left out.
      */}
      {emptyList ? null : (
        <View style={[styles.fab, { right: layout.gutter }]}>
          {glass ? (
            <GlassSurface interactive style={{ borderRadius: tokens.radius.control }}>
              <Button
                label="New trip"
                icon={Plus}
                variant="secondary"
                testID="new-trip-fab"
                onPress={() => router.push('/trip/new')}
              />
            </GlassSurface>
          ) : (
            <Button label="New trip" icon={Plus} testID="new-trip-fab" onPress={() => router.push('/trip/new')} />
          )}
        </View>
      )}

      <TripActionSheet
        trip={actionTrip}
        multiCity={multiCityTrips}
        onClose={() => setActionTrip(null)}
        onRefresh={(trip) => {
          setActionTrip(null);
          refreshMutation.mutate(trip);
        }}
        onToggleStatus={(trip) => {
          setActionTrip(null);
          statusMutation.mutate(trip);
        }}
        onEdit={(trip) => {
          setActionTrip(null);
          router.push(`/trip/${trip.id}/edit`);
        }}
        onDelete={confirmDelete}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { paddingTop: 16 },
  // Bottom room for the New trip button.
  listContent: { paddingBottom: 96 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  center: { flex: 1, justifyContent: 'center', paddingBottom: 72 },
  empty: { alignItems: 'center', gap: 10, paddingVertical: 40, paddingHorizontal: 16 },
  emptyTitle: { fontSize: 22, textAlign: 'center' },
  emptyBody: { fontSize: 15, lineHeight: 21, textAlign: 'center', maxWidth: 360 },
  emptyCta: { marginTop: 6 },
  finder: { marginTop: 10 },
  finderRow: { alignItems: 'flex-start', marginBottom: 12 },
  fab: { position: 'absolute', bottom: 16 },
  footnote: { marginTop: 12 },
});
