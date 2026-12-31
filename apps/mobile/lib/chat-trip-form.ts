/**
 * The trip form the chat assistant asks for when `create_trip` needs more
 * details. The chat tab opens the create-trip modal (app/trip/new.tsx) seeded
 * with what the user already said, and the modal hands the finished trip back
 * to the chat, which submits it as the tool's answer.
 */
import type { TripCreate } from './api/client';
import type { ChatFormRequest } from './chat-stream';
import { MIN_STAR_RATING_ANY, MIN_STAR_RATINGS, type StopsMode } from './trip-filters';
import { MAX_DATE_DAYS_OUT, addDaysIso, isCustomStay, parseIsoDate, type RoomsChoice } from './trip-form';

/** `component` the API sends for the trip form. */
export const TRIP_FORM_COMPONENT = 'create-trip-form';

/** Nights between the default dates, as on the plain create form. */
const DEFAULT_NIGHTS = 7;

/** Starting values for the create-trip form. */
export interface TripFormSeed {
  name: string;
  origin: string;
  destination: string;
  departDate: string;
  returnDate: string;
  adults: string;
  roundTrip: boolean;
  cabin: Cabin;
  stopsMode: StopsMode;
  airlines: string[];
  includeBasicFares: boolean;
  includeAgencyFares: boolean;
  hotelCity: string;
  /** Hotel dates moved off the flight's; null follows it. */
  hotelStay: { checkIn: string; checkOut: string } | null;
  /** The rooms already asked for; null sizes them from the travelers. */
  rooms: RoomsChoice | null;
  minStarRating: string;
  roomTypes: string[];
  views: string[];
}

export type Cabin = 'economy' | 'premium_economy' | 'business' | 'first';
const CABINS: readonly Cabin[] = ['economy', 'premium_economy', 'business', 'first'];

const STOPS: readonly StopsMode[] = ['any', '1-stop', 'nonstop'];

/** The plain form. Its dates are empty: a made-up date gets priced by mistake. */
export function defaultTripFormSeed(): TripFormSeed {
  return {
    name: '',
    origin: '',
    destination: '',
    departDate: '',
    returnDate: '',
    adults: '1',
    roundTrip: true,
    cabin: 'economy',
    stopsMode: 'any',
    airlines: [],
    includeBasicFares: false,
    includeAgencyFares: false,
    hotelCity: '',
    hotelStay: null,
    rooms: null,
    minStarRating: MIN_STAR_RATING_ANY,
    roomTypes: [],
    views: [],
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The text entries of a list, each once. */
function texts(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.map(text).filter(Boolean))] : [];
}

function airlineCodes(value: unknown): string[] {
  const codes = texts(value).map((code) => code.toUpperCase());
  return [...new Set(codes)].filter((code) => /^[A-Z0-9]{2}$/.test(code));
}

function whole(value: unknown, max: number): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : null;
}

/** The rooms the chat gave, filling in whichever half it left out from the travelers, as on web. */
function seededRooms(prefilled: Record<string, unknown>, adults: number): RoomsChoice | null {
  const rooms = whole(prefilled.hotel_rooms, 9);
  const adultsPerRoom = whole(prefilled.adults_per_room, 4);
  if (!rooms && !adultsPerRoom) return null;
  const count = rooms ?? Math.ceil(adults / (adultsPerRoom ?? 1));
  return { rooms: count, adultsPerRoom: adultsPerRoom ?? Math.min(4, Math.ceil(adults / count)) };
}

function airportCode(value: unknown): string {
  const code = text(value).toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : '';
}

function dateWithin(value: unknown, min: string, max: string): string {
  const iso = text(value);
  return parseIsoDate(iso) && iso >= min && iso <= max ? iso : '';
}

/** The hotel dates of a refused one-way trip, when the user had moved them off the flight's. */
function seededStay(prefilled: Record<string, unknown>, departDate: string, today: string, max: string): TripFormSeed['hotelStay'] {
  const checkIn = dateWithin(prefilled.hotel_check_in, today, max);
  const checkOut = checkIn && dateWithin(prefilled.hotel_check_out, addDaysIso(checkIn, 1), addDaysIso(max, 1));
  if (!checkIn || !checkOut) return null;
  const stay = { checkIn, checkOut };
  return isCustomStay(stay, [{ origin: '', destination: '', date: departDate }]) ? stay : null;
}

