/**
 * Pure date + validation helpers behind the trip create/edit forms
 * (app/trip/new.tsx, app/trip/[id]/edit.tsx) and the Aurora DateField
 * calendar. Mirrors web's trip-form constraints
 * (apps/web/src/components/trip-form/validation.ts): 3-letter IATA codes,
 * departure within [today, today + 359 days], return strictly after
 * departure. Lives in lib/ so the rules sit under the coverage gate.
 */
import { AIRLINE_NOT_FOUND, airlineCode } from './airlines';

export const MAX_DATE_DAYS_OUT = 359;

export const AIRPORT_CODE_RE = /^[A-Z]{3}$/;

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Format a Date as local YYYY-MM-DD. */
export function isoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Parse YYYY-MM-DD to a local-midnight Date; null for malformed/impossible dates. */
export function parseIsoDate(iso: string): Date | null {
  if (!ISO_DATE_RE.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  // new Date() silently rolls over out-of-range parts (2026-02-30 → Mar 2);
  // reject those instead of accepting the shifted date.
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
    return null;
  }
  return date;
}

/** Today's date as local YYYY-MM-DD. */
export function todayIso(): string {
  return isoDate(new Date());
}

/** Add (or subtract) whole days to a YYYY-MM-DD date. */
export function addDaysIso(iso: string, days: number): string {
  const date = parseIsoDate(iso);
  if (!date) return iso;
  date.setDate(date.getDate() + days);
  return isoDate(date);
}

/** Short display form for a picked date: '2026-08-22' → 'Aug 22, 2026'. */
export function formatDisplayDate(iso: string): string {
  const date = parseIsoDate(iso);
  if (!date) return iso;
  return `${MONTHS[date.getMonth()].slice(0, 3)} ${date.getDate()}, ${date.getFullYear()}`;
}

/** Calendar header label: (2026, 7) → 'August 2026'. `month` is 0-based. */
export function monthLabel(year: number, month: number): string {
  return `${MONTHS[month]} ${year}`;
}

/** Six weeks: enough for any month, so every month's grid is the same height. */
export const MONTH_GRID_CELLS = 42;

/**
 * Day-of-month cells for one calendar month, Sunday-aligned: leading and
 * trailing `null`s pad the grid to six whole weeks (always 42 cells), so the
 * calendar sheet keeps its height and its month buttons stay put while you
 * step through months. `month` is 0-based.
 */
export function monthGrid(year: number, month: number): (number | null)[] {
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (number | null)[] = [];
  for (let i = 0; i < firstWeekday; i += 1) cells.push(null);
  for (let day = 1; day <= daysInMonth; day += 1) cells.push(day);
  while (cells.length < MONTH_GRID_CELLS) cells.push(null);
  return cells;
}

/**
 * The month a calendar opens on: the picked date's, else the caller's
 * (`initialIso`, e.g. the departure for the return date), else the earliest
 * allowed. Clamped into [minIso, maxIso], so it is always a month the
 * steppers and the month list can reach.
 */
export function calendarStartMonth(
  valueIso: string,
  initialIso: string,
  minIso: string,
  maxIso: string,
): { year: number; month: number } {
  const seed = parseIsoDate(valueIso) ?? parseIsoDate(initialIso) ?? parseIsoDate(minIso) ?? new Date();
  let n = seed.getFullYear() * 12 + seed.getMonth();
  const min = parseIsoDate(minIso);
  const max = parseIsoDate(maxIso);
  if (max) n = Math.min(n, max.getFullYear() * 12 + max.getMonth());
  if (min) n = Math.max(n, min.getFullYear() * 12 + min.getMonth());
  return { year: Math.floor(n / 12), month: n % 12 };
}

/** Three-letter month name for a 0-based month ("Aug"). */
export function shortMonthName(month: number): string {
  return MONTHS[month].slice(0, 3);
}

/**
 * Every month that has a day inside [minIso, maxIso], grouped by year in
 * order: the calendar's month list, so any month in range is one tap away.
 */
