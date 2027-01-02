/**
 * Pure form → TripUpdate mapping for the edit-trip screen (app/trip/[id]/edit.tsx).
 * Lives in lib/ (not the screen) so the preservation invariant — pref fields the
 * mobile form doesn't expose must round-trip from the loaded trip unchanged —
 * is locked by unit tests under the lib/** coverage gate.
 */
import type { components } from './api/types';
import {
  alertPayload,
  hotelOccupancy,
  isCustomStay,
  legsPayload,
  routeFromLegs,
  suggestTripName,
  tripTypeOfLegs,
  type AlertForm,
  type FlightLegRow,
  type RoomsChoice,
  type TripType,
} from './trip-form';
import { findAirportByCode } from './locations';
import { minStars, type StopsMode } from './trip-filters';

type TripDetail = components['schemas']['TripDetail'];
type TripUpdate = components['schemas']['TripUpdate'];
type CabinClass = components['schemas']['CabinClass'];

export interface TripEditForm {
  name: string;
  origin: string;
  destination: string;
  departDate: string;
  isRoundTrip: boolean;
  tripType: TripType;
  returnDate: string;
  /** The flight rows, read only for Multi-city. */
  legs: FlightLegRow[];
  /** Hotel stay, sent for Multi-city and One-way. */
  hotelCheckIn?: string;
  hotelCheckOut?: string;
  adults: string;
  flightEnabled: boolean;
  cabin: CabinClass;
  stopsMode: StopsMode;
  airlines: string[];
  includeBasicFares: boolean;
  includeAgencyFares: boolean;
  hotelEnabled: boolean;
  hotelCity: string;
  /** Rooms picked on this screen; null keeps or resizes the saved ones (editedRooms). */
  rooms: RoomsChoice | null;
  minStarRating: string;
  roomTypes: string[];
  views: string[];
  alert: AlertForm;
}

/** The saved alert as the card shows it: a blank price when any drop alerts. */
export function seedAlert(trip: Pick<TripDetail, 'notification_prefs'>): AlertForm {
  const prefs = trip.notification_prefs;
  const value = prefs && !prefs.notify_without_threshold ? Number.parseFloat(prefs.threshold_value) : 0;
  return {
    enabled: prefs?.email_enabled ?? true,
    type: prefs?.threshold_type ?? 'trip_total',
    price: value > 0 ? String(value) : '',
  };
}

/**
 * The hotel rooms an edit saves. They follow the number of travelers until
 * someone picks their own, and then they stay, unless they no longer fit everyone.
 */
export function editedRooms(
  trip: Pick<TripDetail, 'adults' | 'hotel_prefs'>,
  adults: number,
): RoomsChoice {
  const saved = trip.hotel_prefs;
  const suggested = hotelOccupancy(adults);
  if (!saved) return suggested;
  const before = hotelOccupancy(trip.adults);
  const rooms = saved.rooms ?? 1;
  const adultsPerRoom = saved.adults_per_room ?? 2;
  const chosen = rooms !== before.rooms || adultsPerRoom !== before.adultsPerRoom;
  const sameTravelers = adults === trip.adults;
  return sameTravelers || (chosen && rooms * adultsPerRoom >= adults) ? { rooms, adultsPerRoom } : suggested;
}

/**
 * The trip type the edit form opens with: Multi-city when the saved legs are
 * not a plain round trip or one-way, else what the legs (or, without legs,
 * the trip's round-trip flag) say.
 */
export function tripTypeForTrip(trip: Pick<TripDetail, 'legs' | 'is_round_trip'>): TripType {
  const legs = trip.legs ?? [];
  if (legs.length > 0) return tripTypeOfLegs(legs);
  return trip.is_round_trip ? 'round_trip' : 'one_way';
}

/** The saved legs as form rows, in order. */
export function formLegsFromTrip(trip: Pick<TripDetail, 'legs'>): FlightLegRow[] {
  return [...(trip.legs ?? [])]
    .sort((a, b) => a.position - b.position)
    .map((leg) => ({ origin: leg.origin, destination: leg.destination, date: leg.depart_date }));
}

/** The saved trip's flights as rows; a trip saved without legs has its first flight only. */
function savedRows(trip: Pick<TripDetail, 'legs' | 'origin_airport' | 'destination_code' | 'depart_date'>): FlightLegRow[] {
  const rows = formLegsFromTrip(trip);
  return rows.length > 0 ? rows : [{ origin: trip.origin_airport, destination: trip.destination_code, date: trip.depart_date }];
}

/** The saved hotel stay when the user moved it off the flight dates; null when it follows them. */
export function savedCustomStay(trip: TripDetail): { checkIn: string; checkOut: string } | null {
  const { check_in: checkIn, check_out: checkOut } = trip.hotel_prefs ?? {};
  if (!checkIn || !checkOut) return null;
  const stay = { checkIn, checkOut };
  return isCustomStay(stay, savedRows(trip)) ? stay : null;
}

/** The trip's name when it is the one the form suggested, so it can follow new dates; '' for a typed name. */
export function savedAutoName(trip: TripDetail): string {
  const multiCity = tripTypeForTrip(trip) === 'multi_city';
  const rows = savedRows(trip);
  const airport = findAirportByCode(multiCity ? rows[0].destination : trip.destination_code);
  if (!airport) return '';
  const suggested = suggestTripName(
    airport.city || airport.code,
    multiCity ? rows[0].date : trip.depart_date,
    multiCity ? rows[rows.length - 1].date : (trip.return_date ?? ''),
    tripTypeForTrip(trip) !== 'one_way',
  );
  return trip.name.trim() === suggested ? suggested : '';
}

