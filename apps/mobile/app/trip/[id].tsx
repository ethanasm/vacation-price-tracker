import React from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Animated,
  Platform,
  AccessibilityInfo,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ChevronDown,
  Clock,
  RefreshCw,
  RotateCw,
  TriangleAlert,
} from '@/lib/icons';
import { useApiClient } from '@/lib/api/provider';
import { useTheme, displayLineHeight, formatUsd } from '@/lib/theme';
import { MAX_TEXT_SCALE, useLargeText } from '@/lib/layout/text-size';
import { PAGE_GUTTER } from '@/lib/layout/page-gutter';
import type { WidthClass } from '@/lib/layout/width-class';
import { KeyboardScrollView } from '@/components/keyboard-scroll';
import type { PurchaseRequest, SideForSale } from '@/components/trip-detail/purchase-sheet';
import { TripBoard } from '@/components/trip-detail/trip-board';
import { Button } from '@/components/aurora/button';
import { Pictogram } from '@/components/aurora/pictogram';
import { StatusChip } from '@/components/aurora/status-chip';
import { OnSignProvider } from '@/components/aurora/sign-band';
import { PriceChart } from '@/components/aurora/price-chart';
import { alertPrices, type AlertPrefs } from '@/lib/alert-line';
import { alertPrice } from '@/lib/chart-scale';
import { offersNearby } from '@/lib/compare';
import { SettingsCog } from '@/components/aurora/settings-cog';
import { AlertLine } from '@/components/aurora/alert-line';
import { isRechecking, noPriceYet, ticketIds } from '@/lib/first-check';
import { FirstCheckPanel } from '@/components/aurora/first-check-panel';
import { PairSide, PairTotalHero } from '@/components/aurora/pair-total-hero';
import { PairVerdictCard } from '@/components/aurora/pair-verdict-card';
import { ChartViewSwitch } from '@/components/aurora/chart-view-switch';
import { FlightRow } from '@/components/aurora/flight-row';
import { HotelRow } from '@/components/aurora/hotel-row';
import {
  airlineName,
  initialSelection,
  computeTripTotal,
  buildChartSeries,
  flightStableKey,
  flightDisplayLabel,
  parsePrice,
  availableChartViews,
  type ChartView,
  isAwaitingInitialFetch,
  INITIAL_FETCH_WINDOW_MS,
  initialFetchPollBudgetMs,
  type FlightOffer,
  type HotelOffer,
  type PriceSnapshot,
} from '@/lib/aurora';
import { formatLocalShortDate, latestRouteInsights, pairLabels, pairTrend } from '@/lib/pair-verdict';
import {
  flightSeries,
  flightsLabel,
  anyFlightPicked,
  isPricing,
  pausedFlightsLine,
  routeChain,
  separatedLeg as findSeparatedLeg,
  shownBasisKey,
  CHECKING_PRICE,
  priceCovers,
  ticketTripTotal,
  withPick,
} from '@/lib/leg-board';
import { TRIP_QUESTIONS } from '@/lib/trip-chat';
import { FEATURES_KEY } from '@/lib/features';
import { useAuth } from '@/lib/auth';
import { PageWait } from '@/components/journeys/page-wait';
import { Notice, Page, PageTitle } from '@/components/journeys/parts';
import { useFeatures } from '@/components/use-features';
import { LegRows } from '@/components/aurora/leg-rows';
import { trackedSides, tripOffers } from '@/lib/offer-snapshot';
import { offerSelectionReducer, offerSetKey } from '@/lib/offer-selection';
import type { ExcludedOfferKind, Purchase, PurchaseKind, TripDetail, TripDetailResponse } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { pollRefreshStatus } from '@/lib/api/trip-refresh';
import { refreshErrorCopy } from '@/lib/limits';
import { OFFER_REMOVED_MESSAGE, REMOVED_NOTICE_MS, removedNoticePlacement } from '@/lib/removed-offers';
import {
  MARK_FAILED_TITLE,
  MARKED_MESSAGE,
  UNDO_FAILED_TITLE,
  UNDONE_MESSAGE,
  buildPurchaseBody,
  closesMarkSheet,
  everythingBookedLine,
  formatMoney,
  isUndoGone,
  markPrefill,
  markableSides,
  nothingLeftToTrack,
  orderedPurchases,
  paidTotal,
  purchaseMarkerLabel,
  type PurchaseForm,
} from '@/lib/purchases';
import { todayIso } from '@/lib/trip-form';
import {
  cheapestHotel,
  hasHotelStay,
  hotelCheckNote,
  missingHotelNote,
  pairLead,
  trackedHotel,
  withHotelPick,
  type PickedHotel,
} from '@/lib/hotel-pick';
import { sideRowCount, stayNights, tripFacts, tripLayout, type TripPanel } from '@/lib/trip-layout';
import { BOOK_COPY } from '@/lib/booking';
import { MarkBoughtButton, PurchaseRecord } from '@/components/aurora/purchase-record';
import { BookSheet } from '@/components/aurora/book-sheet';
import { MarkBoughtSheet, type MarkBoughtRequest } from '@/components/aurora/mark-bought-sheet';
import { alertChanged, invalidateTrip, invalidateTripLists, purchaseChanged, refreshTripDetail, storeTripDetail } from '@/lib/trip-queries';

const MAX_VISIBLE = 4;

