/**
 * Create-trip modal. Grouped Aurora form: Trip details (trip-type segmented
 * control, From/⇄/To with airport typeahead, calendar date pickers, adults
 * select, auto-suggested trip name), collapsible Flight preferences, a Hotel
 * tracking card, and a threshold card. Submits a TripCreate body via
 * useApiClient().createTrip with an idempotency key, invalidates the trips
 * list, and replaces into the new trip's detail.
 *
 * Validation is inline: every invalid field is flagged at once
 * (validateTripFormFields), the list scrolls to the first invalid card, and a
 * field's error clears as soon as it is edited. Trip name and hotel city
 * auto-fill from the picked destination (and stop as soon as the user edits
 * them). Closing a dirty form asks before discarding.
 *
 * Controls mirror web's create form (apps/web/src/app/trips/new): dates come
 * from a bounded calendar (today … today+359, return after depart), airports
 * from the shared OurAirports typeahead, adults from a 1–9 select, and the
 * threshold input is constrained to a decimal number.
 *
 * With the multi_city_trips flag on, Multi-city is a third trip type: the
 * route fields give way to FlightLegsSection (2 to 6 flight rows), the body
 * sends `legs`, and the hotel card gains Check-in and Check-out, which follow
 * the first and last flight dates until edited.
 *
 * Opened by the chat assistant (`?from=chat`), it starts from what the user
 * already said and hands the trip back to the chat instead of creating it.
 * The assistant can't make a multi-city trip, so that type is not offered.
 */