export function monthsByYear(minIso: string, maxIso: string): { year: number; months: number[] }[] {
  const min = parseIsoDate(minIso);
  const max = parseIsoDate(maxIso);
  if (!min || !max || minIso > maxIso) return [];
  const groups: { year: number; months: number[] }[] = [];
  const last = max.getFullYear() * 12 + max.getMonth();
  for (let n = min.getFullYear() * 12 + min.getMonth(); n <= last; n += 1) {
    const year = Math.floor(n / 12);
    const month = n % 12;
    const group = groups[groups.length - 1];
    if (group && group.year === year) group.months.push(month);
    else groups.push({ year, months: [month] });
  }
  return groups;
}

/** Step a (year, 0-based month) pair by `delta` months. */
export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const total = year * 12 + month + delta;
  return { year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 };
}

/** True when some day of (year, month) falls inside [minIso, maxIso]. */
export function monthInRange(year: number, month: number, minIso: string, maxIso: string): boolean {
  const monthStart = isoDate(new Date(year, month, 1));
  const monthEnd = isoDate(new Date(year, month + 1, 0));
  return monthEnd >= minIso && monthStart <= maxIso;
}

/**
 * Keep only characters that form a non-negative decimal number: digits and a
 * single '.' — the type constraint behind the threshold field, where the
 * numeric soft keyboard still exposes separators and paste is unrestricted.
 */
export function sanitizeDecimal(text: string): string {
  const cleaned = text.replace(/[^0-9.]/g, '');
  const firstDot = cleaned.indexOf('.');
  if (firstDot === -1) return cleaned;
  return `${cleaned.slice(0, firstDot + 1)}${cleaned.slice(firstDot + 1).replace(/\./g, '')}`;
}

export type TripType = 'round_trip' | 'one_way' | 'multi_city';

/** One flight row of a Multi-city form. `date` is YYYY-MM-DD or ''. */
export interface FlightLegRow {
  origin: string;
  destination: string;
  date: string;
}

/** A Multi-city trip lists 2 to 6 flights (the server's MAX_LEGS_PER_TRIP). */
export const MIN_FLIGHT_LEGS = 2;
export const MAX_FLIGHT_LEGS = 6;

/** The trip type switch: Multi-city is a third option while the flag is on. */
export function tripTypeOptions(allowMultiCity: boolean): { value: TripType; label: string }[] {
  return [
    { value: 'round_trip', label: 'Round trip' },
    { value: 'one_way', label: 'One-way' },
    ...(allowMultiCity ? [{ value: 'multi_city' as const, label: 'Multi-city' }] : []),
  ];
}

/** A new row starts where the row above lands, on the row above's date. */
export function nextLegRow(above: FlightLegRow): FlightLegRow {
  return { origin: above.destination, destination: '', date: above.date };
}

/** The two rows Multi-city starts with, the first from the current route. */
export function startLegs(origin: string, destination: string, departDate: string): FlightLegRow[] {
  const first = { origin, destination, date: departDate };
  return [first, nextLegRow(first)];
}

export function canAddLeg(legs: FlightLegRow[]): boolean {
  return legs.length < MAX_FLIGHT_LEGS;
}

/** "Add flight": one more row, prefilled from the last, up to six. */
export function addLegRow(legs: FlightLegRow[]): FlightLegRow[] {
  if (!canAddLeg(legs) || legs.length === 0) return legs;
  return [...legs, nextLegRow(legs[legs.length - 1])];
}

/** Rows after the first can go, while more than two remain. */
export function canRemoveLeg(legs: FlightLegRow[], index: number): boolean {
  return index > 0 && index < legs.length && legs.length > MIN_FLIGHT_LEGS;
}

/**
 * Replace one row. The row below leaves from where this one lands: its From
 * follows this row's To while it is empty or still the old To, so a From the
 * traveler typed themselves stays.
 */
export function setLegRow(legs: FlightLegRow[], index: number, leg: FlightLegRow): FlightLegRow[] {
  const old = legs[index];
  const next = legs.map((row, i) => (i === index ? leg : row));
  const below = next[index + 1];
  if (old && below && leg.destination !== old.destination && (below.origin === '' || below.origin === old.destination)) {
    next[index + 1] = { ...below, origin: leg.destination };
  }
  return next;
}

