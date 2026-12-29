/**
 * The trip form the chat assistant asks for when `create_trip` needs more
 * details. The chat tab opens the create-trip modal (app/trip/new.tsx) seeded
 * with what the user already said, and the modal hands the finished trip back
 * to the chat, which submits it as the tool's answer.
 */
import type { TripCreate } from './api/client';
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
}

/** The plain form: out tomorrow, back a week later. */
export function defaultTripFormSeed(today: string): TripFormSeed {
  return {
    name: '',
    origin: '',
    destination: '',
    departDate: addDaysIso(today, 1),
    returnDate: addDaysIso(today, 1 + DEFAULT_NIGHTS),
    adults: '1',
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
  const seed = defaultTripFormSeed(today);
  const max = addDaysIso(today, MAX_DATE_DAYS_OUT);
  const departDate = dateWithin(prefilled.depart_date, today, max) || seed.departDate;
  const weekLater = addDaysIso(departDate, DEFAULT_NIGHTS);
  const adults = Number(prefilled.adults);
  return {
    name: text(prefilled.name).slice(0, 100),
    origin: airportCode(prefilled.origin_airport),
    destination: airportCode(prefilled.destination_code),
    departDate,
    returnDate:
      dateWithin(prefilled.return_date, addDaysIso(departDate, 1), max) || (weekLater <= max ? weekLater : ''),
    adults: Number.isInteger(adults) && adults >= 1 && adults <= 9 ? String(adults) : seed.adults,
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
