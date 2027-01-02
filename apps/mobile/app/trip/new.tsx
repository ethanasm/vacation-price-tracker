/**
 * Create-trip modal. Grouped Aurora form: Trip details (trip-type segmented
 * control, From/⇄/To with airport typeahead, calendar date pickers, adults
 * select, auto-suggested trip name), collapsible Flight preferences, a Hotel
 * tracking card, and a price alert card. Submits a TripCreate body via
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
 * from one bounded calendar (today … today+359, return after depart) and start
 * empty, airports from the shared OurAirports typeahead, adults from a 1–9
 * select, and the price alert is on for any drop until changed.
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
import { View, Text, type ScrollViewInstance, StyleSheet, Platform, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { useTheme } from '@/lib/theme';
import { PAGE_GUTTER } from '@/lib/layout/page-gutter';
import { useApiClient } from '@/lib/api/provider';
import type { TripCreate } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { makeIdempotencyKey } from '@/lib/aurora';
import { chatTripFormSeed, defaultTripFormSeed, getChatTripForm } from '@/lib/chat-trip-form';
import { withTypedAirline } from '@/lib/airlines';
import { findAirportByCode } from '@/lib/locations';
import { flightSummary, minStars, MIN_STAR_RATING_ANY, type HotelFilters } from '@/lib/trip-filters';
import {
  adjustReturnDate,
  DEFAULT_ALERT,
  MAX_DATE_DAYS_OUT,
  addDaysIso,
  addLegRow,
  alertPayload,
  defaultHotelDates,
  firstMessage,
  hasNoErrors,
  hotelOccupancy,
  legsPayload,
  removeLegRow,
  setLegRow,
  routeFromLegs,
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
import { ButtonRow } from '@/components/aurora/button-row';
import { AuroraCard, Button, SegmentedControl, SignBand } from '@/components/aurora';
import { KeyboardScrollView, useSheetTop } from '@/components/keyboard-scroll';
import { FormField } from '@/components/aurora/form-field';
import { ToggleRow } from '@/components/aurora/toggle-row';
import { FlightFiltersFields, type FlightFilterForm } from '@/components/aurora/flight-filters-fields';
import { HotelFiltersFields } from '@/components/aurora/hotel-filters-fields';
import { CollapsibleSection } from '@/components/aurora/collapsible-section';
import { AirportField } from '@/components/aurora/airport-field';
import { DateField } from '@/components/aurora/date-field';
import { DateRangeField } from '@/components/aurora/date-range-field';
import { PriceAlertCard } from '@/components/aurora/price-alert-card';
import { SelectField } from '@/components/aurora/select-field';
import { FlightLegsSection } from '@/components/aurora/flight-legs-section';
import { NewTripScreen } from '@/components/journeys/new-trip-screen';
import { PinpointsStart } from '@/components/journeys/pinpoints-start';
import { PageWait } from '@/components/journeys/page-wait';
import { useFeatures } from '@/components/use-features';
import { invalidateTripLists } from '@/lib/trip-queries';

// 1–9 adults, matching the API bound and web's traveler select.
const ADULT_OPTIONS = Array.from({ length: 9 }, (_, i) => ({
  value: String(i + 1),
  label: i === 0 ? '1 Adult' : `${i + 1} Adults`,
}));

/** Which form card a validation error belongs to, for scroll-to-first-error. */
type ErrorCard = 'details' | 'flight' | 'hotel' | 'alert';
const ERROR_CARD: Record<keyof TripFormErrors, ErrorCard> = {
  name: 'details',
  origin: 'details',
  destination: 'details',
  departDate: 'details',
  returnDate: 'details',
  legs: 'details',
  tracking: 'flight',
  airlines: 'flight',
  hotelCity: 'hotel',
  hotelCheckIn: 'hotel',
  hotelCheckOut: 'hotel',
  alertPrice: 'alert',
};

/** Release 1's form (`journeys_v2`), or this one: always when the chat asks for it. */
export default function NewTripRoute(): React.JSX.Element {
  const { from, ...asked } = useLocalSearchParams<{ from?: string; continue?: string; draft?: string; pinpoints?: string }>();
  const { ready, journeysV2 } = useFeatures();
  if (from === 'chat') return <NewTripForm />;
  if (!ready) return <PageWait title="New trip" />;
  if (asked.pinpoints && journeysV2) return <PinpointsStart />;
  return <ChosenForm journeysV2={journeysV2} mode={asked.draft ? 'draft' : asked.continue ? 'continue' : 'new'} />;
}

/** A switch that changes while someone is typing waits for the next visit. */
function ChosenForm({ mode, ...now }: { journeysV2: boolean; mode: 'draft' | 'continue' | 'new' }): React.JSX.Element {
  const [journeysV2] = React.useState(now.journeysV2);
  return journeysV2 ? <NewTripScreen key={mode} mode={mode} /> : <NewTripForm />;
}

