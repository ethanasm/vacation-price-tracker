/**
 * Edit-trip modal — the mobile twin of web's /trips/[tripId]/edit. Loads the
 * trip, seeds the same grouped Aurora form as trip/new (airport typeahead,
 * calendar date pickers, adults select, round-trip toggle), and PATCHes a
 * TripUpdate via useApiClient().updateTrip. Pref fields the mobile form
 * doesn't expose (airlines, max stops, rooms, room types, views, star rating,
 * email toggle) are preserved from the loaded trip rather than reset, and
 * disabling flight/hotel tracking omits the prefs object entirely so the
 * saved preferences survive a re-enable. The "Removed from tracking" section
 * lists the trip's removed flights and hotels; Restore acts at once, not on Save.
 * A bought side shows its purchase record with Undo in place of its tracking
 * switch; Undo also acts at once and turns that switch back on, and a purchase
 * that appears on reload turns it off, so Save never fights the purchase.
 *
 * A trip whose legs are not a plain round trip or one-way opens as
 * Multi-city: its flights show as FlightLegsSection rows, a changed row with
 * a saved pick says the change clears it, and the hotel card shows the stay's
 * Check-in and Check-out. Every save sends the flights as `legs`
 * (lib/trip-edit's buildTripUpdate).
 */
import React from 'react';
import {
  View,
  Text,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Alert,
  AccessibilityInfo,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useTheme } from '@/lib/theme';
import { PAGE_GUTTER } from '@/lib/layout/page-gutter';
import { useApiClient } from '@/lib/api/provider';
import type { ExcludedOffer, Purchase, PurchaseKind, TripDetail } from '@/lib/api/client';
import { ApiError, isProblem } from '@/lib/api/errors';
import {
  buildTripUpdate,
  formLegsFromTrip,
  legPickNotes,
  pickNoteFields,
  seedThreshold,
  tripTypeForTrip,
} from '@/lib/trip-edit';
import { REMOVED_NOTICE_MS, isRestoreGone, removedOfferGroups } from '@/lib/removed-offers';
import {
  UNDO_FAILED_TITLE,
  UNDONE_MESSAGE,
  boughtSides,
  isUndoGone,
  purchaseFor,
  syncTrackingSwitches,
  type BoughtSides,
} from '@/lib/purchases';
import {
  MAX_DATE_DAYS_OUT,
  addDaysIso,
  addLegRow,
  adjustReturnDate,
  defaultHotelDates,
  firstMessage,
  hasNoErrors,
  isCustomStay,
  removeLegRow,
  setLegRow,
  sanitizeDecimal,
  startLegs,
  todayIso,
  tripTypeOptions,
  validateTripFormFields,
  type FlightLegRow,
  type TripFormErrors,
  type TripType,
} from '@/lib/trip-form';
import { ArrowLeftRight, X } from '@/lib/icons';
import { AuroraCard, Button, SegmentedControl, SignBand, type SegmentedOption } from '@/components/aurora';
import { FormField } from '@/components/aurora/form-field';
import { FARE_SETTINGS } from '@/lib/fare-settings';
import { ToggleRow } from '@/components/aurora/toggle-row';
import { CollapsibleSection } from '@/components/aurora/collapsible-section';
import { AirportField } from '@/components/aurora/airport-field';
import { DateField } from '@/components/aurora/date-field';
import { SelectField } from '@/components/aurora/select-field';
import { RemovedOffersSection } from '@/components/aurora/removed-offers-section';
import { PurchaseRecord } from '@/components/aurora/purchase-record';
import { FlightLegsSection } from '@/components/aurora/flight-legs-section';
import { useFeatures } from '@/components/use-features';
import { invalidateTrip } from '@/lib/trip-queries';

type Cabin = 'economy' | 'premium_economy' | 'business' | 'first';
const CABIN_OPTIONS: SegmentedOption<Cabin>[] = [
  { value: 'economy', label: 'Economy' },
  { value: 'premium_economy', label: 'Premium' },
  { value: 'business', label: 'Business' },
  { value: 'first', label: 'First' },
];

// 1–9 adults, matching the API bound and web's traveler select.
const ADULT_OPTIONS = Array.from({ length: 9 }, (_, i) => ({
  value: String(i + 1),
  label: i === 0 ? '1 Adult' : `${i + 1} Adults`,
}));