export function removeLegRow(legs: FlightLegRow[], index: number): FlightLegRow[] {
  return canRemoveLeg(legs, index) ? legs.filter((_, i) => i !== index) : legs;
}

/**
 * The shape a list of flights makes, by the server's rule: one is a one-way,
 * two where the second reverses the first a round trip, anything else multi-city.
 */
export function tripTypeOfLegs(legs: readonly { origin: string; destination: string }[]): TripType {
  if (legs.length === 1) return 'one_way';
  if (
    legs.length === 2 &&
    legs[1].origin === legs[0].destination &&
    legs[1].destination === legs[0].origin
  ) {
    return 'round_trip';
  }
  return 'multi_city';
}

/** The rows as the API's `legs`: codes trimmed and uppercased, in order. */
export function legsPayload(legs: FlightLegRow[]): { origin: string; destination: string; depart_date: string }[] {
  return legs.map((leg) => ({
    origin: leg.origin.trim().toUpperCase(),
    destination: leg.destination.trim().toUpperCase(),
    depart_date: leg.date.trim(),
  }));
}

/**
 * The trip's route columns as the server derives them from legs: the first
 * leg's origin, destination and date, the last leg's date as the return, and
 * a round trip when the last leg lands where the first left.
 */
export function routeFromLegs(legs: FlightLegRow[]): {
  origin_airport: string;
  destination_code: string;
  depart_date: string;
  return_date: string | null;
  is_round_trip: boolean;
} {
  const sent = legsPayload(legs);
  const first = sent[0];
  const last = sent[sent.length - 1];
  return {
    origin_airport: first?.origin ?? '',
    destination_code: first?.destination ?? '',
    depart_date: first?.depart_date ?? '',
    return_date: sent.length > 1 ? last.depart_date : null,
    is_round_trip: sent.length > 1 && last.destination === first.origin,
  };
}

/**
 * The hotel stay a Multi-city or One-way form starts with: the first and last
 * flight dates. One flight, or flights all on one day, give a one-night stay.
 */
export function defaultHotelDates(legs: FlightLegRow[]): { checkIn: string; checkOut: string } {
  const checkIn = legs[0]?.date ?? '';
  const last = legs[legs.length - 1]?.date ?? '';
  if (!parseIsoDate(checkIn)) return { checkIn: '', checkOut: '' };
  const checkOut = parseIsoDate(last) && last > checkIn ? last : addDaysIso(checkIn, 1);
  return { checkIn, checkOut };
}

/**
 * A saved Multi-city or One-way stay the user moved off the flight dates. Trip creation
 * always saves a stay, so one equal to `defaultHotelDates` still follows the
 * flights when they are edited.
 */
export function isCustomStay(
  saved: { checkIn: string; checkOut: string } | null,
  legs: FlightLegRow[],
): boolean {
  if (!saved) return false;
  const stay = defaultHotelDates(legs);
  return saved.checkIn !== stay.checkIn || saved.checkOut !== stay.checkOut;
}

export interface TripFormValues {
  name: string;
  origin: string;
  destination: string;
  isRoundTrip: boolean;
  /** Absent means round trip or one-way, from `isRoundTrip`. */
  tripType?: TripType;
  /** The flight rows, read only for Multi-city. */
  legs?: FlightLegRow[];
  /** Hotel stay, shown and checked for Multi-city and One-way. */
  hotelCheckIn?: string;
  hotelCheckOut?: string;
  departDate: string;
  returnDate: string;
  flightEnabled: boolean;
  /** An airline typed and not yet added. */
  airlineText?: string;
  hotelEnabled: boolean;
  hotelCity: string;
  /** The trip's flights are bought: they count as covered for the tracking rule (edit form only). */
  flightBought?: boolean;
  /** The trip's hotel is booked: it counts as covered for the tracking rule (edit form only). */
  hotelBought?: boolean;
}

/** Per-field validation errors; a key is present only when that field is invalid. */
export interface TripFormErrors {
  name?: string;
  origin?: string;
  destination?: string;
  departDate?: string;
  returnDate?: string;
  tracking?: string;
  airlines?: string;
  hotelCity?: string;
  hotelCheckIn?: string;
  hotelCheckOut?: string;
  /** One entry per Multi-city row; present only when some row is invalid. */
  legs?: (string | undefined)[];
}