export default function TripDetailScreen(): React.JSX.Element {
  const { id } = useLocalSearchParams<{ id: string }>();
  const api = useApiClient();
  const queryClient = useQueryClient();
  const router = useRouter();
  const { tokens } = useTheme();
  const c = tokens.color;

  // Flipped when the initial-fetch status poll reports that the PriceCheckWorkflow
  // failed or ended — stops the fetching indicator and the snapshot poll. A run
  // can end without saving a snapshot, so waiting further is pointless.
  const [initialFetchEnded, setInitialFetchEnded] = React.useState(false);
  // For the panel shown before the first price: when a check last started here,
  // and the tickets the last finished one was for.
  const [lastCheckAt, setLastCheckAt] = React.useState(0);
  const [checkedIds, setCheckedIds] = React.useState<string | null>(null);

  const features = useFeatures();
  const { user, isLoading: signInLoading } = useAuth();
  const query = useQuery<TripDetailResponse>({
    queryKey: ['trip', id],
    queryFn: () => api.getTrip(id as string),
    // Asked before the saved sign-in has loaded, the server refuses.
    enabled: Boolean(id) && !signInLoading && user !== null,
    // A just-created trip has its initial price fetch running server-side
    // (creation starts a PriceCheckWorkflow) — poll until the snapshot lands.
    // A changed pick reprices its ticket the same way, and a changed hotel
    // search its hotels; mobile has no SSE.
    refetchInterval: (q) =>
      (!initialFetchEnded &&
        q.state.data &&
        isAwaitingInitialFetch(q.state.data.trip, q.state.data.price_history ?? [])) ||
      q.state.data?.trip.hotel_check === 'checking' ||
      (features.multiCityTrips && q.state.data && isPricing(q.state.data.trip.tickets ?? []))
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

  // A new snapshot changes the home list and its insight card too, so the
  // lists refetch with the trip (awaited: the trip itself).
  const afterPriceCheck = React.useCallback(() => invalidateTrip(queryClient, id as string), [queryClient, id]);
  const unpriced = Boolean(query.data && noPriceYet(query.data.trip, query.data.price_history ?? []));
  const tripTickets = query.data ? ticketIds(query.data.trip) : null;
  const handleRefresh = React.useCallback(async () => {
    if (!id || refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    setIsRefreshing(true);
    try {
      const { refresh_group_id } = await api.refreshTrip(id);
      setLastCheckAt(Date.now());
      const outcome = await pollRefreshStatus(refresh_group_id, {
        getStatus: (gid) => api.getRefreshStatus(gid),
        isAborted: () => abortedRef.current,
        // With no price yet the page says a check is running, so wait for it to end.
        maxPollMs: unpriced ? INITIAL_FETCH_WINDOW_MS : undefined,
      });
      // Re-check abort directly: the poll only observes it at its post-sleep
      // checkpoint, so an unmount during the final getStatus can still return
      // a settled outcome — don't pop a global Alert over another screen.
      if (outcome.kind === 'aborted' || abortedRef.current) return;
      setCheckedIds(tripTickets);
      if (outcome.kind === 'failed') {
        Alert.alert(
          'Price refresh failed',
          outcome.error ?? 'Please try again in a moment.',
        );
      } else {
        // completed — pick up the new snapshot; timeout/not_found — refetch
        // anyway so anything that landed late still shows.
        await afterPriceCheck();
      }
    } catch (err) {
      if (!abortedRef.current) {
        // Daily price check limit, per-trip cooldown, or refresh switched off:
        // say which. Anything else keeps the server's detail.
        const specific = refreshErrorCopy(err);
        Alert.alert(
          specific?.title ?? 'Refresh failed',
          specific?.message ?? (err instanceof ApiError ? err.detail : 'Please try again in a moment.'),
        );
      }
    } finally {
      refreshInFlightRef.current = false;
      if (!abortedRef.current) setIsRefreshing(false);
    }
  }, [id, api, afterPriceCheck, unpriced, tripTickets]);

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
      setCheckedIds(ticketIds(tripData.trip));
      if (outcome.kind === 'failed') {
        setInitialFetchEnded(true);
        Alert.alert(
          'Price fetch failed',
          outcome.error ?? 'Please try again in a moment.',
        );
      } else if (outcome.kind === 'completed') {
        await afterPriceCheck();
        if (!abortedRef.current) setInitialFetchEnded(true);
      }
      // timeout / not_found — stay quiet; the 3s snapshot poll keeps covering
      // late landings for the rest of the recency window.
    })();
  }, [id, tripData, api, afterPriceCheck]);

  if (query.isLoading || signInLoading || !features.ready) return <PageWait />;

  // A failed re-read keeps the trip already on screen.
  if (!query.data) {
    if (features.tripDetailV2) {
      return (
        <Page testID="trip-failed">
          <PageTitle>Couldn’t load this trip</PageTitle>
          <Notice action={{ label: 'Try again', testID: 'retry-trip', onPress: () => void query.refetch() }}>
            Check your connection and try again.
          </Notice>
        </Page>
      );
    }
    return (
      <TripStatusScreen onBack={() => router.back()}>
        <View style={[styles.panel, styles.emptyBox, { backgroundColor: c.surface }]}>
          <Pictogram icon={TriangleAlert} tone="stop" />
          <Text accessibilityRole="header" style={[styles.errorTitle, { color: c.ink, fontFamily: tokens.font[800] }]}>
            Couldn’t load this trip
          </Text>
          <Text style={[styles.errorBody, { color: c.muted, fontFamily: tokens.font[500] }]}>
            Check your connection and try again.
          </Text>
          <Button label="Try again" variant="secondary" icon={RotateCw} onPress={() => void query.refetch()} />
        </View>
      </TripStatusScreen>
    );
  }

  const history = query.data.price_history ?? [];
  // Both lists come from one check (see offerSnapshot), so the picked pair's
  // total was quoted together.
  const { flights, hotels } = tripOffers(history, query.data.trip);

  // The body stays mounted when the offers change (a Refresh, removing an
  // offer): it carries the selection over itself (see offerSelectionReducer).
  return (
    <TripDetailBody
      trip={query.data.trip}
      history={history}
      flights={flights}
      hotels={hotels}
      onRefresh={() => void handleRefresh()}
      isRefreshing={isRefreshing}
      lastCheckAt={lastCheckAt}
      checkedIds={checkedIds}
      awaitingInitialFetch={!initialFetchEnded && isAwaitingInitialFetch(query.data.trip, history)}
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
  lastCheckAt,
  checkedIds,
  awaitingInitialFetch = false,
}: {
  trip: TripDetail;
  history: PriceSnapshot[];
  flights: FlightOffer[];
  hotels: HotelOffer[];
  onRefresh: () => void;
  isRefreshing: boolean;
  lastCheckAt: number;
  checkedIds: string | null;
  awaitingInitialFetch?: boolean;
}): React.JSX.Element {
  const router = useRouter();
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  const insets = useSafeAreaInsets();
  // Scroll offset for the collapsed bar (created once, stable).
  const [scrollY] = React.useState(() => new Animated.Value(0));
  // The bar takes touches only once it shows, so it never blocks the band's buttons.
  const [barShown, setBarShown] = React.useState(false);

  // Hotel prices divide by the stay (the hotel's own dates when set); a
  // one-way trip counts one night as before.
  const nights = stayNights(trip) ?? 1;

  const [sel, dispatch] = React.useReducer(offerSelectionReducer, undefined, () =>
    initialSelection(flights),
  );
  // When the listed offers change, keep the picked flight while it is listed
  // (matched on its stable key, wherever it now sits), else the cheapest. Adjusted during render (React's "storing
  // information from previous renders" pattern) so the screen never draws a
  // frame with a pick that is no longer listed.
  const offersKey = offerSetKey({ flights, hotels });
  const [seenOffers, setSeenOffers] = React.useState(() => ({ key: offersKey, flights, hotels }));
  if (seenOffers.key !== offersKey) {
    setSeenOffers({ key: offersKey, flights, hotels });
    dispatch({ kind: 'offers', before: seenOffers, after: { flights, hotels } });
  }

  // Remove a flight combination or hotel from the trip's tracking. The API
  // drops it from the trip's checks and reprices them; refetch the trip and
  // the selection carries over.
  const api = useApiClient();
  const queryClient = useQueryClient();
  // A brief inline confirmation under the offers after a remove (this
  // screen's Alerts are for failures). It clears itself after a few seconds;
  // another remove restarts the clock.
  const [removedNotice, setRemovedNotice] = React.useState<{ kind: ExcludedOfferKind; at: number } | null>(null);
  React.useEffect(() => {
    if (!removedNotice) return;
    const timer = setTimeout(() => setRemovedNotice(null), REMOVED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [removedNotice]);
  const removeOffer = useMutation({
    mutationFn: ({ kind, offerKey }: { kind: ExcludedOfferKind; offerKey: string }) =>
      api.excludeOffer(trip.id, kind, offerKey),
    onSuccess: async (_data, { kind }) => {
      setRemovedNotice({ kind, at: Date.now() });
      // Android reads the notice through its live region; iOS needs an announcement.
      if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(OFFER_REMOVED_MESSAGE);
      // Awaited so the action stays disabled until the shorter list lands.
      await invalidateTrip(queryClient, trip.id);
    },
    onError: (err) => {
      Alert.alert(
        'Failed to remove from tracking',
        err instanceof ApiError ? err.detail : 'Please try again in a moment.',
      );
    },
  });
  const onRemoveOffer = (kind: ExcludedOfferKind, offerKey: string | null | undefined) =>
    offerKey ? () => removeOffer.mutate({ kind, offerKey }) : undefined;

  // Mark a side as bought / undo it. Same shape as remove: an inline
  // confirmation, both queries invalidated, failures in an Alert.
  const [purchaseNotice, setPurchaseNotice] = React.useState<{ message: string; at: number } | null>(null);
  React.useEffect(() => {
    if (!purchaseNotice) return;
    const timer = setTimeout(() => setPurchaseNotice(null), REMOVED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [purchaseNotice]);
  const refetchPurchases = () => purchaseChanged(queryClient, trip.id);
  const confirmPurchaseChange = async (message: string) => {
    setPurchaseNotice({ message, at: Date.now() });
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message);
    await refetchPurchases();
  };
  const [bookKind, setBookKind] = React.useState<PurchaseKind | null>(null);
  const [markRequest, setMarkRequest] = React.useState<(MarkBoughtRequest & { offerKey: string | null }) | null>(null);
  const markBought = useMutation({
    mutationFn: ({ kind, form, offerKey }: { kind: PurchaseKind; form: PurchaseForm; offerKey: string | null }) =>
      api.markBought(trip.id, buildPurchaseBody(kind, form, offerKey)),
    onSuccess: async (_data, { kind }) => {
      setMarkRequest(null);
      await confirmPurchaseChange(MARKED_MESSAGE[kind]);
    },
    onError: (err) => {
      Alert.alert(MARK_FAILED_TITLE, err instanceof ApiError ? err.detail : 'Please try again in a moment.');
      // 409/422: the trip changed elsewhere (already bought, side not
      // tracked), so a retry can't succeed: close and show the trip as it is.
      // Other failures keep the sheet open to retry.
      if (closesMarkSheet(err)) {
        setMarkRequest(null);
        void refetchPurchases();
      }
    },
  });
  const [purchaseRequest, setPurchaseRequest] = React.useState<PurchaseRequest | null>(null);
  /** The trip as the server has it now, for the purchase sheet. Null when it can't be read. */
  const reloadTrip = async (): Promise<TripDetail | null> => {
    await refetchPurchases();
    const read = queryClient.getQueryState<TripDetailResponse>(['trip', trip.id]);
    return read?.status === 'success' && !read.isInvalidated ? (read.data?.trip ?? null) : null;
  };
  const undoPurchase = useMutation({
    mutationFn: (purchase: Purchase) => api.undoPurchase(trip.id, purchase.id),
    onSuccess: (_data, purchase) => confirmPurchaseChange(UNDONE_MESSAGE[purchase.kind]),
    onError: (err) => {
      // 404: already undone elsewhere. Nothing to confirm; just catch up.
      if (isUndoGone(err)) {
        void refetchPurchases();
        return;
      }
      Alert.alert(UNDO_FAILED_TITLE, err instanceof ApiError ? err.detail : 'Please try again in a moment.');
    },
  });

  const selectedFlight = flights.find((f) => f.id === sel.selectedFlightId) ?? null;
  // The saved hotel, or the cheapest while none is picked. A tap shows at once
  // (withHotelPick); the server's answer replaces it.
  const pickedHotel = trip.picked_hotel ?? null;
  const selectedHotel = trackedHotel(hotels, pickedHotel);
  const hotelPick = useMutation({
    mutationFn: (pick: PickedHotel | null) => api.pickHotel(trip.id, pick?.key ?? null),
    onMutate: (pick) => storeTripDetail(queryClient, trip.id, withHotelPick({ trip, price_history: history }, pick)),
    onSuccess: (data) => {
      void invalidateTripLists(queryClient);
      return storeTripDetail(queryClient, trip.id, data);
    },
    onError: (err) => {
      Alert.alert('Couldn’t save that', err instanceof ApiError ? err.detail : 'Please try again in a moment.');
      // The save may have gone through without its answer: read what the server
      // has, and count as saving until then, so no old estimate shows beside it.
      return refreshTripDetail(queryClient, trip.id);
    },
  });
  const saveAlert = async (prefs: AlertPrefs): Promise<boolean> => {
    try {
      await api.updateTrip(trip.id, { notification_prefs: prefs });
    } catch (err) {
      Alert.alert('Couldn’t save that', err instanceof ApiError ? err.detail : 'Please try again in a moment.');
      return false;
    }
    await alertChanged(queryClient, trip.id);
    return true;
  };
  const pickHotel = (hotel: HotelOffer) => {
    if (hotel.stable_key) hotelPick.mutate({ key: hotel.stable_key, name: hotel.name });
  };
  // One row per flight, with a saved pick, when the flag is on and the server
  // priced this trip by ticket. Otherwise the screen is the combinations list.
  const largeText = useLargeText();
  const features = useFeatures();
  const [legsRefused, setLegsRefused] = React.useState(false);
  const ticketBasisKey =
    features.multiCityTrips && !legsRefused && trackedSides(trip).trackFlights ? (trip.flight_basis_key ?? null) : null;
  const onTicketPath = ticketBasisKey !== null;
  // The flights the verdict and chart describe (see shownBasisKey). Adjusted during render.
  const pricingNow = onTicketPath && isPricing(trip.tickets ?? []);
  const [settledBasisKey, setSettledBasisKey] = React.useState<string | null>(null);
  if (!pricingNow && settledBasisKey !== ticketBasisKey) setSettledBasisKey(ticketBasisKey);
  const seriesKey = shownBasisKey(history, ticketBasisKey, settledBasisKey, pricingNow);
  // A new pick with no fare listed for it yet: the last total stays, muted, until its check lands.
  const priceUpdating = pricingNow && (trip.tickets ?? []).some((t) => t.status === 'pricing' && t.price == null);
  // The tickets' prices summed: the flight side the hero, verdict and chart use.
  const ticketFlightPrice = onTicketPath ? parsePrice(trip.current_flight_price) : null;
  const legChange = useMutation({
    mutationFn: (change: { legId: string; key?: string | null; separate?: boolean }) =>
      change.separate === undefined
        ? api.pickFlight(trip.id, change.legId, change.key ?? null)
        : api.setLegGrouping(trip.id, change.legId, change.separate),
    onSuccess: (data) => {
      void invalidateTripLists(queryClient);
      return storeTripDetail(queryClient, trip.id, data);
    },
    onError: (err) => {
      // The save may have gone through without its answer: read what the server has.
      void refreshTripDetail(queryClient, trip.id);
      if (err instanceof ApiError && err.status === 409) {
        // Picking was turned off: fall back to the combinations list at once.
        setLegsRefused(true);
        void queryClient.invalidateQueries({ queryKey: FEATURES_KEY });
      }
      Alert.alert('Couldn’t save that', err instanceof ApiError ? err.detail : 'Please try again in a moment.');
    },
  });
  // The flights drawn beside the tracked ones. Only the trip's own answer changes, so a failure is just said.
  const compareChange = useMutation({
    mutationFn: ({ call }: { what: string; call: () => Promise<TripDetailResponse> }) => call(),
    onSuccess: (data) => {
      void invalidateTripLists(queryClient);
      return storeTripDetail(queryClient, trip.id, data);
    },
    onError: (err) => {
      void refreshTripDetail(queryClient, trip.id);
      Alert.alert('Couldn’t save that', err instanceof ApiError ? err.detail : 'Please try again in a moment.');
    },
  });
  const changeCompared = (what: string, call: () => Promise<TripDetailResponse>) =>
    compareChange.mutateAsync({ what, call }).then(
      () => true,
      () => false,
    );
  const loadCompared = React.useCallback(
    (chosen: Record<string, string>) => api.comparedOptions(trip.id, chosen),
    [api, trip.id],
  );
  const busyLegId = legChange.isPending ? (legChange.variables?.legId ?? null) : null;
  // The rows show the pick being saved over whatever the server last said.
  const saving = legChange.isPending ? legChange.variables : undefined;
  const savingPick = saving !== undefined && saving.separate === undefined;
  const rowsTrip = savingPick ? withPick(trip, saving.legId, saving.key ?? null) : trip;
  // From the tap until the new flights' prices are in. Every panel says so together, and
  // changes once more when they land.
  const checking = legChange.isPending || pricingNow;
  // Until the server answers, or with no fare known, the price shown is the last pick's.
  const lastPicksPrice = savingPick || priceUpdating;

  const flightPrice = onTicketPath
    ? (ticketFlightPrice ?? 0)
    : selectedFlight
      ? (parsePrice(selectedFlight.price) ?? 0)
      : 0;
  // A hotel offer's price is the whole stay; the per-night figure is derived.
  const hotelPrice = selectedHotel ? parsePrice(selectedHotel.price) : null;
  const hotelTotal = hotelPrice ?? 0;
  // What the pair verdict and chart views track (the web page's definitions).
  const { trackFlights, trackHotels } = trackedSides(trip);
  const hotelNote = trackHotels
    ? (hotelCheckNote(trip.hotel_check) ?? missingHotelNote(hotels, pickedHotel))
    : null;
  // Only tracked sides count, so the total always matches the hero's breakdown.
  const ticketTotal = onTicketPath ? ticketTripTotal(ticketFlightPrice, hasHotelStay(trip) ? hotelPrice : hotelTotal, { trackFlights, trackHotels }) : null;
  // No total when a tracked side has no price, nor without the picked hotel's.
  const hotelPriceMissing = trackHotels && hasHotelStay(trip) && hotelPrice === null;
  const totalMissing = (onTicketPath && ticketTotal === null) || hotelPriceMissing || hotelNote !== null;
  const tripTotal = onTicketPath
    ? (ticketTotal ?? 0)
    : computeTripTotal(trackFlights ? selectedFlight : null, trackHotels ? selectedHotel : null);
  // The combinations selection does not apply to tickets: legs carry their picks.
  const selectedFlightKey = !onTicketPath && selectedFlight ? flightStableKey(selectedFlight) : null;
  const chartViews = availableChartViews({ trackFlights, trackHotels });
  const [requestedView, setRequestedView] = React.useState<ChartView>('total');
  const chartView: ChartView = chartViews.includes(requestedView) ? requestedView : chartViews[0];
  // On the ticket path the chart starts again with the current flights.
  const chartHistory = seriesKey ? flightSeries(history, seriesKey) : history;
  // One side alone is not a total to plot.
  const flightNow = onTicketPath ? ticketFlightPrice : selectedFlight ? flightPrice : null;
  const oneSideNow = trackFlights && trackHotels && (!flightNow || !hotelTotal);
  const checksShownLine = pricingNow && !legChange.isPending && seriesKey === ticketBasisKey;
  const chart = buildChartSeries(chartHistory, totalMissing || oneSideNow ? null : tripTotal, selectedHotel ? hotelTotal : null, {
    bothSides: trackFlights && trackHotels,
    selectedFlightKey,
    nowSelectedFlight: flightNow,
    view: chartView,
    // Today keeps its place on the new flights' line. The last pick's line has no use for one.
    checking: checksShownLine,
    nowIsLastPicks: checksShownLine && priceUpdating,
  });
  // Google's flight-route band is about flights: hidden once they aren't tracked.
  const routeInsights = latestRouteInsights(history, { trackFlights });
  // One set of pick names for the hero breakdown and the verdict card.
  // On the ticket path the legs carry the flights: "Lufthansa LH459 + Austrian OS73".
  const pickedFlights = onTicketPath
    ? flightsLabel(rowsTrip.legs ?? [], airlineName)
    : selectedFlight
      ? (flightDisplayLabel(selectedFlight) ?? null)
      : null;
  // The line follows these flights only once each is picked and the new pick is priced;
  // until then it is each day's cheapest, whichever flights those were.
  const chartFlights =
    !onTicketPath || (!saving && seriesKey === ticketBasisKey && (rowsTrip.legs ?? []).every((leg) => leg.picked_key))
      ? pickedFlights
      : null;
  const pair = pairLabels({
    trackFlights,
    trackHotels,
    flightLabel: pickedFlights,
    hotelLabel: selectedHotel?.name ?? pickedHotel?.name ?? null,
  });

  // Bought or never-tracked sides have no list; everything below reads these.
  const purchases = orderedPurchases(trip.purchases);
  const nothingLeft = nothingLeftToTrack(trip);
  const listedFlights = trackFlights && !nothingLeft && !onTicketPath ? flights : [];
  const showLegs = onTicketPath && !nothingLeft && (trip.legs ?? []).length > 0;
  const listedHotels = trackHotels && !nothingLeft ? hotels : [];
  // The sellers are asked for the flights and hotel the server has, so not while a pick is being saved or priced.
  const canBook = (kind: PurchaseKind) => (kind === 'flight' ? !checking : !hotelPick.isPending);
  const hasBook = (kind: PurchaseKind) => (kind === 'flight' ? ticketFlightPrice !== null : selectedHotel !== null);
  // The hero's pick and its label; with no pick, the hero's figure for that side.
  const sideForSale = (kind: PurchaseKind): SideForSale =>
    kind === 'flight'
      ? {
          name: pickedFlights,
          price: selectedFlight?.price ?? (lastPicksPrice ? null : flightPrice),
          offerKey: selectedFlight?.stable_key ?? null,
        }
      : {
          name: selectedHotel?.name ?? null,
          price: selectedHotel?.price ?? hotelTotal,
          offerKey: selectedHotel?.stable_key ?? null,
        };
  // From that, or with what the sellers just opened ask.
  const openMark = (kind: PurchaseKind, paid?: number) => {
    const { name, price, offerKey } = sideForSale(kind);
    setMarkRequest({ kind, initial: markPrefill(name, paid ?? price, todayIso()), offerKey });
  };

  const [showAllFlights, setShowAllFlights] = React.useState(false);
  const [showAllHotels, setShowAllHotels] = React.useState(false);
  // In the combinations list a flight counts as picked once it isn't the cheapest, the default.
  // On the ticket path, picking any leg pins that flight so the total is no longer the cheapest flights.
  const flightsPicked = onTicketPath
    ? anyFlightPicked(rowsTrip.legs ?? [])
    : selectedFlight !== null && selectedFlight.id !== initialSelection(flights).selectedFlightId;
  const visibleFlights = showAllFlights ? listedFlights : listedFlights.slice(0, MAX_VISIBLE);
  const visibleHotels = showAllHotels ? listedHotels : listedHotels.slice(0, MAX_VISIBLE);

  const markable = markableSides({ trackFlights, trackHotels }, purchases);
  const purchaseFor = (kind: PurchaseKind) => purchases.find((p) => p.kind === kind) ?? null;
  const layout = tripLayout({
    widthClass,
    nothingLeft,
    sideRows: sideRowCount(trip),
  });
  const gutter = PAGE_GUTTER[widthClass];

  const purchaseNoticeLine = purchaseNotice ? (
    <Text
      testID="purchase-notice"
      accessibilityLiveRegion="polite"
      style={[styles.notice, { color: c.muted, fontFamily: tokens.font[600] }]}
    >
      {purchaseNotice.message}
    </Text>
  ) : null;

  // No offers on either side (a new trip, or a check that found nothing): the
  // total is unknown, not $0.
  const noPrices = flights.length === 0 && hotels.length === 0;

  // Flight prices paused (Multi-city turned off): the hero is the hotel alone
  // and the Flights section says so, whichever flight UI would show.
  const flightsPaused = trip.flights_paused === true && trackFlights && !nothingLeft;
  const heroTotal = flightsPaused
    ? trackHotels && selectedHotel
      ? hotelTotal
      : null
    : noPrices || totalMissing
      ? null
      : tripTotal;
  const pausedLine = pausedFlightsLine(trip);

  // After "Book this flight separately": the new price beside the old, with the way back.
  const separatedLeg = findSeparatedLeg(trip.legs ?? [], trip.tickets ?? []);
  const splitNote =
    onTicketPath && trip.separated_from_price != null && ticketFlightPrice != null && separatedLeg ? (
      <View testID="split-note" style={styles.splitNote}>
        <Text style={[styles.flex, styles.seriesNote, { color: c.muted, fontFamily: tokens.font[600] }]}>
          {`Booked separately: ${formatMoney(ticketFlightPrice)}. Together it was ${formatMoney(trip.separated_from_price)}.`}
        </Text>
        <Pressable
          accessibilityRole="button"
          disabled={busyLegId !== null}
          onPress={() => legChange.mutate({ legId: separatedLeg.id, separate: false })}
          hitSlop={8}
        >
          <Text style={[styles.undoLink, { color: c.ink, fontFamily: tokens.font[800] }]}>Undo</Text>
        </Pressable>
      </View>
    ) : null;

  // Pick: the pair total, or once everything is booked what was paid.
  const pickPanel = nothingLeft ? (
    <Panel>
      <View testID="all-booked" accessible accessibilityLabel={everythingBookedLine(purchases)}>
        <Text style={[styles.pickLabel, { color: c.ink, fontFamily: tokens.font[700] }]}>Everything’s booked</Text>
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          style={[
            styles.bookedPrice,
            {
              color: c.ink,
              fontFamily: tokens.font[900],
              fontSize: tokens.type.priceDisplay.byWidth?.[widthClass] ?? tokens.type.priceDisplay.fontSize,
            },
          ]}
        >
          {formatMoney(paidTotal(purchases))}
        </Text>
        <Text style={[styles.pickLabel, { color: c.muted, fontFamily: tokens.font[700] }]}>
          paid in total. Nothing left to track on this trip.
        </Text>
      </View>
    </Panel>
  ) : (
    <Panel centered={layout.pickBesideVerdict}>
      <PairTotalHero
        total={heroTotal}
        label={
          flightsPaused
            ? 'Hotel only'
            : pairLead({
                flights: trackFlights ? flightsPicked : null,
                hotel: trackHotels ? pickedHotel !== null : null,
              })
        }
        waiting={awaitingInitialFetch && noPrices}
        checking={checking || trip.hotel_check === 'checking'}
        lastPicksPrice={lastPicksPrice}
        trend={pairTrend(history, {
          selectedFlightKey,
          trackFlights,
          trackHotels,
          flightBasisKey: ticketBasisKey,
        })}
      />
      {trackFlights && !flightsPaused ? (
        <Text testID="price-covers" style={[styles.priceCovers, { color: c.muted, fontFamily: tokens.font[600] }]}>
          {priceCovers(trip.flight_prefs?.cabin, trip.adults)}
        </Text>
      ) : null}
      {hotelNote ? (
        <Text
          testID="hotel-missing"
          accessibilityLiveRegion="polite"
          style={[styles.priceCovers, { color: c.muted, fontFamily: tokens.font[600] }]}
        >
          {hotelNote}
        </Text>
      ) : null}
      {splitNote}
      {trip.status !== 'expired' ? (
        <AlertLine
          trip={trip}
          prices={
            lastPicksPrice || flightsPaused
              ? { total: null, flight: null, hotel: selectedHotel ? hotelTotal : null }
              : alertPrices(
                  { total: heroTotal, flight: flightNow, hotel: selectedHotel ? hotelTotal : null },
                  { trackFlights, trackHotels },
                )
          }
          onSave={saveAlert}
        />
      ) : null}
    </Panel>
  );

  // The verdict is about the trip's saved picks. In the combinations list a pick is
  // only looked at, never saved, so the verdict stays about the cheapest.
  const verdictNames = onTicketPath || !flightsPicked ? pair : { flightLabel: null, hotelLabel: null };
  const verdictPanel = (
    <PairVerdictCard
      verdict={trip.verdict ?? null}
      updating={checking}
      {...verdictNames}
      asks={[
        ...TRIP_QUESTIONS.map((question) => ({
          label: question as string,
          onPress: () => router.push({ pathname: '/trip/[id]/chat', params: { id: trip.id, q: question } }),
        })),
        { label: 'Ask something else', onPress: () => router.push(`/trip/${trip.id}/chat`) },
      ]}
    />
  );

  // One row per side: its purchase record, or the tracked pick with its mark button.
  const sideRows = (['flight', 'hotel'] as const).flatMap((kind) => {
    const bought = purchaseFor(kind);
    if (bought) {
      return [
        <PurchaseRecord
          key={kind}
          purchase={bought}
          onUndo={() => undoPurchase.mutate(bought)}
          undoing={undoPurchase.isPending}
        />,
      ];
    }
    const label = kind === 'flight' ? pair.flightLabel : pair.hotelLabel;
    if (label === null) return [];
    return [
      <PairSide
        key={kind}
        kind={kind}
        checking={kind === 'flight' && lastPicksPrice}
        price={
          kind === 'flight'
            ? onTicketPath
              ? ticketFlightPrice
              : selectedFlight
                ? flightPrice
                : null
            : selectedHotel
              ? hotelTotal
              : null
        }
        label={label}
        action={
          markable.includes(kind) ? (
            <View style={styles.sideActions}>
              {/* Kept in place, but off, while a pick is checked: the screen doesn't jump. */}
              {hasBook(kind) ? (
                <Button
                  label={BOOK_COPY[kind].button}
                  testID={`book-${kind}`}
                  disabled={!canBook(kind)}
                  onPress={() => setBookKind(kind)}
                />
              ) : null}
              <MarkBoughtButton kind={kind} onPress={() => openMark(kind)} disabled={markBought.isPending} />
            </View>
          ) : undefined
        }
      />,
    ];
  });
  const sidesPanel = layout.panels.includes('sides') ? (
    <View style={[styles.sides, { backgroundColor: c.surface, borderRadius: tokens.radius.panel }]}>
      <View style={layout.sidesColumns === 2 ? styles.row : null}>
        {sideRows.map((row, i) => (
          <View
            key={i}
            style={[
              styles.side,
              layout.sidesColumns === 2 ? styles.flex : null,
              i > 0
                ? layout.sidesColumns === 2
                  ? { borderLeftWidth: 2, borderLeftColor: c.bg }
                  : { borderTopWidth: 2, borderTopColor: c.bg }
                : null,
            ]}
          >
            {row}
          </View>
        ))}
      </View>
      {purchaseNoticeLine ? <View style={styles.sideNotice}>{purchaseNoticeLine}</View> : null}
    </View>
  ) : purchaseNoticeLine;

  const chartPanel = (
    <Panel>
      <View style={styles.chartHead}>
        <Text accessibilityRole="header" style={[styles.h2, largeText ? styles.grow : styles.flex, { color: c.ink, fontFamily: tokens.font[800] }]}>
          Price history
        </Text>
        {chartViews.length > 1 ? (
          <ChartViewSwitch views={chartViews} value={chartView} onChange={setRequestedView} />
        ) : null}
      </View>
      {onTicketPath && (checking || trip.flight_series_since) ? (
        <Text testID="series-note" style={[styles.seriesNote, { color: c.muted, fontFamily: tokens.font[600] }]}>
          {checking ? CHECKING_PRICE : `Tracking these flights since ${formatLocalShortDate(trip.flight_series_since)}`}
        </Text>
      ) : null}
      {chart.points.some((point) => !point.empty) ? (
        <View style={styles.chartBody}>
          <PriceChart
            points={chart.points}
            nowLabel={lastPicksPrice && chartView !== 'hotel' ? null : chart.nowLabel}
            showHotel={trackHotels}
            view={chartView}
            routeInsights={routeInsights}
            selectedFlightLabel={chartFlights}
            hotelLabel={pickedHotel ? (selectedHotel?.name ?? (pickedHotel.name || 'Your hotel')) : undefined}
            alert={alertPrice(trip, chartView, { trackFlights, trackHotels })}
            markers={purchases.map((p) => ({ kind: p.kind, day: p.purchased_on, label: purchaseMarkerLabel(p) }))}
            height={widthClass === 'compact' ? 200 : 240}
          />
        </View>
      ) : (
        <View style={styles.emptyBox}>
          <Pictogram icon={Clock} tone="mute" />
          <Text style={[styles.emptyText, { color: c.muted, fontFamily: tokens.font[600] }]}>
            {checking ? 'Their first price goes here' : 'No price history yet'}
          </Text>
        </View>
      )}
    </Panel>
  );

  const noticeKind = removedNoticePlacement(removedNotice?.kind ?? null, {
    flights: listedFlights.length,
    hotels: listedHotels.length,
  });
  const removedNoticeLine = (
    <Text
      testID="offer-removed-notice"
      accessibilityLiveRegion="polite"
      style={[styles.notice, styles.centerText, { color: c.muted, fontFamily: tokens.font[600] }]}
    >
      {OFFER_REMOVED_MESSAGE}
    </Text>
  );
  const sectionHead = (title: string, count: number) => (
    <View style={styles.sectionHead}>
      <Text accessibilityRole="header" style={[styles.h2, { color: c.ink, fontFamily: tokens.font[800] }]}>
        {title}
      </Text>
      <Text style={[styles.count, { color: c.muted, fontFamily: tokens.font[600] }]}>{`${count} tracked`}</Text>
    </View>
  );

  // The Flights and Hotels lists, each with "Show n more", or the fetching /
  // no-prices line while neither has offers.
  const offersPanel = (
    <Panel>
      {flightsPaused ? (
        <View style={styles.section} testID="flights-paused">
          <View style={styles.sectionHead}>
            <Text accessibilityRole="header" style={[styles.h2, { color: c.ink, fontFamily: tokens.font[800] }]}>
              Flights
            </Text>
          </View>
          <Text style={[styles.pausedTitle, { color: c.ink, fontFamily: tokens.font[700] }]}>{pausedLine.title}</Text>
          {pausedLine.detail ? (
            <Text style={[styles.seriesNote, { color: c.muted, fontFamily: tokens.font[600] }]}>{pausedLine.detail}</Text>
          ) : null}
        </View>
      ) : null}
      {showLegs && !flightsPaused ? (
        <View style={styles.section}>
          <View style={styles.sectionHead}>
            <Text accessibilityRole="header" style={[styles.h2, { color: c.ink, fontFamily: tokens.font[800] }]}>
              Flights
            </Text>
          </View>
          <LegRows
            trip={rowsTrip}
            busyLegId={busyLegId}
            onPick={(legId, key) => legChange.mutate({ legId, key })}
            onGrouping={(legId, separate) => legChange.mutate({ legId, separate })}
            onRetry={onRefresh}
          />
        </View>
      ) : null}
      {listedFlights.length > 0 && !flightsPaused ? (
        <View style={styles.section}>
          {sectionHead('Flights', listedFlights.length)}
          {visibleFlights.map((fl) => (
            <FlightRow
              key={fl.id}
              offer={fl}
              nights={nights}
              selected={sel.selectedFlightId === fl.id}
              expanded={sel.expandedFlightId === fl.id}
              onPress={() => dispatch({ kind: 'flight', id: fl.id })}
              onRemove={onRemoveOffer('flight', fl.stable_key)}
              removing={removeOffer.isPending}
            />
          ))}
          {listedFlights.length > MAX_VISIBLE && !showAllFlights ? (
            <ShowMore count={listedFlights.length - MAX_VISIBLE} onPress={() => setShowAllFlights(true)} />
          ) : null}
          {noticeKind === 'flight' ? removedNoticeLine : null}
        </View>
      ) : null}

      {trackHotels && !nothingLeft && (listedHotels.length > 0 || !awaitingInitialFetch) ? (
        <View style={[styles.section, listedFlights.length > 0 || showLegs || flightsPaused ? styles.sectionNext : null]}>
          {sectionHead('Hotels', listedHotels.length)}
          {listedHotels.length > 0 ? (
            <>
              {visibleHotels.map((ho) => (
                <HotelRow
                  key={ho.id}
                  offer={ho}
                  nights={nights}
                  picked={pickedHotel !== null && ho.stable_key === pickedHotel.key}
                  cheapest={ho.id === cheapestHotel(hotels)?.id}
                  picking={hotelPick.isPending}
                  expanded={sel.expandedHotelId === ho.id}
                  onPick={() => pickHotel(ho)}
                  onToggleDetails={() => dispatch({ kind: 'hotel', id: ho.id })}
                  onRemove={onRemoveOffer('hotel', ho.stable_key)}
                  removing={removeOffer.isPending}
                />
              ))}
              {listedHotels.length > MAX_VISIBLE && !showAllHotels ? (
                <ShowMore count={listedHotels.length - MAX_VISIBLE} onPress={() => setShowAllHotels(true)} />
              ) : null}
            </>
          ) : (
            <Text style={[styles.emptyText, styles.emptyLine, { color: c.muted, fontFamily: tokens.font[600] }]}>
              {trip.hotel_check === 'checking' ? 'Fetching latest hotel prices…' : 'No hotel offers available'}
            </Text>
          )}
          {pickedHotel ? (
            <Pressable
              testID="hotel-track-cheapest"
              accessibilityRole="button"
              disabled={hotelPick.isPending}
              onPress={() => hotelPick.mutate(null)}
              hitSlop={8}
              style={styles.trackCheapest}
            >
              <Text style={[styles.undoLink, { color: c.ink, fontFamily: tokens.font[800] }]}>Track the cheapest</Text>
            </Pressable>
          ) : null}
          {noticeKind === 'hotel' ? removedNoticeLine : null}
        </View>
      ) : null}

      {listedFlights.length === 0 && listedHotels.length === 0 && !showLegs && !flightsPaused && !(trackHotels && !nothingLeft && !awaitingInitialFetch) ? (
        awaitingInitialFetch ? (
          <View style={styles.emptyBox} testID="initial-fetch-indicator">
            <ActivityIndicator color={c.ink} />
            <Text style={[styles.emptyText, { color: c.muted, fontFamily: tokens.font[600] }]}>
              Fetching latest prices…
            </Text>
          </View>
        ) : (
          <Text style={[styles.emptyText, styles.emptyLine, { color: c.muted, fontFamily: tokens.font[600] }]}>
            No price snapshots yet. Tap Refresh to fetch the latest offers.
          </Text>
        )
      ) : null}
      {noticeKind === 'end' ? removedNoticeLine : null}
    </Panel>
  );

  // The redesigned page, behind `trip_detail_v2`. It prices by ticket, so a trip the old
  // combinations list still serves, or one with flights paused, keeps the old one.
  const showsTripBoard = features.tripDetailV2 && !flightsPaused && (onTicketPath || !trackFlights);

  const markSheet = (
    <>
      <BookSheet
        tripId={trip.id}
        kind={bookKind}
        onClose={() => setBookKind(null)}
        onBooked={(kind, paid, listed) => {
          setBookKind(null);
          // iOS drops a sheet presented while another is still fading out.
          setTimeout(
            () =>
              showsTripBoard
                ? setPurchaseRequest({ step: 'mark', kind, paid, listed })
                : openMark(kind, paid),
            Platform.OS === 'ios' ? SHEET_CLOSE_MS : 0,
          );
        }}
      />
      <MarkBoughtSheet
        request={markRequest}
        today={todayIso()}
        submitting={markBought.isPending}
        onSubmit={(form) => {
          if (markRequest) markBought.mutate({ kind: markRequest.kind, form, offerKey: markRequest.offerKey });
        }}
        onCancel={() => setMarkRequest(null)}
      />
    </>
  );

  // Panels before the offers: pick (beside the verdict from medium), sides, chart.
  const show = (panel: TripPanel) => layout.panels.includes(panel);
  const leadPanels = (
    <View style={styles.stack}>
      {layout.pickBesideVerdict ? (
        <View style={[styles.row, styles.gap]}>
          <View style={{ width: PICK_WIDTH[widthClass] }}>{pickPanel}</View>
          <View style={styles.flex}>{verdictPanel}</View>
        </View>
      ) : (
        <>
          {pickPanel}
          {show('verdict') ? verdictPanel : null}
        </>
      )}
      {sidesPanel}
      {show('chart') ? chartPanel : null}
    </View>
  );

  const band = (topInset: number) => (
    <TripBand
      trip={trip}
      gutter={gutter}
      topInset={topInset}
      onBack={() => router.back()}
      refresh={nothingLeft ? null : { busy: isRefreshing, onPress: onRefresh }}
      chain={onTicketPath && (trip.legs ?? []).length > 0 ? routeChain(trip.legs ?? []) : null}
    />
  );

  // No check has priced anything: one panel instead of empty prices, chart and lists.
  const awaitingFirstPrice = noPriceYet(trip, history);
  const firstCheck = awaitingFirstPrice ? (
    <FirstCheckPanel
      trip={trip}
      history={history}
      trackFlights={trackFlights}
      checking={awaitingInitialFetch || isRefreshing || isRechecking(trip, checkedIds)}
      lastCheckAt={lastCheckAt}
      onRetry={onRefresh}
    />
  ) : null;

  if (showsTripBoard) {
    return (
      <>
        {markSheet}
        <TripBoard
          trip={rowsTrip}
          nearby={features.compareWeeks && offersNearby(trip, todayIso())}
          sides={{ trackFlights: trackFlights && !nothingLeft, trackHotels: trackHotels && !nothingLeft }}
          prices={{ total: heroTotal, flight: trackFlights ? ticketFlightPrice : null, hotel: selectedHotel ? hotelPrice : null }}
          old={lastPicksPrice}
          checking={checking}
          flightHistory={chartHistory}
          history={history}
          compare={
            onTicketPath
              ? {
                  saving: compareChange.isPending ? compareChange.variables.what : null,
                  load: loadCompared,
                  onAdd: (keys) =>
                    changeCompared(keys.join('|'), () =>
                      api.addCompared(
                        trip.id,
                        (trip.legs ?? []).map((leg, i) => ({ leg_id: leg.id, key: keys[i] })),
                      ),
                    ),
                  onRemove: (id) => changeCompared(id, () => api.removeCompared(trip.id, id)),
                  onTrack: (id) => changeCompared(id, () => api.trackCompared(trip.id, id)),
                }
              : null
          }
          hotels={hotels}
          hotel={selectedHotel}
          pickedHotel={pickedHotel}
          hotelNote={hotelNote}
          nights={nights}
          target={alertPrice(trip, chartViews[0], { trackFlights, trackHotels })}
          busyLegId={busyLegId}
          busy={{ hotel: hotelPick.isPending, refresh: isRefreshing, remove: removeOffer.isPending }}
          splitNote={splitNote}
          allBought={nothingLeft}
          deadlines={features.cancellationReminders}
          purchase={purchaseRequest}
          forSale={{
            flight: trackFlights ? sideForSale('flight') : undefined,
            hotel: trackHotels ? sideForSale('hotel') : undefined,
          }}
          instead={nothingLeft ? null : firstCheck}
          removedNote={removedNotice ? removedNoticeLine : null}
          canBook={canBook}
          onPick={(legId, key) => legChange.mutate({ legId, key })}
          onGrouping={(legId, separate) => legChange.mutate({ legId, separate })}
          onPickHotel={(pick) => hotelPick.mutate(pick)}
          onRemoveHotel={(offerKey) => removeOffer.mutate({ kind: 'hotel', offerKey })}
          onSaveAlert={saveAlert}
          onRefresh={onRefresh}
          dialogOpen={bookKind !== null}
          onBook={setBookKind}
          onPurchase={setPurchaseRequest}
          onReload={reloadTrip}
        />
      </>
    );
  }

  const content = firstCheck ? (
    firstCheck
  ) : layout.offersColumn ? (
    <View style={[styles.row, styles.gap, styles.start]}>
      <View style={styles.flex}>{leadPanels}</View>
      <View style={{ width: layout.offersColumn }}>{offersPanel}</View>
    </View>
  ) : (
    <View style={styles.stack}>
      {leadPanels}
      {show('offers') ? offersPanel : null}
    </View>
  );

  // The whole page scrolls as one under a sign-coloured status strip. A compact
  // bar surfaces the total once the band has scrolled away, so it stays in
  // view while picking offers.
  return (
    <View style={[styles.fill, { backgroundColor: c.bg }]}>
      {markSheet}
      <View style={{ height: insets.top, backgroundColor: c.sign }} />
      <KeyboardScrollView
        style={styles.fill}
        contentContainerStyle={{ paddingBottom: 40 + insets.bottom }}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
          useNativeDriver: true,
          listener: (e: { nativeEvent: { contentOffset: { y: number } } }) => {
            const shown = e.nativeEvent.contentOffset.y > 160;
            if (shown !== barShown) setBarShown(shown);
          },
        })}
      >
        {/* Keeps the band's colour behind an iOS pull-down bounce. */}
        <View style={[styles.overscroll, { backgroundColor: c.sign }]} />
        {band(0)}
        <View style={{ padding: gutter }}>{content}</View>
      </KeyboardScrollView>
      <CollapsedBar
        trip={trip}
        top={insets.top}
        totalLabel={nothingLeft ? formatMoney(paidTotal(purchases)) : heroTotal === null || lastPicksPrice ? '—' : formatUsd(heroTotal)}
        opacity={scrollY.interpolate({ inputRange: [120, 200], outputRange: [0, 1], extrapolate: 'clamp' })}
        shown={barShown}
        onBack={() => router.back()}
      />
    </View>
  );
}