/** Which form card a validation error belongs to, for scroll-to-first-error. */
type ErrorCard = 'details' | 'flight' | 'hotel';
const ERROR_CARD: Record<keyof TripFormErrors, ErrorCard> = {
  name: 'details',
  origin: 'details',
  destination: 'details',
  departDate: 'details',
  returnDate: 'details',
  legs: 'details',
  tracking: 'flight',
  hotelCity: 'hotel',
  hotelCheckIn: 'hotel',
  hotelCheckOut: 'hotel',
};

export default function EditTripScreen(): React.JSX.Element {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { tokens } = useTheme();
  const api = useApiClient();

  const query = useQuery({
    queryKey: ['trip', id],
    queryFn: () => api.getTrip(id as string),
    enabled: Boolean(id),
  });

  if (query.isLoading) {
    return (
      <SafeAreaView style={[styles.fill, styles.center, { backgroundColor: tokens.color.bg }]}>
        <ActivityIndicator color={tokens.color.ink} />
      </SafeAreaView>
    );
  }

  if (query.isError || !query.data) {
    return (
      <SafeAreaView style={[styles.fill, styles.center, { backgroundColor: tokens.color.bg }]}>
        <Text style={{ color: tokens.color.ink, fontFamily: tokens.font[800], fontSize: tokens.type.sectionTitle.fontSize }}>
          Couldn’t load this trip
        </Text>
        <View style={styles.retryWrap}>
          <Button label="Try again" onPress={() => void query.refetch()} />
        </View>
      </SafeAreaView>
    );
  }

  return <EditTripForm trip={query.data.trip} />;
}

