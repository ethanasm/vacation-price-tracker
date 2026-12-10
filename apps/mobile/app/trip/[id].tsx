import React from 'react';
import {
  View,
  Text,
  ScrollView,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Animated,
  Platform,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '@/lib/api/provider';
import { useTheme, formatUsd } from '@/lib/theme';
import { StatusChip, PriceChart, GradientButton } from '@/components/aurora';
import { SettingsCog } from '@/components/aurora/settings-cog';
import { PairTotalHero } from '@/components/aurora/pair-total-hero';
import { PairVerdictCard } from '@/components/aurora/pair-verdict-card';
import { ChartViewSwitch } from '@/components/aurora/chart-view-switch';
import { FlightRow } from '@/components/aurora/flight-row';
import { HotelRow } from '@/components/aurora/hotel-row';
import {
  initialSelection,
  selectReducer,
  computeTripTotal,
  buildChartSeries,
  flightStableKey,
  hotelStableKey,
  flightDisplayLabel,
  parsePrice,
  availableChartViews,
  type ChartView,
  isAwaitingInitialFetch,
  initialFetchPollBudgetMs,
  type FlightOffer,
  type HotelOffer,
  type PriceSnapshot,
} from '@/lib/aurora';
import { computePairVerdict, latestRouteInsights, pairLabels, pairTrend } from '@/lib/pair-verdict';
import { offerSnapshot } from '@/lib/offer-snapshot';
import type { TripDetail, TripDetailResponse } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { pollRefreshStatus } from '@/lib/api/trip-refresh';

const MAX_VISIBLE = 4;

/** Whole nights between two ISO/`YYYY-MM-DD` dates (min 1 when a return exists). */
function nightsBetween(depart?: string | null, ret?: string | null): number {
  if (!depart || !ret) return 1;
  const a = Date.parse(depart);
  const b = Date.parse(ret);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 1;
  return Math.max(Math.round((b - a) / 86400000), 1);
}

function formatDateRange(depart?: string | null, ret?: string | null): string {
  const d = (depart ?? '').slice(5).replace('-', '/');
  const r = (ret ?? '').slice(5).replace('-', '/');
  return ret ? `${d}–${r}` : d;
}

export default function TripDetailScreen(): React.JSX.Element {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApiClient();
  const { tokens } = useTheme();
  const c = tokens.color;

  // Flipped when the initial-fetch status poll reports the PriceCheckWorkflow
  // failed — stops the fetching indicator and the snapshot poll (no snapshot
  // is ever saved on failure, so waiting further is pointless).
  const [initialFetchFailed, setInitialFetchFailed] = React.useState(false);

  const query = useQuery<TripDetailResponse>({
    queryKey: ['trip', id],
    queryFn: () => api.getTrip(id as string),
    enabled: Boolean(id),
    // A just-created trip has its initial price fetch running server-side
    // (creation starts a PriceCheckWorkflow) — poll until the snapshot lands.
    refetchInterval: (q) =>
      !initialFetchFailed &&
      q.state.data &&
      isAwaitingInitialFetch(q.state.data.trip, q.state.data.price_history ?? [])
        ? 3000
        : false,
  });

  // Manual refresh triggers a server-side price fetch (POST /v1/trips/{id}/refresh
  // starts a PriceCheckWorkflow), then polls refresh-status until the new snapshot
  // lands — a bare query.refetch() would only re-read the DB and change nothing.
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const abortedRef = React.useRef(false);
  // Reentrancy guard independent of the disabled-button state, in case a
  // second trigger (e.g. a future pull-to-refresh) is ever added.
  const refreshInFlightRef = React.useRef(false);
  React.useEffect(() => {
    abortedRef.current = false;
    return () => {
      abortedRef.current = true;
    };
  }, []);

  const { refetch } = query;
  const handleRefresh = React.useCallback(async () => {
    if (!id || refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    setIsRefreshing(true);
    try {
      const { refresh_group_id } = await api.refreshTrip(id);
      const outcome = await pollRefreshStatus(refresh_group_id, {
        getStatus: (gid) => api.getRefreshStatus(gid),
        isAborted: () => abortedRef.current,
      });
      // Re-check abort directly: the poll only observes it at its post-sleep
      // checkpoint, so an unmount during the final getStatus can still return
      // a settled outcome — don't pop a global Alert over another screen.
      if (outcome.kind === 'aborted' || abortedRef.current) return;
      if (outcome.kind === 'failed') {
        Alert.alert(
          'Price refresh failed',
          outcome.error ?? 'Please try again in a moment.',
        );
      } else {
        // completed — pick up the new snapshot; timeout/not_found — refetch
        // anyway so anything that landed late still shows.
        await refetch();
      }
    } catch (err) {
      if (!abortedRef.current) {
        Alert.alert(
          'Refresh failed',
          err instanceof ApiError ? err.detail : 'Please try again in a moment.',
        );
      }
    } finally {
      refreshInFlightRef.current = false;
      if (!abortedRef.current) setIsRefreshing(false);
    }
  }, [id, api, refetch]);

  // The initial PriceCheckWorkflow (started server-side by trip creation with
  // the deterministic id `price-check-<tripId>`) raises on fetch errors and
  // saves NO snapshot, so the 3s getTrip poll alone can never distinguish
  // "failed" from "still running" — the user would watch the fetching spinner
  // until the recency window lapsed. Mirror the web trip detail: poll the
  // refresh-status endpoint for that workflow id and surface a failure.
  const initialPollStartedRef = React.useRef(false);
  const tripData = query.data;
  React.useEffect(() => {
    if (initialPollStartedRef.current || !id || !tripData) return;
    if (!isAwaitingInitialFetch(tripData.trip, tripData.price_history ?? [])) return;
    initialPollStartedRef.current = true;
    void (async () => {
      const outcome = await pollRefreshStatus(`price-check-${id}`, {
        getStatus: (gid) => api.getRefreshStatus(gid),
        isAborted: () => abortedRef.current,
        maxPollMs: initialFetchPollBudgetMs(tripData.trip),
      });
      if (outcome.kind === 'aborted' || abortedRef.current) return;
      if (outcome.kind === 'failed') {
        setInitialFetchFailed(true);
        Alert.alert(
          'Price fetch failed',
          outcome.error ?? 'Please try again in a moment.',
        );
      } else if (outcome.kind === 'completed') {
        await refetch();
      }
      // timeout / not_found — stay quiet; the 3s snapshot poll keeps covering
      // late landings for the rest of the recency window.
    })();
  }, [id, tripData, api, refetch]);

  if (query.isLoading) {
    return (
      <SafeAreaView style={[styles.fill, styles.center, { backgroundColor: c.pageBg }]}>
        <ActivityIndicator color={c.primary} />
      </SafeAreaView>
    );
  }

  if (query.isError || !query.data) {
    return (
      <SafeAreaView style={[styles.fill, styles.center, { backgroundColor: c.pageBg }]}>
        <Text style={[styles.errorTitle, { color: c.textStrong, fontFamily: tokens.font[700] }]}>
          Couldn’t load this trip
        </Text>
        <View style={styles.retryWrap}>
          <GradientButton label="Try again" onPress={() => void query.refetch()} />
        </View>
      </SafeAreaView>
    );
  }

  const history = query.data.price_history ?? [];
  // Both lists come from one check: the newest that found every tracked side
  // (see offerSnapshot), so the picked pair's total was quoted together.
  const { trip } = query.data;
  const offersSnapshot = offerSnapshot(history, {
    trackFlights: trip.track_flights !== false,
    trackHotels: trip.hotel_prefs != null && trip.track_hotels !== false,
  });
  const flights = (offersSnapshot?.flight_offers ?? []) as FlightOffer[];
  const hotels = (offersSnapshot?.hotel_offers ?? []) as HotelOffer[];
  // Re-mount the interactive body (re-seeding the cheapest selection) whenever
  // the offer set changes — e.g. after a Refresh brings a fresh snapshot.
  const seedKey = `${flights.map((f) => f.id).join(',')}|${hotels.map((h) => h.id).join(',')}`;

  return (
    <TripDetailBody
      key={seedKey}
      trip={query.data.trip}
      history={history}
      flights={flights}
      hotels={hotels}
      onRefresh={() => void handleRefresh()}
      isRefreshing={isRefreshing}
      awaitingInitialFetch={!initialFetchFailed && isAwaitingInitialFetch(query.data.trip, history)}
    />
  );
}

function TripDetailBody({
  trip,
  history,
  flights,
  hotels,
  onRefresh,
  isRefreshing,
  awaitingInitialFetch = false,
}: {
  trip: TripDetail;
  history: PriceSnapshot[];
  flights: FlightOffer[];
  hotels: HotelOffer[];
  onRefresh: () => void;
  isRefreshing: boolean;
  awaitingInitialFetch?: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const { tokens } = useTheme();
  const c = tokens.color;

  const nights = nightsBetween(trip.depart_date, trip.return_date);
  const adults = trip.adults ?? 1;

  const [sel, dispatch] = React.useReducer(selectReducer, undefined, () =>
    initialSelection(flights, hotels),
  );

  const selectedFlight = flights.find((f) => f.id === sel.selectedFlightId) ?? null;
  const selectedHotel = hotels.find((h) => h.id === sel.selectedHotelId) ?? null;
  const flightPrice = selectedFlight ? parsePrice(selectedFlight.price) ?? 0 : 0;
  // A hotel offer's price is the whole stay; the per-night figure is derived.
  const hotelTotal = selectedHotel ? Math.round(parsePrice(selectedHotel.price) ?? 0) : 0;
  const hotelOfferPrices = hotels.flatMap((h) => {
    const price = parsePrice(h.price);
    return price === null ? [] : [price];
  });
  const cheapestHotelOffer = hotelOfferPrices.length > 0 ? Math.min(...hotelOfferPrices) : null;
  // What the pair verdict and chart views track (the web page's definitions).
  const trackFlights = trip.track_flights !== false;
  const trackHotels = trip.hotel_prefs != null && trip.track_hotels !== false;
  // Only tracked sides count, so the total always matches the hero's breakdown.
  const tripTotal = computeTripTotal(trackFlights ? selectedFlight : null, trackHotels ? selectedHotel : null);
  const selectedFlightKey = selectedFlight ? flightStableKey(selectedFlight) : null;
  const selectedHotelKey = selectedHotel ? hotelStableKey(selectedHotel) : null;
  const chartViews = availableChartViews({ trackFlights, trackHotels });
  const [requestedView, setRequestedView] = React.useState<ChartView>('total');
  const chartView: ChartView = chartViews.includes(requestedView) ? requestedView : chartViews[0];
  const chart = buildChartSeries(history, tripTotal, hotelTotal, {
    selectedFlightKey,
    selectedHotelKey,
    nowSelectedFlight: selectedFlight ? flightPrice : null,
    nowSelectedHotel: selectedHotel ? hotelTotal : null,
    nowCheapestHotel: cheapestHotelOffer,
    view: chartView,
  });
  const verdict = computePairVerdict(history, {
    selectedFlightKey,
    selectedHotelKey,
    trackFlights,
    trackHotels,
    now: new Date(),
  });
  const routeInsights = latestRouteInsights(history);
  // One set of pick names for the hero breakdown and the verdict card.
  const pair = pairLabels({
    trackFlights,
    trackHotels,
    flightLabel: selectedFlight ? flightDisplayLabel(selectedFlight) : null,
    hotelLabel: selectedHotel?.name ?? null,
  });

  const [showAllFlights, setShowAllFlights] = React.useState(false);
  const [showAllHotels, setShowAllHotels] = React.useState(false);
  const visibleFlights = showAllFlights ? flights : flights.slice(0, MAX_VISIBLE);
  const visibleHotels = showAllHotels ? hotels : hotels.slice(0, MAX_VISIBLE);

  const statusTone = trip.status === 'active' ? 'active' : 'paused';
  const route = `${trip.origin_airport} → ${trip.destination_code}`;

  // The pinned-header content (shared by both platforms — Android collapses it).
  const headerInner = (
    <>
      <View style={styles.breadcrumbRow}>
        <Pressable onPress={() => router.back()} accessibilityRole="button" style={styles.breadcrumbPress}>
          <Text style={[styles.breadcrumb, { color: c.textMuted, fontFamily: tokens.font[600] }]}>
            {`Your Trips  /  ${trip.name}`}
          </Text>
        </Pressable>
        <SettingsCog />
      </View>

      <View style={styles.titleRow}>
        <Text numberOfLines={1} style={[styles.title, { color: c.textStrong, fontFamily: tokens.font[800] }]}>
          {trip.name}
        </Text>
        <StatusChip tone={statusTone} label={trip.status === 'active' ? 'ACTIVE' : 'PAUSED'} />
      </View>

      <Text style={[styles.meta, { color: c.textBodyAlt, fontFamily: tokens.font[500] }]}>
        {`${route} · ${formatDateRange(trip.depart_date, trip.return_date)} · ${nights} night${nights === 1 ? '' : 's'} · ${adults} adult${adults === 1 ? '' : 's'}`}
      </Text>

      <View style={styles.actions}>
        <View style={styles.actionBtn}>
          <GradientButton
            label={isRefreshing ? 'Refreshing…' : 'Refresh'}
            loading={isRefreshing}
            onPress={onRefresh}
          />
        </View>
      </View>

      <View style={styles.heroWrap}>
        <PairTotalHero
          flight={flightPrice}
          hotel={hotelTotal}
          total={tripTotal}
          {...pair}
          trend={pairTrend(history, { selectedFlightKey, selectedHotelKey, trackFlights, trackHotels })}
        />
      </View>

      <PairVerdictCard
        verdict={verdict}
        insights={routeInsights}
        {...pair}
      />

      <View style={styles.chartWrap}>
        {chartViews.length > 1 ? (
          <View style={styles.chartSwitch}>
            <ChartViewSwitch views={chartViews} value={chartView} onChange={setRequestedView} />
          </View>
        ) : null}
        <PriceChart
          points={chart.points}
          nowLabel={chart.nowLabel}
          showHotel={trackHotels}
          view={chartView}
          routeInsights={routeInsights}
          selectedFlightLabel={selectedFlight ? flightDisplayLabel(selectedFlight) : null}
          selectedHotelLabel={selectedHotel?.name ?? null}
        />
      </View>
    </>
  );

  // The scrollable flight/hotel sections (shared by both platforms).
  const sections = (
    <>
      {flights.length > 0 ? (
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: c.textStrong, fontFamily: tokens.font[700] }]}>
            Flights
          </Text>
          {visibleFlights.map((fl) => (
            <FlightRow
              key={fl.id}
              offer={fl}
              nights={nights}
              selected={sel.selectedFlightId === fl.id}
              expanded={sel.expandedFlightId === fl.id}
              onPress={() => dispatch({ kind: 'flight', id: fl.id })}
            />
          ))}
          {flights.length > MAX_VISIBLE && !showAllFlights ? (
            <ShowMore count={flights.length - MAX_VISIBLE} onPress={() => setShowAllFlights(true)} />
          ) : null}
        </View>
      ) : null}

      {hotels.length > 0 ? (
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, { color: c.textStrong, fontFamily: tokens.font[700] }]}>
            Hotels
          </Text>
          {visibleHotels.map((ho) => (
            <HotelRow
              key={ho.id}
              offer={ho}
              nights={nights}
              selected={sel.selectedHotelId === ho.id}
              expanded={sel.expandedHotelId === ho.id}
              onPress={() => dispatch({ kind: 'hotel', id: ho.id })}
            />
          ))}
          {hotels.length > MAX_VISIBLE && !showAllHotels ? (
            <ShowMore count={hotels.length - MAX_VISIBLE} onPress={() => setShowAllHotels(true)} />
          ) : null}
        </View>
      ) : null}

      {flights.length === 0 && hotels.length === 0 ? (
        awaitingInitialFetch ? (
          <View style={styles.fetchingWrap} testID="initial-fetch-indicator">
            <ActivityIndicator color={c.primary} />
            <Text style={[styles.fetchingText, { color: c.textMuted, fontFamily: tokens.font[500] }]}>
              Fetching latest prices…
            </Text>
          </View>
        ) : (
          <Text style={[styles.empty, { color: c.textMuted, fontFamily: tokens.font[500] }]}>
            No price snapshots yet. Pull Refresh to fetch the latest offers.
          </Text>
        )
      ) : null}
    </>
  );

  // Android: a scroll-driven collapsing gradient app bar that surfaces the trip
  // total when the title region scrolls away. iOS keeps the Task-4 sticky region.
  if (Platform.OS === 'android') {
    return (
      <AndroidCollapsingDetail
        trip={trip}
        tripTotal={tripTotal}
        onBack={() => router.back()}
        headerInner={headerInner}
        sections={sections}
      />
    );
  }

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: c.pageBg }]} edges={['top']}>
      {/* Sticky top region — stays pinned while the lists scroll beneath. */}
      <View style={[styles.header, { backgroundColor: c.pageBg, borderBottomColor: c.hairline }]}>
        {headerInner}
      </View>

      <ScrollView contentContainerStyle={styles.scrollBody} showsVerticalScrollIndicator={false}>
        {sections}
      </ScrollView>
    </SafeAreaView>
  );
}