/** The flights the form describes, as rows: the Multi-city rows, or the round trip's or one-way's. */
function formRows(form: TripEditForm, isRoundTrip: boolean): FlightLegRow[] {
  if (form.tripType === 'multi_city') return form.legs;
  const out = { origin: form.origin, destination: form.destination, date: form.departDate };
  if (!isRoundTrip) return [out];
  return [out, { origin: form.destination, destination: form.origin, date: form.returnDate }];
}

function sameLegs(a: { origin: string; destination: string; depart_date: string }[], b: typeof a): boolean {
  return (
    a.length === b.length &&
    a.every((leg, i) => leg.origin === b[i].origin && leg.destination === b[i].destination && leg.depart_date === b[i].depart_date)
  );
}

/**
 * Build the PATCH body from the form. The mobile form edits a subset of each
 * prefs object — untouched fields start from the trip's saved prefs so they
 * round-trip unchanged, and a disabled section omits its prefs object entirely
 * (the API keeps existing prefs when the key is absent) so saved preferences
 * survive a re-enable.
 */
export function buildTripUpdate(trip: TripDetail, form: TripEditForm): TripUpdate {
  // The switch drives the trip type; the return-date guard is defensive, since
  // validation already rejects a round trip without a return date.
  const multiCity = form.tripType === 'multi_city';
  const isRoundTrip = form.tripType === 'round_trip' && form.isRoundTrip && form.returnDate.trim().length > 0;
  // API bounds: 1–9 adults.
  const adults = Math.min(9, Math.max(1, Number.parseInt(form.adults, 10) || 1));

  // Every edit sends its flights as legs, so a route change never reaches the
  // server's old-build refusal. Unchanged Multi-city legs are the exception:
  // they and the route stay out, so renaming still works while Multi-city is
  // turned off (any multi-city legs are refused then).
  const rows = formRows(form, isRoundTrip);
  const legs = legsPayload(rows);
  const savedLegs = legsPayload(formLegsFromTrip(trip));
  const route = multiCity
    ? routeFromLegs(rows)
    : {
        origin_airport: form.origin.trim().toUpperCase(),
        destination_code: form.destination.trim().toUpperCase(),
        is_round_trip: isRoundTrip,
        depart_date: form.departDate.trim(),
        return_date: isRoundTrip ? form.returnDate.trim() : null,
      };
  const keepRoute = multiCity && sameLegs(legs, savedLegs);

  const body: TripUpdate = {
    name: form.name.trim(),
    ...(keepRoute ? {} : { ...route, legs }),
    adults,
    track_flights: form.flightEnabled,
    track_hotels: form.hotelEnabled,
    notification_prefs: alertPayload(form.alert, seedAlert(trip).price),
  };
  if (form.flightEnabled) {
    const existing = trip.flight_prefs;
    body.flight_prefs = {
      airlines: form.airlines,
      stops_mode: form.stopsMode,
      max_stops: existing?.max_stops ?? null,
      cabin: form.cabin,
      include_basic_fares: form.includeBasicFares,
      include_agency_fares: form.includeAgencyFares,
    };
  }
  if (form.hotelEnabled) {
    const existing = trip.hotel_prefs;
    const { rooms, adultsPerRoom } = form.rooms ?? editedRooms(trip, adults);
    body.hotel_prefs = {
      rooms,
      adults_per_room: adultsPerRoom,
      city: form.hotelCity.trim(),
      room_selection_mode: existing?.room_selection_mode ?? 'cheapest',
      preferred_room_types: form.roomTypes,
      preferred_views: form.views,
      min_star_rating: minStars(form.minStarRating),
      // Multi-city and one-way trips set their own stay; round trips use the flight dates.
      check_in: multiCity || form.tripType === 'one_way' ? (form.hotelCheckIn ?? '').trim() || null : null,
      check_out: multiCity || form.tripType === 'one_way' ? (form.hotelCheckOut ?? '').trim() || null : null,
    };
  }
  return body;
}

/** The route fields a saved pick depends on. */
export interface RouteFields {
  origin: string;
  destination: string;
  departDate: string;
  returnDate: string;
}

/**
 * The changed fields that would clear a saved pick, in form order: an airport
 * when either flight is picked, a date when that date's flight is picked.
 */
export function pickNoteFields(
  trip: Pick<TripDetail, 'legs'>,
  saved: RouteFields,
  edited: RouteFields,
): (keyof RouteFields)[] {
  const legs = trip.legs ?? [];
  const departurePicked = Boolean(legs[0]?.picked_key);
  const returnPicked = Boolean(legs[1]?.picked_key);
  const changed = (field: keyof RouteFields) => saved[field] !== edited[field];
  const fields: (keyof RouteFields)[] = [];
  if ((departurePicked || returnPicked) && changed('origin')) fields.push('origin');
  if ((departurePicked || returnPicked) && changed('destination')) fields.push('destination');
  if (departurePicked && changed('departDate')) fields.push('departDate');
  if (returnPicked && changed('returnDate')) fields.push('returnDate');
  return fields;
}

/**
 * Per Multi-city row: true when the row changed and its saved flight has a
 * pick, which the change clears. Rows past the saved legs have no pick.
 */
export function legPickNotes(trip: Pick<TripDetail, 'legs'>, rows: FlightLegRow[]): boolean[] {
  const saved = [...(trip.legs ?? [])].sort((a, b) => a.position - b.position);
  return rows.map((row, i) => {
    const leg = saved[i];
    if (!leg?.picked_key) return false;
    return (
      row.origin.trim().toUpperCase() !== leg.origin ||
      row.destination.trim().toUpperCase() !== leg.destination ||
      row.date.trim() !== leg.depart_date
    );
  });
}