function EditTripForm({ trip }: { trip: TripDetail }): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  const router = useRouter();
  const api = useApiClient();
  const queryClient = useQueryClient();
  const features = useFeatures();

  // Bound the pickers like web (today … today+359), but let a trip that
  // already departed keep its saved date: the floor drops to that date so
  // renaming an expired trip doesn't force a date change.
  const today = React.useMemo(() => todayIso(), []);
  const savedLegs = React.useMemo(() => formLegsFromTrip(trip), [trip]);
  const savedFirstDate = savedLegs[0]?.date ?? trip.depart_date;
  const minDepart = savedFirstDate && savedFirstDate < today ? savedFirstDate : today;
  const maxDate = React.useMemo(() => addDaysIso(today, MAX_DATE_DAYS_OUT), [today]);

  const [name, setName] = React.useState(trip.name);
  const [origin, setOrigin] = React.useState(trip.origin_airport);
  const [destination, setDestination] = React.useState(trip.destination_code);
  const [tripType, setTripType] = React.useState<TripType>(() => tripTypeForTrip(trip));
  const isRoundTrip = tripType === 'round_trip';
  const multiCity = tripType === 'multi_city';
  // Multi-city rows: the saved legs when the trip opens as Multi-city.
  const [legs, setLegs] = React.useState<FlightLegRow[]>(() => (tripTypeForTrip(trip) === 'multi_city' ? savedLegs : []));
  const [departDate, setDepartDate] = React.useState(trip.depart_date);
  const [returnDate, setReturnDate] = React.useState(trip.return_date ?? '');
  const [adults, setAdults] = React.useState(String(Math.min(9, Math.max(1, trip.adults))));

  // Purchases undone here, hidden before the trip refetch lands.
  const [undoneIds, setUndoneIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const purchases = (trip.purchases ?? []).filter((p) => !undoneIds.has(p.id));
  // An undo landed but the refetch hasn't: the loaded alert reason is stale.
  const undoAwaitingRefetch = (trip.purchases ?? []).some((p) => undoneIds.has(p.id));
  const bought = boughtSides(purchases);
  const flightPurchase = purchaseFor(purchases, 'flight');
  const hotelPurchase = purchaseFor(purchases, 'hotel');

  // A bought side's switch is off, whatever its stored flag says.
  const [flightEnabled, setFlightEnabled] = React.useState(trip.track_flights && !bought.flight);
  const [flightExpanded, setFlightExpanded] = React.useState(false);
  const [cabin, setCabin] = React.useState<Cabin>(trip.flight_prefs?.cabin ?? 'economy');
  const [nonStopOnly, setNonStopOnly] = React.useState(trip.flight_prefs?.stops_mode === 'nonstop');
  const [includeBasicFares, setIncludeBasicFares] = React.useState(trip.flight_prefs?.include_basic_fares ?? false);
  const [includeAgencyFares, setIncludeAgencyFares] = React.useState(trip.flight_prefs?.include_agency_fares ?? false);

  const [hotelEnabled, setHotelEnabled] = React.useState(trip.track_hotels && !bought.hotel);

  // Keep the switches in step with the purchases: Undo turns a side back on,
  // a purchase made elsewhere and reloaded turns it off. Adjusted during
  // render so Save never sends a stale switch.
  const [seenBought, setSeenBought] = React.useState<BoughtSides>(bought);
  if (seenBought.flight !== bought.flight || seenBought.hotel !== bought.hotel) {
    const next = syncTrackingSwitches(seenBought, bought, { flight: flightEnabled, hotel: hotelEnabled });
    setSeenBought(bought);
    setFlightEnabled(next.flight);
    setHotelEnabled(next.hotel);
  }
  const [hotelCity, setHotelCity] = React.useState(trip.hotel_prefs?.city ?? '');
  // Multi-city stay: the saved one, else the first and last flight dates.
  // It follows the flight dates until edited, and a saved stay equal to them
  // (trip creation always saves one) still follows them.
  const savedStay = trip.hotel_prefs?.check_in && trip.hotel_prefs.check_out
    ? { checkIn: trip.hotel_prefs.check_in, checkOut: trip.hotel_prefs.check_out }
    : null;
  const [hotelCheckIn, setHotelCheckIn] = React.useState(() => savedStay?.checkIn ?? defaultHotelDates(legs).checkIn);
  const [hotelCheckOut, setHotelCheckOut] = React.useState(() => savedStay?.checkOut ?? defaultHotelDates(legs).checkOut);
  const stayTouched = React.useRef(isCustomStay(savedStay, savedLegs));
  const firstLegDate = legs[0]?.date ?? '';
  const lastLegDate = legs[legs.length - 1]?.date ?? '';
  React.useEffect(() => {
    if (!multiCity || stayTouched.current) return;
    const stay = defaultHotelDates(legs);
    setHotelCheckIn(stay.checkIn);
    setHotelCheckOut(stay.checkOut);
    // Only the first and last dates decide the default stay.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [multiCity, firstLegDate, lastLegDate]);

  const [threshold, setThreshold] = React.useState(() => seedThreshold(trip));

  const [errors, setErrors] = React.useState<TripFormErrors>({});

  // A changed airport or date whose flight has a saved pick says so under the field.
  const pickNotes = new Set(
    pickNoteFields(
      trip,
      {
        origin: trip.origin_airport,
        destination: trip.destination_code,
        departDate: trip.depart_date,
        returnDate: trip.return_date ?? '',
      },
      { origin, destination, departDate, returnDate },
    ),
  );
  const legNotes = multiCity ? legPickNotes(trip, legs) : [];
  const pickNote = (field: 'origin' | 'destination' | 'departDate' | 'returnDate') =>
    pickNotes.has(field) ? (
      <Text style={[styles.pickNote, { color: c.muted, fontFamily: tokens.font[600] }]}>
        Changing this flight clears your pick
      </Text>
    ) : null;

  const scrollRef = React.useRef<ScrollViewInstance>(null);
  const cardYs = React.useRef<Partial<Record<ErrorCard, number>>>({});
  // Per-field offsets within their card, so a submit scrolls to the invalid
  // *field* (the details card is taller than small screens), not just its card.
  const fieldYs = React.useRef<Partial<Record<keyof TripFormErrors, number>>>({});
  const legRowYs = React.useRef<number[]>([]);

  function clearError(field: keyof TripFormErrors): void {
    setErrors((current) => (current[field] ? { ...current, [field]: undefined } : current));
  }

  function clearLegError(index: number): void {
    setErrors((current) =>
      current.legs?.[index] ? { ...current, legs: current.legs.map((e, i) => (i === index ? undefined : e)) } : current,
    );
  }

  function changeTripType(next: TripType): void {
    setTripType(next);
    // Multi-city starts with two rows from the route; switching back and
    // forth keeps the rows already there.
    if (next === 'multi_city' && legs.length === 0) setLegs(startLegs(origin, destination, departDate));
    clearError('returnDate');
    clearError('legs');
  }

  function changeLeg(index: number, leg: FlightLegRow): void {
    setLegs((current) => setLegRow(current, index, leg));
    clearLegError(index);
    // A row below whose From followed this To has a new route, so its old error goes too.
    if (setLegRow(legs, index, leg)[index + 1] !== legs[index + 1]) clearLegError(index + 1);
  }

  function removeLeg(index: number): void {
    setLegs((current) => removeLegRow(current, index));
    setErrors((current) => (current.legs ? { ...current, legs: current.legs.filter((_, i) => i !== index) } : current));
  }

  function swap(): void {
    setOrigin(destination);
    setDestination(origin);
    clearError('origin');
    clearError('destination');
  }

  function onDepartChange(iso: string): void {
    const prevDepart = departDate;
    setDepartDate(iso);
    // Keep the trip length when the departure moves instead of silently
    // clearing the return (adjustReturnDate leaves an explicitly-valid
    // return untouched).
    setReturnDate(adjustReturnDate(prevDepart, iso, returnDate, maxDate));
    clearError('departDate');
    clearError('returnDate');
  }

  const mutation = useMutation({
    mutationFn: () =>
      api.updateTrip(
        trip.id,
        buildTripUpdate(trip, {
          name,
          origin,
          destination,
          departDate,
          isRoundTrip,
          tripType,
          returnDate,
          legs,
          hotelCheckIn,
          hotelCheckOut,
          adults,
          flightEnabled,
          cabin,
          nonStopOnly,
          includeBasicFares,
          includeAgencyFares,
          hotelEnabled,
          hotelCity,
          threshold,
        }),
      ),
    onSuccess: () => {
      void invalidateTrip(queryClient, trip.id);
      router.back();
    },
    onError: (err) => {
      // Bought elsewhere since this screen loaded: refetch so the purchase
      // shows and the sync above turns its switch off, as on web. The
      // server's message shows beside Save.
      if (isProblem(err, 'side-bought')) {
        void invalidateTrip(queryClient, trip.id);
      }
    },
  });

  // Restore acts at once, not on Save. Only the trip refetches afterwards; the
  // form above was seeded once, so unsaved edits survive. A restored row drops
  // right away, before the refetch lands.
  const [restoredIds, setRestoredIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const markRestored = (offer: ExcludedOffer) => {
    setRestoredIds((prev) => new Set(prev).add(offer.id));
    void invalidateTrip(queryClient, trip.id);
  };
  const restore = useMutation({
    mutationFn: (offer: ExcludedOffer) => api.restoreOffer(trip.id, offer.id),
    onSuccess: (_data, offer) => markRestored(offer),
    onError: (err, offer) => {
      // 404: the removed entry is already gone, so treat it as restored
      // rather than leave a row that 404s on every retry.
      if (isRestoreGone(err)) {
        markRestored(offer);
        return;
      }
      Alert.alert(
        'Failed to restore',
        err instanceof ApiError ? err.detail : 'Please try again in a moment.',
      );
    },
  });

  // Undo acts at once, like Restore: the side is tracked again and its switch
  // turns on (see the sync above); a 404 means it was already undone.
  const [undoNotice, setUndoNotice] = React.useState<{ kind: PurchaseKind; at: number } | null>(null);
  React.useEffect(() => {
    if (!undoNotice) return;
    const timer = setTimeout(() => setUndoNotice(null), REMOVED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [undoNotice]);
  const markUndone = (purchase: Purchase) => {
    setUndoneIds((prev) => new Set(prev).add(purchase.id));
    setUndoNotice({ kind: purchase.kind, at: Date.now() });
    clearError('tracking');
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(UNDONE_MESSAGE[purchase.kind]);
    void invalidateTrip(queryClient, trip.id);
  };
  const undo = useMutation({
    mutationFn: (purchase: Purchase) => api.undoPurchase(trip.id, purchase.id),
    onSuccess: (_data, purchase) => markUndone(purchase),
    onError: (err) => {
      // 404: already undone elsewhere. Nothing to confirm; the refetch drops
      // the record and the sync above turns the switch back on.
      if (isUndoGone(err)) {
        void invalidateTrip(queryClient, trip.id);
        return;
      }
      Alert.alert(UNDO_FAILED_TITLE, err instanceof ApiError ? err.detail : 'Please try again in a moment.');
    },
  });
  const undoNoticeLine = (kind: PurchaseKind) =>
    undoNotice?.kind === kind ? (
      <Text
        testID="purchase-notice"
        accessibilityLiveRegion="polite"
        style={[styles.hint, { color: c.muted, fontFamily: tokens.font[500], marginTop: 8 }]}
      >
        {UNDONE_MESSAGE[kind]}
      </Text>
    ) : null;
  const purchaseTitle = (title: string) => (
    <Text style={[styles.sectionTitle, { color: c.ink, fontFamily: tokens.font[800] }]}>{title}</Text>
  );

  function onSubmit(): void {
    const next = validateTripFormFields(
      {
        name,
        origin,
        destination,
        isRoundTrip,
        tripType,
        legs,
        departDate,
        returnDate,
        flightEnabled,
        hotelEnabled,
        hotelCity,
        hotelCheckIn,
        hotelCheckOut,
        // A bought side counts as covered, so a booked trip can still be saved.
        flightBought: bought.flight,
        hotelBought: bought.hotel,
      },
      minDepart,
    );
    setErrors(next);
    if (!hasNoErrors(next)) {
      const firstField = (Object.keys(ERROR_CARD) as (keyof TripFormErrors)[]).find((key) => firstMessage(next[key]));
      const cardY = firstField ? cardYs.current[ERROR_CARD[firstField]] : undefined;
      const firstLeg = next.legs?.findIndex(Boolean) ?? -1;
      const fieldY = firstField
        ? (fieldYs.current[firstField] ?? 0) + (firstField === 'legs' ? (legRowYs.current[firstLeg] ?? 0) : 0)
        : undefined;
      scrollRef.current?.scrollTo({ y: Math.max(0, (cardY ?? 0) + (fieldY ?? 0) - 24), animated: true });
      return;
    }
    mutation.mutate();
  }

  // Summary near the submit button: the first inline error (the flagged field
  // may sit scrolled out of view), else the mutation failure.
  const firstErrorMessage =
    (Object.keys(ERROR_CARD) as (keyof TripFormErrors)[])
      .map((key) => firstMessage(errors[key]))
      .find(Boolean) ?? null;
  const submitError = firstErrorMessage
    ?? (mutation.error instanceof ApiError
      ? mutation.error.detail
      : mutation.error
        ? 'Could not save changes. Please try again.'
        : null);

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: c.bg }]} edges={['bottom']}>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <SignBand title="Edit trip" back={{ label: 'Close', onPress: () => router.back(), testID: 'edit-trip-close', icon: X }} />

        <ScrollView
          ref={scrollRef}
          contentContainerStyle={[styles.scroll, { paddingHorizontal: PAGE_GUTTER[widthClass] }]}
          keyboardShouldPersistTaps="handled"
        >
          {/* zIndex keeps the airport dropdown overlay above the sibling cards
              below on Android, where elevation stacks per-parent. */}
          <View style={styles.detailsCardWrap} onLayout={(e) => { cardYs.current.details = e.nativeEvent.layout.y; }}>
            <AuroraCard style={styles.card}>
              <Text style={[styles.sectionTitle, { color: c.ink, fontFamily: tokens.font[800] }]}>Trip details</Text>
              <Text style={[styles.subLabel, { color: c.ink, fontFamily: tokens.font[700] }]}>Trip type</Text>
              <SegmentedControl
                // A trip saved as Multi-city keeps the option while the flag is off.
                options={tripTypeOptions(features.multiCityTrips || tripTypeForTrip(trip) === 'multi_city' || multiCity).map((o) => ({ ...o, testID: `edit-trip-type-${o.value}` }))}
                value={tripType}
                onChange={changeTripType}
                testID="edit-trip-round-trip"
              />
              <View style={{ height: 14 }} />
              {multiCity ? (
                <View style={styles.legsWrap} onLayout={(e) => { fieldYs.current.legs = e.nativeEvent.layout.y; }}>
                  <FlightLegsSection
                    legs={legs}
                    errors={errors.legs}
                    pickNotes={legNotes}
                    minDate={minDepart}
                    maxDate={maxDate}
                    testIDPrefix="edit-trip"
                    onChange={changeLeg}
                    onAdd={() => setLegs((current) => addLegRow(current))}
                    onRemove={removeLeg}
                    onRowLayout={(index, y) => { legRowYs.current[index] = y; }}
                  />
                </View>
              ) : (
              <>
              <View style={styles.originFieldWrap} onLayout={(e) => { fieldYs.current.origin = e.nativeEvent.layout.y; }}>
                <AirportField
                  label="From"
                  value={origin}
                  onChangeText={(v) => { setOrigin(v); clearError('origin'); }}
                  placeholder="Search airports…"
                  testID="edit-trip-origin-input"
                  accessibilityLabel="From (origin)"
                  error={errors.origin}
                />
                {pickNote('origin')}
              </View>
              <View style={styles.swapRow}>
                <Button
                  label="Swap"
                  icon={ArrowLeftRight}
                  variant="secondary"
                  onPress={swap}
                  testID="edit-trip-swap"
                  accessibilityLabel="Swap origin and destination"
                />
              </View>
              <View style={styles.destinationFieldWrap} onLayout={(e) => { fieldYs.current.destination = e.nativeEvent.layout.y; }}>
                <AirportField
                  label="To"
                  value={destination}
                  onChangeText={(v) => { setDestination(v); clearError('destination'); }}
                  placeholder="Search airports…"
                  testID="edit-trip-destination-input"
                  accessibilityLabel="To (destination)"
                  error={errors.destination}
                />
                {pickNote('destination')}
              </View>
              <View
                style={styles.dateRow}
                onLayout={(e) => {
                  fieldYs.current.departDate = e.nativeEvent.layout.y;
                  fieldYs.current.returnDate = e.nativeEvent.layout.y;
                }}
              >
                <View style={styles.dateCol}>
                  <DateField
                    label="Depart"
                    value={departDate}
                    onChange={onDepartChange}
                    minDate={minDepart}
                    maxDate={maxDate}
                    placeholder="Select date"
                    testID="edit-trip-depart-input"
                    accessibilityLabel="Departure date"
                    error={errors.departDate}
                  />
                  {pickNote('departDate')}
                </View>
                {isRoundTrip ? (
                  <View style={styles.dateCol}>
                    <DateField
                      label="Return"
                      value={returnDate}
                      onChange={(iso) => { setReturnDate(iso); clearError('returnDate'); }}
                      minDate={departDate ? addDaysIso(departDate, 1) : minDepart}
                      maxDate={maxDate}
                      initialMonthDate={departDate || undefined}
                      placeholder="Select date"
                      testID="edit-trip-return-input"
                      accessibilityLabel="Return date"
                      error={errors.returnDate}
                    />
                    {pickNote('returnDate')}
                  </View>
                ) : null}
              </View>
              </>
              )}
              <SelectField
                label="Adults"
                value={adults}
                options={ADULT_OPTIONS}
                onChange={setAdults}
                testID="edit-trip-adults"
              />
              <View onLayout={(e) => { fieldYs.current.name = e.nativeEvent.layout.y; }}>
                <FormField
                  label="Trip name"
                  value={name}
                  onChangeText={(v) => { setName(v); clearError('name'); }}
                  placeholder="Summer in Bend"
                  testID="edit-trip-name-input"
                  autoCapitalize="words"
                  maxLength={100}
                  error={errors.name}
                />
              </View>
            </AuroraCard>
          </View>

          <View onLayout={(e) => { cardYs.current.flight = e.nativeEvent.layout.y; }}>
            <AuroraCard style={styles.card}>
              {flightPurchase ? (
                <>
                  {purchaseTitle('Flight preferences')}
                  <PurchaseRecord
                    purchase={flightPurchase}
                    onUndo={() => undo.mutate(flightPurchase)}
                    undoing={undo.isPending}
                  />
                </>
              ) : (
                <CollapsibleSection
                  title="Flight preferences"
                  enabled={flightEnabled}
                  onEnabledChange={(v) => { setFlightEnabled(v); clearError('tracking'); }}
                  expanded={flightExpanded}
                  onToggleExpanded={() => setFlightExpanded((e) => !e)}
                  testID="edit-trip-flight-prefs"
                >
                  <Text style={[styles.subLabel, { color: c.ink, fontFamily: tokens.font[700] }]}>Cabin</Text>
                  <SegmentedControl options={CABIN_OPTIONS} value={cabin} onChange={setCabin} testID="edit-trip-cabin" />
                  <View style={{ height: 6 }} />
                  <ToggleRow title="Non-stop only" subtitle="Only track non-stop flights" value={nonStopOnly} onValueChange={setNonStopOnly} testID="edit-trip-nonstop" />
                  <ToggleRow title={FARE_SETTINGS.basic.title} subtitle={FARE_SETTINGS.basic.hint} value={includeBasicFares} onValueChange={setIncludeBasicFares} testID="edit-trip-basic-fares" />
                  <ToggleRow title={FARE_SETTINGS.agencies.title} subtitle={FARE_SETTINGS.agencies.hint} value={includeAgencyFares} onValueChange={setIncludeAgencyFares} testID="edit-trip-agency-fares" />
                </CollapsibleSection>
              )}
              {undoNoticeLine('flight')}
              {errors.tracking ? (
                <Text testID="edit-trip-tracking-error" style={[styles.errorText, { color: c.stop, fontFamily: tokens.font[700], marginTop: 6 }]}>
                  {errors.tracking}
                </Text>
              ) : null}
            </AuroraCard>
          </View>

          <View onLayout={(e) => { cardYs.current.hotel = e.nativeEvent.layout.y; }}>
            <AuroraCard style={styles.card}>
              {hotelPurchase ? (
                <>
                  {purchaseTitle('Hotel tracking')}
                  <PurchaseRecord
                    purchase={hotelPurchase}
                    onUndo={() => undo.mutate(hotelPurchase)}
                    undoing={undo.isPending}
                  />
                </>
              ) : (
                <ToggleRow
                  title="Hotel tracking"
                  subtitle={
                    hotelEnabled
                      ? 'Room count, room types, and views keep your saved preferences'
                      : 'Off — this trip tracks flight prices only'
                  }
                  value={hotelEnabled}
                  onValueChange={(v) => { setHotelEnabled(v); clearError('tracking'); clearError('hotelCity'); }}
                  testID="edit-trip-hotel-prefs"
                />
              )}
              {undoNoticeLine('hotel')}
              {hotelEnabled && !hotelPurchase ? (
                <View style={styles.hotelCity} onLayout={(e) => { fieldYs.current.hotelCity = e.nativeEvent.layout.y; }}>
                  <FormField
                    label="Hotel city"
                    value={hotelCity}
                    onChangeText={(v) => { setHotelCity(v); clearError('hotelCity'); }}
                    placeholder="Maui"
                    testID="edit-trip-hotel-city-input"
                    accessibilityLabel="Hotel city"
                    autoCapitalize="words"
                    maxLength={200}
                    error={errors.hotelCity}
                  />
                  {multiCity ? (
                    <View
                      style={styles.dateRow}
                      onLayout={(e) => {
                        fieldYs.current.hotelCheckIn = (fieldYs.current.hotelCity ?? 0) + e.nativeEvent.layout.y;
                        fieldYs.current.hotelCheckOut = fieldYs.current.hotelCheckIn;
                      }}
                    >
                      <View style={styles.dateCol}>
                        <DateField
                          label="Check-in"
                          value={hotelCheckIn}
                          onChange={(iso) => {
                            stayTouched.current = true;
                            setHotelCheckIn(iso);
                            if (hotelCheckOut && hotelCheckOut <= iso) setHotelCheckOut(addDaysIso(iso, 1));
                            clearError('hotelCheckIn');
                            clearError('hotelCheckOut');
                          }}
                          minDate={minDepart}
                          maxDate={maxDate}
                          initialMonthDate={legs[0]?.date || undefined}
                          placeholder="Select date"
                          testID="edit-trip-hotel-check-in"
                          accessibilityLabel="Hotel check-in date"
                          error={errors.hotelCheckIn}
                        />
                      </View>
                      <View style={styles.dateCol}>
                        <DateField
                          label="Check-out"
                          value={hotelCheckOut}
                          onChange={(iso) => {
                            stayTouched.current = true;
                            setHotelCheckOut(iso);
                            clearError('hotelCheckOut');
                          }}
                          minDate={hotelCheckIn ? addDaysIso(hotelCheckIn, 1) : minDepart}
                          maxDate={maxDate}
                          initialMonthDate={hotelCheckIn || undefined}
                          placeholder="Select date"
                          testID="edit-trip-hotel-check-out"
                          accessibilityLabel="Hotel check-out date"
                          error={errors.hotelCheckOut}
                        />
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </AuroraCard>
          </View>

          <AuroraCard style={styles.card}>
            <Text style={[styles.sectionTitle, { color: c.ink, fontFamily: tokens.font[800] }]}>Alert me when…</Text>
            <FormField
              label="Total drops below ($)"
              value={threshold}
              onChangeText={(t) => setThreshold(sanitizeDecimal(t))}
              placeholder="800"
              keyboardType="decimal-pad"
              maxLength={9}
            />
            <Text style={[styles.hint, { color: c.muted, fontFamily: tokens.font[500] }]}>
              Leave blank to be notified on every price refresh.
            </Text>
            {/* How the alert applies now that a side is bought (API copy, verbatim). */}
            {/* Hidden while an undo is in flight or until its refetch lands:
                the reason describes the purchase that is going away. */}
            {trip.alert_adjustment?.reason && !undo.isPending && !undoAwaitingRefetch ? (
              <Text
                testID="alert-adjustment-reason"
                style={[styles.hint, { color: c.muted, fontFamily: tokens.font[600], marginTop: 8 }]}
              >
                {trip.alert_adjustment.reason}
              </Text>
            ) : null}
          </AuroraCard>

          <RemovedOffersSection
            groups={removedOfferGroups(trip.excluded_offers ?? [], restoredIds)}
            restoringId={restore.isPending ? restore.variables.id : null}
            onRestore={(offer) => restore.mutate(offer)}
          />

          {submitError ? (
            <Text testID="edit-trip-error" style={[styles.errorText, { color: c.stop, fontFamily: tokens.font[700], marginBottom: 12 }]}>
              {submitError}
            </Text>
          ) : null}

          <View style={styles.footer}>
            <View style={styles.footerBtn}>
              <Button label="Cancel" variant="secondary" onPress={() => router.back()} testID="edit-trip-cancel" />
            </View>
            <View style={styles.footerBtn}>
              <Button
                label="Save changes"
                onPress={onSubmit}
                loading={mutation.isPending}
                disabled={undo.isPending}
                testID="edit-trip-submit"
                accessibilityLabel="Save changes"
              />
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  pickNote: { fontSize: 13, lineHeight: 18, marginTop: 6 },
  fill: { flex: 1 },
  detailsCardWrap: { zIndex: 20, elevation: 20 },
  // Static stacking order so each airport dropdown paints over the
  // sibling fields below it (the onLayout wrappers would otherwise
  // reset the fields' own zIndex raise to source order).
  originFieldWrap: { zIndex: 6, elevation: 6 },
  destinationFieldWrap: { zIndex: 5, elevation: 5 },
  legsWrap: { zIndex: 6, elevation: 6 },
  center: { alignItems: 'center', justifyContent: 'center', padding: 24, gap: 14 },
  retryWrap: { minWidth: 160 },
  // Centred column, capped like wf.css `.narrow` from medium up.
  scroll: { width: '100%', maxWidth: 760, alignSelf: 'center', paddingTop: 16, paddingBottom: 32 },
  card: { marginBottom: 12 },
  sectionTitle: { fontSize: 18, marginBottom: 14 },
  // Field label (wf.css `.fld .l`), for the segmented controls.
  subLabel: { fontSize: 14, marginBottom: 6 },
  hotelCity: { marginTop: 12 },
  dateRow: { flexDirection: 'row', gap: 12 },
  dateCol: { flex: 1 },
  swapRow: { alignSelf: 'flex-start', marginTop: -4, marginBottom: 14 },
  hint: { fontSize: 13 },
  errorText: { fontSize: 13.5 },
  footer: { flexDirection: 'row', gap: 12 },
  footerBtn: { flex: 1 },
});