/**
 * Android Material collapsing detail: a gradient app bar pinned at top surfaces
 * the trip total + status once the (scrollable) title/stat region collapses
 * past a threshold. The full header scrolls with the content; a scroll-offset
 * `Animated.Value` cross-fades the compact total chip into the app bar.
 */
function AndroidCollapsingDetail({
  trip,
  tripTotal,
  onBack,
  headerInner,
  sections,
}: {
  trip: TripDetail;
  tripTotal: number;
  onBack: () => void;
  headerInner: React.ReactNode;
  sections: React.ReactNode;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  // useState (not useRef) so the lint rule doesn't flag a ref read during render;
  // the Animated.Value is created once and stays stable across renders.
  const [scrollY] = React.useState(() => new Animated.Value(0));

  // Surface the app-bar total once the header has scrolled most of the way out.
  const totalOpacity = scrollY.interpolate({
    inputRange: [120, 200],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: c.pageBg }]} edges={['top']}>
      <LinearGradient
        colors={tokens.gradient.totalCard}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.appBar}
      >
        <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel="Back" hitSlop={10}>
          <Text style={[styles.appBarBack, { fontFamily: tokens.font[700] }]}>←</Text>
        </Pressable>
        <Text numberOfLines={1} style={[styles.appBarTitle, { fontFamily: tokens.font[800] }]}>
          {trip.name}
        </Text>
        <Animated.View style={[styles.appBarTotal, { opacity: totalOpacity }]}>
          <Text style={[styles.appBarTotalLabel, { fontFamily: tokens.font[700] }]}>
            {trip.status === 'active' ? 'ACTIVE' : 'PAUSED'}
          </Text>
          <Text style={[styles.appBarTotalValue, { fontFamily: tokens.font[800] }]}>
            {formatUsd(tripTotal)}
          </Text>
        </Animated.View>
      </LinearGradient>

      <Animated.ScrollView
        contentContainerStyle={styles.scrollBody}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
          useNativeDriver: true,
        })}
      >
        <View style={styles.androidHeaderInner}>{headerInner}</View>
        {sections}
      </Animated.ScrollView>
    </SafeAreaView>
  );
}