import React from 'react';
import { View, Text, ScrollView, type ScrollViewInstance, StyleSheet, KeyboardAvoidingView, Platform, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { useTheme } from '@/lib/theme';
import { PAGE_GUTTER } from '@/lib/layout/page-gutter';
import { useApiClient } from '@/lib/api/provider';
import type { TripCreate } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { makeIdempotencyKey } from '@/lib/aurora';
import { type Cabin, chatTripFormSeed, defaultTripFormSeed, getChatTripForm } from '@/lib/chat-trip-form';
import { FARE_SETTINGS } from '@/lib/fare-settings';
import { findAirportByCode } from '@/lib/locations';
import {
  MAX_DATE_DAYS_OUT,
  addDaysIso,
  addLegRow,
  adjustReturnDate,
  defaultHotelDates,
  describeHotelOccupancy,
  firstMessage,
  hasNoErrors,
  hotelOccupancy,
  legsPayload,
  removeLegRow,
  setLegRow,
  routeFromLegs,
  sanitizeDecimal,
  startLegs,
  suggestTripName,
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
import { ToggleRow } from '@/components/aurora/toggle-row';
import { CollapsibleSection } from '@/components/aurora/collapsible-section';
import { AirportField } from '@/components/aurora/airport-field';
import { DateField } from '@/components/aurora/date-field';
import { SelectField } from '@/components/aurora/select-field';
import { FlightLegsSection } from '@/components/aurora/flight-legs-section';
import { useFeatures } from '@/components/use-features';
import { invalidateTripLists } from '@/lib/trip-queries';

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

export default function NewTripScreen(): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  const router = useRouter();
  const api = useApiClient();
  const queryClient = useQueryClient();
  const features = useFeatures();

  // Date pickers are bounded to [today, today + 359 days], like web.
  const today = React.useMemo(() => todayIso(), []);
  const maxDate = React.useMemo(() => addDaysIso(today, MAX_DATE_DAYS_OUT), [today]);

  const { from } = useLocalSearchParams<{ from?: string }>();
  const [chatForm] = React.useState(() => (from === 'chat' ? getChatTripForm() : null));
  // Same defaults as web's create form: out tomorrow, back in a week.
  const [seed] = React.useState(() =>
    chatForm ? chatTripFormSeed(chatForm.prefilled, todayIso()) : defaultTripFormSeed(todayIso()),
  );

  const [name, setName] = React.useState(seed.name);
  const [origin, setOrigin] = React.useState(seed.origin);
  const [destination, setDestination] = React.useState(seed.destination);
  const [tripType, setTripType] = React.useState<TripType>(seed.roundTrip ? 'round_trip' : 'one_way');
  const isRoundTrip = tripType === 'round_trip';
  const multiCity = tripType === 'multi_city';
  const [legs, setLegs] = React.useState<FlightLegRow[]>([]);
  const [departDate, setDepartDate] = React.useState(seed.departDate);
  const [returnDate, setReturnDate] = React.useState(seed.returnDate);
  const [adults, setAdults] = React.useState(seed.adults);

  const [flightEnabled, setFlightEnabled] = React.useState(true);
  const [flightExpanded, setFlightExpanded] = React.useState(false);
  const [cabin, setCabin] = React.useState<Cabin>(seed.cabin);
  const [nonStopOnly, setNonStopOnly] = React.useState(seed.nonStopOnly);
  const [includeBasicFares, setIncludeBasicFares] = React.useState(seed.includeBasicFares);
  const [includeAgencyFares, setIncludeAgencyFares] = React.useState(seed.includeAgencyFares);

  const [hotelEnabled, setHotelEnabled] = React.useState(true);
  const [hotelCity, setHotelCity] = React.useState(seed.hotelCity);
  // Multi-city stay: follows the first and last flight dates until edited.
  const [hotelCheckIn, setHotelCheckIn] = React.useState('');
  const [hotelCheckOut, setHotelCheckOut] = React.useState('');
  const stayTouched = React.useRef(false);

  const [threshold, setThreshold] = React.useState('');

  const [errors, setErrors] = React.useState<TripFormErrors>({});

  const scrollRef = React.useRef<ScrollViewInstance>(null);
  const cardYs = React.useRef<Partial<Record<ErrorCard, number>>>({});
  // Per-field offsets within their card, so a submit scrolls to the invalid
  // *field* (the details card is taller than small screens), not just its card.
  const fieldYs = React.useRef<Partial<Record<keyof TripFormErrors, number>>>({});
  // Multi-city rows: the section's offset in its card, and each row's in the section.
  const legRowYs = React.useRef<number[]>([]);

  // Last auto-filled values: the prefill only ever overwrites its own output,
  // and once the user has typed in a field themselves it never fires again —
  // deliberately clearing a prefilled value must not resurrect it.
  const autoName = React.useRef('');
  const autoCity = React.useRef('');
  const nameTouched = React.useRef(seed.name !== '');
  const cityTouched = React.useRef(seed.hotelCity !== '');

  const adultsCount = Math.min(9, Math.max(1, Number.parseInt(adults, 10) || 1));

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
    // Multi-city starts with two rows from the route so far; switching back
    // and forth keeps the rows already entered.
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

  // Multi-city names the trip after its first flight's destination and spans
  // the first to the last flight.
  const nameDestination = multiCity ? (legs[0]?.destination ?? '') : destination;
  const nameDepart = multiCity ? (legs[0]?.date ?? '') : departDate;
  const nameReturn = multiCity ? (legs[legs.length - 1]?.date ?? '') : returnDate;
  const nameRound = multiCity || isRoundTrip;

  // Prefill hotel city + trip name from the picked destination. Guarded so a
  // user-typed value is never overwritten — only '' or our own last fill is.
  React.useEffect(() => {
    const airport = findAirportByCode(nameDestination);
    if (!airport) return;
    const place = airport.city || airport.code;
    if (!cityTouched.current && (hotelCity === '' || hotelCity === autoCity.current)) {
      autoCity.current = place;
      setHotelCity(place);
      clearError('hotelCity');
    }
    const suggested = suggestTripName(place, nameDepart, nameReturn, nameRound);
    if (suggested && !nameTouched.current && (name === '' || name === autoName.current)) {
      autoName.current = suggested;
      setName(suggested);
      clearError('name');
    }
    // Reacts to trip-shape changes only; name/hotelCity are read through the
    // guards above and must not retrigger the prefill mid-edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nameDestination, nameDepart, nameReturn, nameRound]);

  // The Multi-city stay follows the first and last flight dates until edited.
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

  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const mutation = useMutation({
    mutationFn: async (): Promise<{ id: string } | null> => {
      const thresholdValue = Number.parseFloat(threshold);
      const occupancy = hotelOccupancy(adultsCount);
      // Multi-city sends its flights; the server fills the route from them.
      const route = multiCity
        ? routeFromLegs(legs)
        : {
            origin_airport: origin.trim().toUpperCase(),
            destination_code: destination.trim().toUpperCase(),
            is_round_trip: isRoundTrip,
            depart_date: departDate,
            return_date: isRoundTrip ? returnDate : null,
          };
      const body: TripCreate = {
        name: name.trim(),
        ...route,
        ...(multiCity ? { legs: legsPayload(legs) } : {}),
        adults: adultsCount,
        track_flights: flightEnabled,
        track_hotels: hotelEnabled,
        flight_prefs: flightEnabled
          ? {
              stops_mode: nonStopOnly ? 'nonstop' : 'any',
              cabin,
              include_basic_fares: includeBasicFares,
              include_agency_fares: includeAgencyFares,
            }
          : null,
        hotel_prefs: hotelEnabled
          ? {
              rooms: occupancy.rooms,
              adults_per_room: occupancy.adultsPerRoom,
              room_selection_mode: 'cheapest',
              city: hotelCity.trim(),
              ...(multiCity ? { check_in: hotelCheckIn, check_out: hotelCheckOut } : {}),
            }
          : null,
        notification_prefs: {
          threshold_type: 'trip_total',
          threshold_value: Number.isFinite(thresholdValue) ? thresholdValue : 0,
          notify_without_threshold: !Number.isFinite(thresholdValue) || thresholdValue <= 0,
          email_enabled: true,
        },
      };
      if (chatForm) {
        await chatForm.submit(body);
        return null;
      }
      const created = await api.createTrip(body, makeIdempotencyKey());
      return { id: created.id };
    },
    onSuccess: (created) => {
      if (!created) {
        // Back to the chat, where the assistant's reply is arriving, unless the
        // user closed the form while it was sending.
        if (mounted.current) router.back();
        return;
      }
      void invalidateTripLists(queryClient);
      router.replace(`/trip/${created.id}`);
    },
  });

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
      },
      today,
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

  function isDirty(): boolean {
    return (
      // Values the form filled in itself from the destination aren't the user's.
      (name !== seed.name && name !== autoName.current) ||
      origin !== seed.origin ||
      destination !== seed.destination ||
      (hotelCity !== seed.hotelCity && hotelCity !== autoCity.current) ||
      threshold !== '' ||
      departDate !== seed.departDate ||
      returnDate !== seed.returnDate ||
      adults !== seed.adults ||
      tripType !== (seed.roundTrip ? 'round_trip' : 'one_way') ||
      !flightEnabled ||
      !hotelEnabled ||
      cabin !== seed.cabin ||
      nonStopOnly !== seed.nonStopOnly ||
      includeBasicFares !== seed.includeBasicFares ||
      includeAgencyFares !== seed.includeAgencyFares
    );
  }

  function requestClose(): void {
    if (!isDirty()) {
      router.back();
      return;
    }
    const message = 'Your entries will be lost.';
    // window.confirm on web so the Expo web export (the sandbox/e2e
    // verification surface) can exercise the guard; Alert has no web impl.
    if (Platform.OS === 'web') {
      if (window.confirm(`Discard this trip?\n\n${message}`)) router.back();
      return;
    }
    Alert.alert('Discard this trip?', message, [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => router.back() },
    ]);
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
        ? 'Could not create trip. Please try again.'
        : null);

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: c.bg }]} edges={['bottom']}>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <SignBand
          title="Create new trip"
          back={{ label: 'Close', onPress: requestClose, testID: 'create-trip-close', icon: X }}
        />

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
                options={tripTypeOptions(!chatForm && (features.multiCityTrips || multiCity)).map((o) => ({ ...o, testID: `create-trip-type-${o.value}` }))}
                value={tripType}
                onChange={changeTripType}
                testID="create-trip-round-trip"
              />
              <View style={{ height: 14 }} />
              {multiCity ? (
                <View style={styles.legsWrap} onLayout={(e) => { fieldYs.current.legs = e.nativeEvent.layout.y; }}>
                  <FlightLegsSection
                    legs={legs}
                    errors={errors.legs}
                    minDate={today}
                    maxDate={maxDate}
                    testIDPrefix="create-trip"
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
                  testID="create-trip-origin-input"
                  accessibilityLabel="From (origin)"
                  error={errors.origin}
                />
              </View>
              <View style={styles.swapRow}>
                <Button
                  label="Swap"
                  icon={ArrowLeftRight}
                  variant="secondary"
                  onPress={swap}
                  testID="create-trip-swap"
                  accessibilityLabel="Swap origin and destination"
                />
              </View>
              <View style={styles.destinationFieldWrap} onLayout={(e) => { fieldYs.current.destination = e.nativeEvent.layout.y; }}>
                <AirportField
                  label="To"
                  value={destination}
                  onChangeText={(v) => { setDestination(v); clearError('destination'); }}
                  placeholder="Search airports…"
                  testID="create-trip-destination-input"
                  accessibilityLabel="To (destination)"
                  error={errors.destination}
                />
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
                    minDate={today}
                    maxDate={maxDate}
                    placeholder="Select date"
                    testID="create-trip-depart-input"
                    accessibilityLabel="Departure date"
                    error={errors.departDate}
                  />
                </View>
                {isRoundTrip ? (
                  <View style={styles.dateCol}>
                    <DateField
                      label="Return"
                      value={returnDate}
                      onChange={(iso) => { setReturnDate(iso); clearError('returnDate'); }}
                      minDate={departDate ? addDaysIso(departDate, 1) : today}
                      maxDate={maxDate}
                      initialMonthDate={departDate || undefined}
                      placeholder="Select date"
                      testID="create-trip-return-input"
                      accessibilityLabel="Return date"
                      error={errors.returnDate}
                    />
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
                testID="create-trip-adults"
              />
              <View onLayout={(e) => { fieldYs.current.name = e.nativeEvent.layout.y; }}>
                <FormField
                  label="Trip name"
                  value={name}
                  onChangeText={(v) => { nameTouched.current = true; setName(v); clearError('name'); }}
                  placeholder="Summer in Bend"
                  testID="create-trip-name-input"
                  autoCapitalize="words"
                  maxLength={100}
                  error={errors.name}
                />
              </View>
            </AuroraCard>
          </View>

          <View onLayout={(e) => { cardYs.current.flight = e.nativeEvent.layout.y; }}>
            <AuroraCard style={styles.card}>
              <CollapsibleSection
                title="Flight preferences"
                enabled={flightEnabled}
                onEnabledChange={(v) => { setFlightEnabled(v); clearError('tracking'); }}
                expanded={flightExpanded}
                onToggleExpanded={() => setFlightExpanded((e) => !e)}
                testID="create-trip-flight-prefs"
              >
                <Text style={[styles.subLabel, { color: c.ink, fontFamily: tokens.font[700] }]}>Cabin</Text>
                <SegmentedControl options={CABIN_OPTIONS} value={cabin} onChange={setCabin} testID="create-trip-cabin" />
                <View style={{ height: 6 }} />
                <ToggleRow title="Non-stop only" subtitle="Only track non-stop flights" value={nonStopOnly} onValueChange={setNonStopOnly} testID="create-trip-nonstop" />
                <ToggleRow title={FARE_SETTINGS.basic.title} subtitle={FARE_SETTINGS.basic.hint} value={includeBasicFares} onValueChange={setIncludeBasicFares} testID="create-trip-basic-fares" />
                <ToggleRow title={FARE_SETTINGS.agencies.title} subtitle={FARE_SETTINGS.agencies.hint} value={includeAgencyFares} onValueChange={setIncludeAgencyFares} testID="create-trip-agency-fares" />
              </CollapsibleSection>
              {errors.tracking ? (
                <Text testID="create-trip-tracking-error" style={[styles.errorText, { color: c.stop, fontFamily: tokens.font[700], marginTop: 6 }]}>
                  {errors.tracking}
                </Text>
              ) : null}
            </AuroraCard>
          </View>

          <View onLayout={(e) => { cardYs.current.hotel = e.nativeEvent.layout.y; }}>
            <AuroraCard style={styles.card}>
              <ToggleRow
                title="Hotel tracking"
                subtitle={
                  hotelEnabled
                    ? `Cheapest room · ${describeHotelOccupancy(adultsCount)}`
                    : 'Off — this trip tracks flight prices only'
                }
                value={hotelEnabled}
                onValueChange={(v) => { setHotelEnabled(v); clearError('tracking'); clearError('hotelCity'); }}
                testID="create-trip-hotel-prefs"
              />
              {hotelEnabled ? (
                <View style={styles.hotelCity} onLayout={(e) => { fieldYs.current.hotelCity = e.nativeEvent.layout.y; }}>
                  <FormField
                    label="Hotel city"
                    value={hotelCity}
                    onChangeText={(v) => { cityTouched.current = true; setHotelCity(v); clearError('hotelCity'); }}
                    placeholder="Maui"
                    testID="create-trip-hotel-city-input"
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
                          minDate={today}
                          maxDate={maxDate}
                          initialMonthDate={legs[0]?.date || undefined}
                          placeholder="Select date"
                          testID="create-trip-hotel-check-in"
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
                          minDate={hotelCheckIn ? addDaysIso(hotelCheckIn, 1) : today}
                          maxDate={maxDate}
                          initialMonthDate={hotelCheckIn || undefined}
                          placeholder="Select date"
                          testID="create-trip-hotel-check-out"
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
          </AuroraCard>

          {submitError ? (
            <Text testID="create-trip-error" style={[styles.errorText, { color: c.stop, fontFamily: tokens.font[700], marginBottom: 12 }]}>
              {submitError}
            </Text>
          ) : null}

          <View style={styles.footer}>
            <View style={styles.footerBtn}>
              <Button label="Cancel" variant="secondary" onPress={requestClose} testID="create-trip-cancel" />
            </View>
            <View style={styles.footerBtn}>
              <Button
                label="Create trip"
                onPress={onSubmit}
                loading={mutation.isPending}
                testID="create-trip-submit"
                accessibilityLabel="Create trip"
              />
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  detailsCardWrap: { zIndex: 20, elevation: 20 },
  // Static stacking order so each airport dropdown paints over the
  // sibling fields below it (the onLayout wrappers would otherwise
  // reset the fields' own zIndex raise to source order).
  originFieldWrap: { zIndex: 6, elevation: 6 },
  destinationFieldWrap: { zIndex: 5, elevation: 5 },
  legsWrap: { zIndex: 6, elevation: 6 },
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