/** Field order used to pick the "first" error for the legacy single-message API. */
const ERROR_FIELD_ORDER: (keyof TripFormErrors)[] = [
  'name', 'origin', 'destination', 'departDate', 'returnDate', 'legs', 'tracking', 'airlines', 'hotelCity',
  'hotelCheckIn', 'hotelCheckOut',
];

/** The first error a field holds: its message, or a row's for `legs`. */
export function firstMessage(value: TripFormErrors[keyof TripFormErrors]): string | undefined {
  return Array.isArray(value) ? value.find(Boolean) : value;
}

const SAME_AIRPORT = 'Pick two different airports';

/** One Multi-city row's error, or undefined. `previousDate` is the row above's. */
function legRowError(leg: FlightLegRow, previousDate: string | null, minDepartIso: string, maxIso: string): string | undefined {
  const origin = leg.origin.trim().toUpperCase();
  const destination = leg.destination.trim().toUpperCase();
  if (!AIRPORT_CODE_RE.test(origin)) return 'Choose an origin airport from the list.';
  if (!AIRPORT_CODE_RE.test(destination)) return 'Choose a destination airport from the list.';
  if (origin === destination) return SAME_AIRPORT;
  const date = leg.date.trim();
  if (!parseIsoDate(date)) return 'Departure date is required.';
  if (date < minDepartIso) return 'Departure date cannot be in the past.';
  if (date > maxIso) return `Departure date cannot be more than ${MAX_DATE_DAYS_OUT} days out.`;
  if (previousDate && parseIsoDate(previousDate) && date < previousDate) return 'This flight is before the one above it';
  return undefined;
}

/**
 * Validate every trip-form field at once and return the full error map, so
 * the form can highlight each invalid field inline instead of surfacing one
 * bottom-anchored message per submit. Constraints mirror web's trip-form
 * rules (3-letter IATA codes, departure within [today, today + 359 days],
 * return strictly after departure); the airport copy is phrased around the
 * typeahead ("choose … from the list") rather than raw IATA codes.
 * `minDepartIso` is today for the create form; the edit form passes
 * min(today, saved depart) so a trip that already departed can still be
 * renamed without touching its dates.
 */
export function validateTripFormFields(values: TripFormValues, minDepartIso: string): TripFormErrors {
  const errors: TripFormErrors = {};

  if (!values.name.trim()) errors.name = 'Trip name is required.';
  else if (values.name.trim().length > 100) errors.name = 'Trip name must be 100 characters or less.';

  const maxIso = addDaysIso(todayIso(), MAX_DATE_DAYS_OUT);
  const multiCity = values.tripType === 'multi_city';
  if (multiCity) {
    const legs = values.legs ?? [];
    const legErrors = legs.map((leg, i) => legRowError(leg, i > 0 ? legs[i - 1].date.trim() : null, minDepartIso, maxIso));
    if (legErrors.some(Boolean)) errors.legs = legErrors;
  } else {
    validateRoute(values, minDepartIso, maxIso, errors);
  }

  // A bought side satisfies the rule, so a fully booked trip can still be
  // renamed or have its alert edited.
  if (!(values.flightEnabled || values.flightBought) && !(values.hotelEnabled || values.hotelBought)) {
    errors.tracking = 'Track at least flights or hotels.';
  }
  // Text that fits no one airline would be dropped by saving.
  if (values.flightEnabled && values.airlineText?.trim() && !airlineCode(values.airlineText)) {
    errors.airlines = AIRLINE_NOT_FOUND;
  }
  if (values.hotelEnabled) {
    if (!values.hotelCity.trim()) errors.hotelCity = 'Hotel city is required when tracking hotels.';
    else if (values.hotelCity.trim().length > 200) errors.hotelCity = 'Hotel city must be 200 characters or less.';
    if (multiCity || values.tripType === 'one_way') {
      const checkIn = (values.hotelCheckIn ?? '').trim();
      const checkOut = (values.hotelCheckOut ?? '').trim();
      if (!parseIsoDate(checkIn)) errors.hotelCheckIn = 'Check-in date is required.';
      else if (!parseIsoDate(checkOut) || checkOut <= checkIn) errors.hotelCheckOut = 'Check-out must be after check-in.';
    }
  }
  return errors;
}