/** How long a sheet takes to fade out, with some to spare. */
const SHEET_CLOSE_MS = 500;

/** Pick column beside the verdict (wf.css `.trip.full` columns). */
const PICK_WIDTH: Record<WidthClass, number> = { compact: 300, medium: 300, expanded: 264, wide: 360 };

/** A flat surface panel (wf.css `.panel`). `centered` fills the row it shares with a taller one, its content in the middle. */
function Panel({ children, centered = false }: { children: React.ReactNode; centered?: boolean }): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <View
      style={[
        styles.panel,
        centered ? styles.panelCentered : null,
        { backgroundColor: tokens.color.surface, borderRadius: tokens.radius.panel },
      ]}
    >
      {children}
    </View>
  );
}

/**
 * Trip detail's sign band: Trips back and Settings on top, then the trip
 * name, the route codes as the band's big type, and the facts row; the paused
 * chip and Refresh sit at the right (wrapping under on a phone). `trip` null
 * is the loading and error band: the top row only.
 */
function TripBand({
  trip,
  gutter,
  topInset,
  onBack,
  refresh,
  chain = null,
}: {
  trip: TripDetail | null;
  gutter: number;
  topInset: number;
  onBack: () => void;
  refresh: { busy: boolean; onPress: () => void } | null;
  /** The legs' airports in order, when the trip is priced by ticket: replaces origin and destination. */
  chain?: string[] | null;
}): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  const largeText = useLargeText();
  const codes = tokens.type.routeCodesHeader;
  const codeSize = codes.byWidth?.[widthClass] ?? codes.fontSize;
  // A chain of legs reads left to right; the two-code band keeps its round-trip arrow.
  const RouteIcon = !chain && trip?.return_date ? ArrowLeftRight : ArrowRight;
  const sideInsets = useSafeAreaInsets();
  const paused = trip !== null && trip.status !== 'active';
  return (
    <OnSignProvider>
      <View
        style={[
          styles.band,
          {
            backgroundColor: c.sign,
            paddingTop: topInset,
            // Side insets keep the band's controls clear of a side camera / status column.
            paddingLeft: gutter + sideInsets.left,
            paddingRight: gutter + sideInsets.right,
          },
        ]}
      >
        <View style={styles.bandTop}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to trips"
            onPress={onBack}
            style={({ pressed }) => [styles.back, { opacity: pressed ? 0.6 : 1 }]}
          >
            <ArrowLeft size={20} color={c.signInk} strokeWidth={2.5} />
            <Text style={[styles.backLabel, { color: c.signInk, fontFamily: tokens.font[700] }]}>Trips</Text>
          </Pressable>
          <SettingsCog />
        </View>
        {trip ? (
          <View style={styles.bandBody}>
            <View style={styles.bandTitle}>
              <Text
                accessibilityRole="header"
                numberOfLines={largeText ? undefined : 2}
                style={[styles.tripName, { color: c.signInk, fontFamily: tokens.font[700] }]}
              >
                {trip.name}
              </Text>
              <View
                accessible
                accessibilityLabel={(chain ?? [trip.origin_airport, trip.destination_code]).join(' to ')}
                style={styles.codes}
                testID={chain ? 'route-chain' : undefined}
              >
                {/* Each arrow stays with the code after it, so a long chain wraps between stops. */}
                {(chain ?? [trip.origin_airport, trip.destination_code]).map((code, index) => (
                  <View key={`${code}-${index}`} style={styles.stop}>
                    {index > 0 ? (
                      <RouteIcon size={Math.round(codeSize * 0.6)} color={c.signInk} strokeWidth={3} />
                    ) : null}
                    <Text
                      numberOfLines={1}
                      style={{
                        color: c.signInk,
                        fontFamily: tokens.font[codes.weight],
                        fontSize: codeSize,
                        lineHeight: displayLineHeight(codeSize),
                        letterSpacing: -0.02 * codeSize,
                      }}
                    >
                      {code}
                    </Text>
                  </View>
                ))}
              </View>
              <View style={styles.facts}>
                {tripFacts(trip).map((fact, i) => (
                  <Text
                    key={fact}
                    style={[
                      styles.fact,
                      { color: c.signInk, fontFamily: tokens.font[700] },
                      i > 0 ? { borderLeftWidth: 2, borderLeftColor: c.signInk, paddingLeft: 12 } : null,
                    ]}
                  >
                    {fact}
                  </Text>
                ))}
              </View>
            </View>
            {paused || refresh ? (
              <View style={styles.bandActions}>
                {paused ? <StatusChip kind="paused" /> : null}
                {refresh ? (
                  <Button
                    label={refresh.busy ? 'Refreshing…' : 'Refresh'}
                    variant="secondary"
                    icon={RefreshCw}
                    loading={refresh.busy}
                    onPress={refresh.onPress}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </OnSignProvider>
  );
}

/**
 * A compact sign bar that fades in over the top once the band has
 * scrolled away, with the trip name, its status and the total (or what was
 * paid once everything is booked).
 */
function CollapsedBar({
  trip,
  top,
  totalLabel,
  opacity,
  shown,
  onBack,
}: {
  trip: TripDetail;
  top: number;
  totalLabel: string;
  opacity: Animated.AnimatedInterpolation<number>;
  shown: boolean;
  onBack: () => void;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const ink = { color: c.signInk };
  return (
    <Animated.View
      pointerEvents={shown ? 'auto' : 'none'}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      style={[styles.bar, { top, opacity, backgroundColor: c.sign, borderBottomColor: c.signInk }]}
    >
      <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel="Back" hitSlop={10} style={styles.barBack}>
        <ArrowLeft size={22} color={c.signInk} strokeWidth={2.5} />
      </Pressable>
      <Text numberOfLines={1} maxFontSizeMultiplier={MAX_TEXT_SCALE.bar} style={[styles.barTitle, ink, { fontFamily: tokens.font[800] }]}>
        {trip.name}
      </Text>
      <View style={styles.barTotal}>
        <Text maxFontSizeMultiplier={MAX_TEXT_SCALE.bar} style={[styles.barStatus, ink, { fontFamily: tokens.font[700] }]}>
          {trip.status === 'active' ? 'Tracking' : 'Paused'}
        </Text>
        <Text maxFontSizeMultiplier={MAX_TEXT_SCALE.bar} style={[styles.barValue, ink, { fontFamily: tokens.font[900] }]}>{totalLabel}</Text>
      </View>
    </Animated.View>
  );
}

function ShowMore({ count, onPress }: { count: number; onPress: () => void }): React.JSX.Element {
  return (
    <View style={styles.more}>
      <Button label={`Show ${count} more`} variant="secondary" icon={ChevronDown} onPress={onPress} />
    </View>
  );
}

/** The band's top row over the error panel. */
function TripStatusScreen({ onBack, children }: { onBack: () => void; children: React.ReactNode }): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const insets = useSafeAreaInsets();
  const gutter = PAGE_GUTTER[widthClass];
  return (
    <View style={[styles.fill, { backgroundColor: tokens.color.bg }]}>
      <TripBand trip={null} gutter={gutter} topInset={insets.top} onBack={onBack} refresh={null} />
      <View style={[styles.stack, { padding: gutter }]}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  seriesNote: { fontSize: 13.5, lineHeight: 19, marginBottom: 6 },
  pausedTitle: { fontSize: 15, lineHeight: 20, marginBottom: 4 },
  splitNote: { flexDirection: 'row', alignItems: 'baseline', gap: 10, marginTop: 10 },
  undoLink: { fontSize: 14, textDecorationLine: 'underline' },
  fill: { flex: 1 },
  flex: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row' },
  gap: { gap: 16 },
  start: { alignItems: 'flex-start' },
  stack: { gap: 16 },
  panel: { padding: 16 },
  panelCentered: { flexGrow: 1, justifyContent: 'center' },
  overscroll: { position: 'absolute', left: 0, right: 0, top: -600, height: 600 },
  band: { paddingBottom: 18 },
  bandTop: { minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  back: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 8 },
  backLabel: { fontSize: 15 },
  bandBody: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    columnGap: 24,
    rowGap: 14,
  },
  // The wrap on `codes` keeps a long chain inside the band on native; maxWidth is the web guard.
  bandTitle: { flexShrink: 1, minWidth: 0, maxWidth: '100%' },
  tripName: { fontSize: 19, lineHeight: 25, marginBottom: 2 },
  codes: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 2 },
  stop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 6, marginTop: 10 },
  fact: { fontSize: 14.5, paddingRight: 12 },
  bandActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  pickLabel: { fontSize: 14.5 },
  trackCheapest: { alignSelf: 'flex-start', paddingVertical: 8 },
  priceCovers: { fontSize: 13.5, marginTop: 8 },
  bookedPrice: { marginTop: 6, marginBottom: 10 },
  sides: { overflow: 'hidden' },
  side: { padding: 16 },
  sideActions: { flexShrink: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  sideNotice: { paddingHorizontal: 16, paddingBottom: 14 },
  notice: { fontSize: 13.5 },
  centerText: { textAlign: 'center', paddingTop: 4 },
  grow: { flexGrow: 1 },
  chartHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  chartBody: { marginTop: 12 },
  h2: { fontSize: 18 },
  emptyBox: { alignItems: 'center', gap: 10, paddingVertical: 32 },
  emptyText: { fontSize: 15, textAlign: 'center' },
  emptyLine: { paddingVertical: 24 },
  section: { gap: 8, marginBottom: 6 },
  sectionNext: { marginTop: 14 },
  sectionHead: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 10,
    marginBottom: 6,
  },
  count: { fontSize: 13.5 },
  more: { flexDirection: 'row', marginTop: 2, marginBottom: 8 },
  errorTitle: { fontSize: 22, textAlign: 'center' },
  errorBody: { fontSize: 15, textAlign: 'center' },
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    borderBottomWidth: 2,
  },
  barBack: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  barTitle: { flex: 1, fontSize: 18 },
  barTotal: { alignItems: 'flex-end' },
  barStatus: { fontSize: 12 },
  barValue: { fontSize: 17 },
});