function NewTripForm(): React.JSX.Element {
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
  const [seed] = React.useState(() =>
    chatForm ? chatTripFormSeed(chatForm.prefilled, todayIso()) : defaultTripFormSeed(),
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
  const [seedFilters] = React.useState<FlightFilterForm>({
    cabin: seed.cabin,
    stopsMode: seed.stopsMode,
    airlines: seed.airlines,
    airlineText: '',
    includeBasicFares: seed.includeBasicFares,
    includeAgencyFares: seed.includeAgencyFares,
  });
  const [flightFilters, setFlightFilters] = React.useState(seedFilters);

  const hasPrefilledHotel =
    seed.hotelCity !== '' ||
    seed.rooms !== null ||
    seed.minStarRating !== MIN_STAR_RATING_ANY ||
    seed.roomTypes.length > 0 ||
    seed.views.length > 0;
  const [hotelEnabled, setHotelEnabled] = React.useState(seed.roundTrip || hasPrefilledHotel);
  const hotelEnabledTouched = React.useRef(hasPrefilledHotel);
  const [hotelCity, setHotelCity] = React.useState(seed.hotelCity);
  // Multi-city / one-way stay: follows the flight dates until edited.
  const [customStay, setCustomStay] = React.useState<{ checkIn?: string; checkOut?: string }>(() => seed.hotelStay ?? {});
  const defaultStay = defaultHotelDates(multiCity ? legs : [{ origin, destination, date: departDate }]);
  const hotelCheckIn = customStay.checkIn ?? defaultStay.checkIn;
  const rawCheckOut = customStay.checkOut ?? defaultStay.checkOut;
  const hotelCheckOut =
    !customStay.checkOut && hotelCheckIn && rawCheckOut && rawCheckOut <= hotelCheckIn
      ? addDaysIso(hotelCheckIn, 1)
      : rawCheckOut;
  // The rooms follow the number of travelers until someone picks their own.
  const [rooms, setRooms] = React.useState(seed.rooms);
  const [hotelPicks, setHotelPicks] = React.useState({
    minStarRating: seed.minStarRating,
    roomTypes: seed.roomTypes,
    views: seed.views,
  });

  const [alert, setAlert] = React.useState(DEFAULT_ALERT);

  const [errors, setErrors] = React.useState<TripFormErrors>({});

  const scrollRef = React.useRef<ScrollViewInstance>(null);
  const { sheetTop, onLayout } = useSheetTop();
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

  const hotelFilters = { ...(rooms ?? hotelOccupancy(adultsCount)), ...hotelPicks };

  function changeHotelFilters(next: HotelFilters): void {
    const { rooms: count, adultsPerRoom, ...picks } = next;
    if (count !== hotelFilters.rooms || adultsPerRoom !== hotelFilters.adultsPerRoom) {
      setRooms({ rooms: count, adultsPerRoom });
    }
    setHotelPicks(picks);
  }

  function clearError(field: keyof TripFormErrors): void {
    setErrors((current) => (current[field] ? { ...current, [field]: undefined } : current));
  }

  function clearLegError(index: number): void {
    setErrors((current) =>
      current.legs?.[index] ? { ...current, legs: current.legs.map((e, i) => (i === index ? undefined : e)) } : current,
    );
  }

  function changeTripType(next: TripType): void {
    const prev = tripType;
    setTripType(next);
    // Multi-city starts with two rows from the route so far; switching back
    // and forth keeps the rows already entered.
    if (next === 'multi_city' && legs.length === 0) setLegs(startLegs(origin, destination, departDate));
    // Switching to One-way defaults hotel tracking off unless the user toggled it.
    if (!hotelEnabledTouched.current) {
      if (next === 'one_way') setHotelEnabled(false);
      else if (prev === 'one_way') setHotelEnabled(true);
    }
    clearError('returnDate');
    clearError('legs');
    clearError('hotelCheckIn');
    clearError('hotelCheckOut');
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

  function changeDates(depart: string, returns: string): void {
    setDepartDate(depart);
    setReturnDate(returns);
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

  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const mutation = useMutation({
    mutationFn: async (): Promise<{ id: string } | null> => {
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
              stops_mode: flightFilters.stopsMode,
              airlines: withTypedAirline(flightFilters.airlines, flightFilters.airlineText),
              cabin: flightFilters.cabin,
              include_basic_fares: flightFilters.includeBasicFares,
              include_agency_fares: flightFilters.includeAgencyFares,
            }
          : null,
        hotel_prefs: hotelEnabled
          ? {
              rooms: hotelFilters.rooms,
              adults_per_room: hotelFilters.adultsPerRoom,
              min_star_rating: minStars(hotelFilters.minStarRating),
              preferred_room_types: hotelFilters.roomTypes,
              preferred_views: hotelFilters.views,
              room_selection_mode: 'cheapest',
              city: hotelCity.trim(),
              ...(multiCity || tripType === 'one_way'
                ? { check_in: hotelCheckIn || null, check_out: hotelCheckOut || null }
                : {}),
            }
          : null,
        notification_prefs: alertPayload(alert),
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
        airlineText: flightFilters.airlineText,
        hotelEnabled,
        hotelCity,
        hotelCheckIn,
        hotelCheckOut,
        alert,
      },
      today,
    );
    setErrors(next);
    if (!hasNoErrors(next)) {
      if (next.airlines) setFlightExpanded(true);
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
      alert.price !== '' ||
      alert.enabled !== DEFAULT_ALERT.enabled ||
      alert.type !== DEFAULT_ALERT.type ||
      departDate !== seed.departDate ||
      returnDate !== seed.returnDate ||
      adults !== seed.adults ||
      tripType !== (seed.roundTrip ? 'round_trip' : 'one_way') ||
      !flightEnabled ||
      !hotelEnabled ||
      rooms !== seed.rooms ||
      JSON.stringify(flightFilters) !== JSON.stringify(seedFilters) ||
      hotelPicks.minStarRating !== seed.minStarRating ||
      hotelPicks.roomTypes.join() !== seed.roomTypes.join() ||
      hotelPicks.views.join() !== seed.views.join()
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
    <SafeAreaView style={[styles.fill, { backgroundColor: c.bg }]} edges={['bottom']} onLayout={onLayout}>
        <SignBand
          title="Create new trip"
          back={{ label: 'Close', onPress: requestClose, testID: 'create-trip-close', icon: X }}
        />

        <KeyboardScrollView
          ref={scrollRef}
          contentContainerStyle={[styles.scroll, { paddingHorizontal: PAGE_GUTTER[widthClass] }]}
          sheetTop={sheetTop}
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
                  onChangeText={(v) => { setOrigin(v); clearError('origin'); clearError('destination'); }}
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
                onLayout={(e) => {
                  fieldYs.current.departDate = e.nativeEvent.layout.y;
                  fieldYs.current.returnDate = e.nativeEvent.layout.y;
                }}
              >
                {isRoundTrip ? (
                  <DateRangeField
                    departDate={departDate}
                    returnDate={returnDate}
                    onChange={changeDates}
                    minDate={today}
                    maxDate={maxDate}
                    departError={errors.departDate}
                    returnError={errors.returnDate}
                    testIDPrefix="create-trip"
                  />
                ) : (
                  <>
                    <DateField
                      label="Depart"
                      value={departDate}
                      onChange={(iso) => changeDates(iso, adjustReturnDate(departDate, iso, returnDate, maxDate))}
                      minDate={today}
                      maxDate={maxDate}
                      testID="create-trip-depart-input"
                      accessibilityLabel="Departure date"
                      error={errors.departDate}
                    />
                  </>
                )}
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
                summary={flightSummary(flightFilters)}
              >
                <FlightFiltersFields value={flightFilters} onChange={(next) => { setFlightFilters(next); clearError('airlines'); }} airlineError={errors.airlines} testIDPrefix="create-trip" />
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
                    ? 'The cheapest hotel that matches'
                    : 'Off — this trip tracks flight prices only'
                }
                value={hotelEnabled}
                onValueChange={(v) => {
                  hotelEnabledTouched.current = true;
                  setHotelEnabled(v);
                  clearError('tracking');
                  clearError('hotelCity');
                }}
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
                  {multiCity || tripType === 'one_way' ? (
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
                            setCustomStay((prev) => ({
                              checkIn: iso,
                              checkOut:
                                (prev.checkOut ?? defaultStay.checkOut) && (prev.checkOut ?? defaultStay.checkOut) <= iso
                                  ? addDaysIso(iso, 1)
                                  : prev.checkOut,
                            }));
                            clearError('hotelCheckIn');
                            clearError('hotelCheckOut');
                          }}
                          minDate={today}
                          maxDate={maxDate}
                          initialMonthDate={(multiCity ? legs[0]?.date : departDate) || undefined}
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
                            setCustomStay((prev) => ({ ...prev, checkOut: iso }));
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
                  <HotelFiltersFields
                    value={hotelFilters}
                    onChange={changeHotelFilters}
                    travelers={adultsCount}
                    testIDPrefix="create-trip"
                  />
                </View>
              ) : null}
            </AuroraCard>
          </View>

          <View onLayout={(e) => { cardYs.current.alert = e.nativeEvent.layout.y; }}>
            <PriceAlertCard
              value={alert}
              onChange={(next) => { setAlert(next); clearError('alertPrice'); }}
              error={errors.alertPrice}
              trackFlights={flightEnabled}
              trackHotels={hotelEnabled}
              testIDPrefix="create-trip"
            />
          </View>

          {submitError ? (
            <Text testID="create-trip-error" style={[styles.errorText, { color: c.stop, fontFamily: tokens.font[700], marginBottom: 12 }]}>
              {submitError}
            </Text>
          ) : null}

          <ButtonRow>
            <Button label="Cancel" variant="secondary" onPress={requestClose} testID="create-trip-cancel" />
            <Button
              label="Create trip"
              onPress={onSubmit}
              loading={mutation.isPending}
              testID="create-trip-submit"
              accessibilityLabel="Create trip"
            />
          </ButtonRow>
        </KeyboardScrollView>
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
});