/**
 * The form seeded from the assistant's `prefilled` arguments. They come from a
 * language model, so anything the form could not hold keeps its default.
 */
export function chatTripFormSeed(prefilled: Record<string, unknown>, today: string): TripFormSeed {
  const seed = defaultTripFormSeed();
  const max = addDaysIso(today, MAX_DATE_DAYS_OUT);
  const departDate = dateWithin(prefilled.depart_date, today, max);
  // A departure with no return gets a week, to change if it's wrong.
  const weekLater = departDate ? addDaysIso(departDate, DEFAULT_NIGHTS) : '';
  const adults = Number(prefilled.adults);
  const adultsText = Number.isInteger(adults) && adults >= 1 && adults <= 9 ? String(adults) : seed.adults;
  return {
    name: text(prefilled.name).slice(0, 100),
    origin: airportCode(prefilled.origin_airport),
    destination: airportCode(prefilled.destination_code),
    departDate,
    returnDate:
      dateWithin(prefilled.return_date, addDaysIso(departDate || today, 1), max) || (weekLater <= max ? weekLater : ''),
    adults: adultsText,
    roundTrip: prefilled.is_round_trip !== false,
    cabin: CABINS.find((cabin) => cabin === prefilled.cabin) ?? seed.cabin,
    stopsMode: STOPS.find((mode) => mode === prefilled.stops_mode) ?? seed.stopsMode,
    airlines: airlineCodes(prefilled.airlines),
    includeBasicFares: prefilled.include_basic_fares === true,
    includeAgencyFares: prefilled.include_agency_fares === true,
    hotelCity: text(prefilled.hotel_city).slice(0, 200),
    hotelStay: seededStay(prefilled, departDate, today, max),
    rooms: seededRooms(prefilled, Number(adultsText)),
    minStarRating: MIN_STAR_RATINGS.find((o) => o.value === String(prefilled.min_star_rating))?.value ?? seed.minStarRating,
    roomTypes: texts(prefilled.room_types),
    views: texts(prefilled.views),
  };
}

/**
 * The same request filled with what the user just sent, so a trip the server
 * refused (a taken name, the trip limit) can be corrected instead of retyped.
 */
export function refilledForm(request: ChatFormRequest, trip: TripCreate): ChatFormRequest {
  return {
    ...request,
    prefilled: {
      name: trip.name,
      origin_airport: trip.origin_airport,
      destination_code: trip.destination_code,
      depart_date: trip.depart_date,
      return_date: trip.return_date,
      is_round_trip: trip.is_round_trip,
      adults: trip.adults,
      cabin: trip.flight_prefs?.cabin,
      stops_mode: trip.flight_prefs?.stops_mode,
      include_basic_fares: trip.flight_prefs?.include_basic_fares,
      include_agency_fares: trip.flight_prefs?.include_agency_fares,
      airlines: trip.flight_prefs?.airlines,
      hotel_city: trip.hotel_prefs?.city,
      hotel_check_in: trip.hotel_prefs?.check_in,
      hotel_check_out: trip.hotel_prefs?.check_out,
      hotel_rooms: trip.hotel_prefs?.rooms,
      adults_per_room: trip.hotel_prefs?.adults_per_room,
      min_star_rating: trip.hotel_prefs?.min_star_rating,
      room_types: trip.hotel_prefs?.preferred_room_types,
      views: trip.hotel_prefs?.preferred_views,
    },
  };
}

/** What the chat tab hands the modal. */
export interface ChatTripForm {
  prefilled: Record<string, unknown>;
  /** Resolves once the server took the form; rejects (form stays open) when it refused. */
  submit: (trip: TripCreate) => Promise<void>;
}

let current: ChatTripForm | null = null;

/** Set by the chat tab just before it opens the modal; route params can't carry a function. */
export function setChatTripForm(form: ChatTripForm): void {
  current = form;
}

/** The form being filled in for the chat, or null when the modal was opened some other way. */
export function getChatTripForm(): ChatTripForm | null {
  return current;
}
