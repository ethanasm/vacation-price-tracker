/**
 * The trip form the chat assistant asks for when `create_trip` needs more
 * details. The chat tab opens the create-trip modal (app/trip/new.tsx) seeded
 * with what the user already said, and the modal hands the finished trip back
 * to the chat, which submits it as the tool's answer.
 */
import type { TripCreate } from './api/client';
import type { ChatFormRequest } from './chat-stream';
import { MAX_DATE_DAYS_OUT, addDaysIso, parseIsoDate } from './trip-form';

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
  nonStopOnly: boolean;
  includeBasicFares: boolean;
  includeAgencyFares: boolean;
  hotelCity: string;
}

export type Cabin = 'economy' | 'premium_economy' | 'business' | 'first';
const CABINS: readonly Cabin[] = ['economy', 'premium_economy', 'business', 'first'];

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
    nonStopOnly: false,
    includeBasicFares: false,
    includeAgencyFares: false,
    hotelCity: '',
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function airportCode(value: unknown): string {
  const code = text(value).toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : '';
}

function dateWithin(value: unknown, min: string, max: string): string {
  const iso = text(value);
  return parseIsoDate(iso) && iso >= min && iso <= max ? iso : '';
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
  return {
    name: text(prefilled.name).slice(0, 100),
    origin: airportCode(prefilled.origin_airport),
    destination: airportCode(prefilled.destination_code),
    departDate,
    returnDate:
      dateWithin(prefilled.return_date, addDaysIso(departDate || today, 1), max) || (weekLater <= max ? weekLater : ''),
    adults: Number.isInteger(adults) && adults >= 1 && adults <= 9 ? String(adults) : seed.adults,
    roundTrip: prefilled.is_round_trip !== false,
    cabin: CABINS.find((cabin) => cabin === prefilled.cabin) ?? seed.cabin,
    nonStopOnly: prefilled.stops_mode === 'nonstop',
    includeBasicFares: prefilled.include_basic_fares === true,
    includeAgencyFares: prefilled.include_agency_fares === true,
    hotelCity: text(prefilled.hotel_city).slice(0, 200),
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
      hotel_city: trip.hotel_prefs?.city,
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