/** Round trip and one-way: the From, To, Depart and Return fields. */
function validateRoute(values: TripFormValues, minDepartIso: string, maxIso: string, errors: TripFormErrors): void {
  const origin = values.origin.trim().toUpperCase();
  const destination = values.destination.trim().toUpperCase();
  if (!AIRPORT_CODE_RE.test(origin)) {
    errors.origin = 'Choose an origin airport from the list.';
  }
  if (!AIRPORT_CODE_RE.test(destination)) {
    errors.destination = 'Choose a destination airport from the list.';
  } else if (origin === destination) {
    errors.destination = SAME_AIRPORT;
  }

  const depart = values.departDate.trim();
  if (!parseIsoDate(depart)) errors.departDate = 'Departure date is required.';
  else if (depart < minDepartIso) errors.departDate = 'Departure date cannot be in the past.';
  else if (depart > maxIso) errors.departDate = `Departure date cannot be more than ${MAX_DATE_DAYS_OUT} days out.`;

  if (values.tripType ? values.tripType === 'round_trip' : values.isRoundTrip) {
    const ret = values.returnDate.trim();
    if (!parseIsoDate(ret)) errors.returnDate = 'Return date is required for a round trip.';
    else if (!errors.departDate && ret <= depart) errors.returnDate = 'Return date must be after departure.';
    else if (ret > maxIso) errors.returnDate = `Return date cannot be more than ${MAX_DATE_DAYS_OUT} days out.`;
  }
}

/** True when the error map has no entries. */
export function hasNoErrors(errors: TripFormErrors): boolean {
  return ERROR_FIELD_ORDER.every((key) => !firstMessage(errors[key]));
}

/**
 * First validation error for the trip form, or null when valid — the legacy
 * single-message wrapper over validateTripFormFields.
 */
export function validateTripForm(values: TripFormValues, minDepartIso: string): string | null {
  const errors = validateTripFormFields(values, minDepartIso);
  for (const key of ERROR_FIELD_ORDER) {
    const message = firstMessage(errors[key]);
    if (message) return message;
  }
  return null;
}