function ShowMore({ count, onPress }: { count: number; onPress: () => void }): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={[styles.showMore, { borderColor: c.selectedBorder }]}
    >
      <Text style={{ color: c.primary, fontFamily: tokens.font[700], fontSize: 13 }}>
        {`Show ${count} more`}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center', padding: 24, gap: 14 },
  errorTitle: { fontSize: 17 },
  retryWrap: { minWidth: 160 },
  header: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 14,
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  breadcrumb: { fontSize: 12 },
  breadcrumbRow: { flexDirection: 'row', alignItems: 'center' },
  breadcrumbPress: { flex: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { flex: 1, fontSize: 24, letterSpacing: -0.5 },
  meta: { fontSize: 13 },
  actions: { flexDirection: 'row', gap: 10 },
  actionBtn: { flex: 1 },
  heroWrap: { marginTop: 2 },
  chartWrap: { marginTop: 4 },
  chartSwitch: { marginBottom: 8 },
  scrollBody: { padding: 16, paddingBottom: 40, gap: 20 },
  appBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    height: 56,
    elevation: 4,
  },
  appBarBack: { color: '#FFFFFF', fontSize: 22 },
  appBarTitle: { flex: 1, color: '#FFFFFF', fontSize: 18, letterSpacing: -0.3 },
  appBarTotal: { alignItems: 'flex-end' },
  appBarTotalLabel: { color: '#FFFFFF', fontSize: 9, letterSpacing: 0.5, opacity: 0.85 },
  appBarTotalValue: { color: '#FFFFFF', fontSize: 16, letterSpacing: -0.3 },
  androidHeaderInner: { gap: 10, marginBottom: 4 },
  section: { gap: 10 },
  sectionTitle: { fontSize: 16 },
  showMore: {
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: 'dashed',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  empty: { fontSize: 14, textAlign: 'center', paddingVertical: 30 },
  fetchingWrap: { alignItems: 'center', gap: 10, paddingVertical: 30 },
  fetchingText: { fontSize: 14, textAlign: 'center' },
});