/** Whole days between two ISO dates (b - a); null when either is malformed. */
export function diffDaysIso(aIso: string, bIso: string): number | null {
  const a = parseIsoDate(aIso);
  const b = parseIsoDate(bIso);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

/**
 * Recompute the return date after the departure moves. A return that is still
 * after the new departure is the user's explicit pick — keep it. Otherwise
 * preserve the trip's previous length (return − old departure, min 1 night)
 * instead of silently clearing the field; fall back to clearing only when the
 * preserved date would land past `maxIso` or the inputs are malformed.
 */
export function adjustReturnDate(
  prevDepartIso: string,
  newDepartIso: string,
  returnIso: string,
  maxIso: string,
): string {
  if (!returnIso) return '';
  if (!parseIsoDate(newDepartIso)) return returnIso;
  if (returnIso > newDepartIso) return returnIso;
  const nights = diffDaysIso(prevDepartIso, returnIso);
  const preserved = addDaysIso(newDepartIso, Math.max(1, nights ?? 1));
  if (!parseIsoDate(preserved) || preserved > maxIso) return '';
  return preserved;
}

/** "7 nights" between two dates, or '' without a stay of at least one. */
export function nightsLabel(departIso: string, returnIso: string): string {
  const nights = diffDaysIso(departIso, returnIso) ?? 0;
  if (nights < 1) return '';
  return nights === 1 ? '1 night' : `${nights} nights`;
}

export type DateStep = 'depart' | 'return';

/** What the calendar asks for first. The return needs a departure to count from. */
export function openingStep(field: DateStep, departIso: string): DateStep {
  return departIso ? field : 'depart';
}

/**
 * One tap in the round-trip calendar (web's pickTripDate). Departure first,
 * then return. A departure moved past the return keeps the trip's length; a
 * day on or before the departure, tapped as the return, is a new departure.
 * `next` is what the calendar asks for now, or null when both dates are in.
 */
export function pickTripDate(
  step: DateStep,
  iso: string,
  departDate: string,
  returnDate: string,
  maxIso: string,
): { departDate: string; returnDate: string; next: DateStep | null } {
  if (step === 'return') {
    if (departDate && iso > departDate) return { departDate, returnDate: iso, next: null };
    return { departDate: iso, returnDate: '', next: 'return' };
  }
  return { departDate: iso, returnDate: adjustReturnDate(departDate, iso, returnDate, maxIso), next: 'return' };
}

export type AlertType = 'trip_total' | 'flight_total' | 'hotel_total';

/** The alert card's fields. */
export interface AlertForm {
  enabled: boolean;
  type: AlertType;
  /** Dollars as typed; blank alerts on any drop. */
  price: string;
}

/** A new trip's alert: on, for any drop in the total. */
export const DEFAULT_ALERT: AlertForm = { enabled: true, type: 'trip_total', price: '' };

/** Why an alert on a side the trip doesn't track can't go off, or null (web's NotificationSection says the same). */
export function untrackedAlertNote(type: AlertType, trackFlights: boolean, trackHotels: boolean): string | null {
  if (type === 'flight_total' && !trackFlights) return "This trip doesn't track flights, so this alert won't go off.";
  if (type === 'hotel_total' && !trackHotels) return "This trip doesn't track hotels, so this alert won't go off.";
  return null;
}

/** The alert card as the API's `notification_prefs`. A price is kept while the alert is off. */
export function alertPayload(alert: AlertForm): {
  threshold_type: AlertType;
  threshold_value: number;
  notify_without_threshold: boolean;
  email_enabled: boolean;
} {
  const price = Number.parseFloat(alert.price);
  const hasPrice = Number.isFinite(price) && price > 0;
  return {
    threshold_type: alert.type,
    threshold_value: hasPrice ? price : 0,
    notify_without_threshold: !hasPrice,
    email_enabled: alert.enabled,
  };
}

export interface RoomsChoice {
  rooms: number;
  adultsPerRoom: number;
}

/**
 * Hotel occupancy derived from the trip's traveler count instead of a
 * hardcoded 2-adult double: as few rooms as the API's 4-adults-per-room cap
 * allows, then the smallest per-room count that still fits everyone — so
 * rooms × adultsPerRoom never books meaningfully past the party size
 * (5 adults → 2 rooms × 3, not 2 × 4).
 */
export function hotelOccupancy(adults: number): RoomsChoice {
  const total = Math.min(9, Math.max(1, Math.trunc(adults) || 1));
  const rooms = Math.ceil(total / 4);
  return { rooms, adultsPerRoom: Math.ceil(total / rooms) };
}

/** 'Aug 20' short date for name suggestions. */
function shortDate(iso: string): string {
  const date = parseIsoDate(iso);
  if (!date) return '';
  return `${MONTHS[date.getMonth()].slice(0, 3)} ${date.getDate()}`;
}

/**
 * Suggested trip name from the destination + dates, e.g. "Maui · Aug 20–27",
 * "Kahului · Aug 28 – Sep 3" across months, or "Maui · Aug 20" one-way.
 * Empty when there is no destination to name the trip after.
 */
export function suggestTripName(
  destinationLabel: string,
  departIso: string,
  returnIso: string,
  isRoundTrip: boolean,
): string {
  const place = destinationLabel.trim();
  if (!place) return '';
  const depart = parseIsoDate(departIso);
  if (!depart) return place.slice(0, 100);
  const departLabel = shortDate(departIso);
  const ret = isRoundTrip ? parseIsoDate(returnIso) : null;
  if (!ret) return `${place} · ${departLabel}`.slice(0, 100);
  const sameMonth = depart.getMonth() === ret.getMonth() && depart.getFullYear() === ret.getFullYear();
  const range = sameMonth ? `${departLabel}–${ret.getDate()}` : `${departLabel} – ${shortDate(returnIso)}`;
  return `${place} · ${range}`.slice(0, 100);
}
