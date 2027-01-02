/**
 * What the Best Week Finder and Nearby Dates say and draw: the departure
 * calendar, the best options, what a comparison costs and the search form.
 * Pure. The mobile app keeps a copy (apps/mobile/lib/compare.ts); keep the two
 * in step.
 */
import { AIRLINE_NAMES } from "./airlines";
import type { components } from "./api/types";
import { formatFlightTime, formatPrice, formatShortDate } from "./format";
import type { LegOption } from "./leg-board";
import { daySpan, flightName, landsLater, stopsLine } from "./trip-board";

type Schemas = components["schemas"];
export type Comparison = Schemas["ComparisonOut"];
export type ComparisonSearch = Schemas["ComparisonCreate"];
export type ComparisonCost = Schemas["ComparisonCost"];
export type ComparisonsLeft = Schemas["ComparisonsLeft"];
export type NearbyStart = Schemas["NearbyStart"];
export type Week = Schemas["Week"];

/** How often to ask for news while a comparison runs. */
export const POLL_MS = 3_000;
export const MIN_NIGHTS = 3;
export const MAX_NIGHTS = 14;
const MAX_WINDOW_DAYS = 60;
/** The flight calendar reaches this many days ahead, the day back included. */
export const HORIZON_DAYS = 330;
const MAX_PER_ROOM = 4;
const MAX_PARTY = 9;

// ---------------------------------------------------------------- days

const DAY_MS = 86_400_000;
const atNoon = (day: string) => Date.parse(`${day}T12:00:00Z`);

export function addDays(day: string, count: number): string {
  return new Date(atNoon(day) + count * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((atNoon(to) - atNoon(from)) / DAY_MS);
}

function isDay(text: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(atNoon(text));
}

const plural = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

// ---------------------------------------------------------------- results

export type DayState =
  | "verified"
  /** Its real price is being looked up. */
  | "checking"
  | "estimate"
  /** The days the trip is already on. */
  | "original"
  /** No answer for this day yet. */
  | "waiting"
  | "unavailable";

/** A departure day as the calendar and the card show it. */
export interface DayView {
  depart: string;
  back: string;
  state: DayState;
  total: number | null;
  week: Week | null;
}

/** The trip a comparison started from. */
export type Original = Pick<NearbyStart, "depart" | "back" | "tracked">;

const amount = (value: string | null | undefined) =>
  value == null ? null : Number(value);

export function dayViews(
  comparison: Comparison,
  original: Original | null = null,
): DayView[] {
  const running = comparison.status === "running";
  const weeks = new Map(
    (comparison.result?.weeks ?? []).map((week) => [week.depart, week]),
  );
  return (comparison.result?.days ?? []).map((day): DayView => {
    const week = weeks.get(day.depart) ?? null;
    const view = { depart: day.depart, back: day.back, week };
    const estimate = amount(day.total);
    if (week?.status === "verified")
      return { ...view, state: "verified", total: amount(week.total) };
    if (original?.depart === day.depart && original.back === day.back) {
      const tracked = amount(original.tracked?.total);
      return { ...view, state: "original", total: tracked ?? estimate };
    }
    if (week?.status === "checking" && running)
      return { ...view, state: "checking", total: estimate };
    if (week) return { ...view, state: "unavailable", total: null };
    if (estimate !== null)
      return { ...view, state: "estimate", total: estimate };
    const waiting = running && day.status === "unknown";
    return { ...view, state: waiting ? "waiting" : "unavailable", total: null };
  });
}

/** The days looked at closely, cheapest first: all of them while it runs, the verified ones after. */
export function bestDays(
  days: readonly DayView[],
  running: boolean,
): DayView[] {
  return days
    .filter(
      ({ state }) => state === "verified" || (running && state === "checking"),
    )
    .sort(
      (a, b) =>
        (a.total ?? Number.POSITIVE_INFINITY) -
          (b.total ?? Number.POSITIVE_INFINITY) ||
        a.depart.localeCompare(b.depart),
    );
}

/** The day shown before anyone picks one: the best, else the cheapest estimate, else the first. */
export function firstChoice(
  days: readonly DayView[],
  running: boolean,
): DayView | null {
  const [best] = bestDays(days, running);
  if (best) return best;
  const priced = days.filter((day) => day.total !== null);
  return (
    priced.reduce<DayView | null>(
      (low, day) =>
        low === null || (day.total ?? 0) < (low.total ?? 0) ? day : low,
      null,
    ) ??
    days[0] ??
    null
  );
}

export function stateText(state: DayState): string {
  return {
    verified: "Verified",
    checking: "Checking…",
    estimate: "Estimate",
    original: "Original",
    waiting: "Checking…",
    unavailable: "Unavailable",
  }[state];
}

const WHY_NOT: Record<NonNullable<Week["reason"]>, string> = {
  no_fare: "No seller had these flights at your fare settings.",
  no_hotel: "No hotel was for sale for these nights.",
  impossible_stay: "These flights leave no night for the hotel.",
  failed: "These dates couldn't be checked.",
  timed_out: "These dates took too long to check.",
  searches: "These dates couldn't be checked.",
  limit: "The search limit ran out before these dates were checked.",
};

/** The line under a day that can't be tracked. */
export function dayNote(day: DayView, running: boolean): string {
  switch (day.state) {
    case "original":
      return "Your original dates stay tracked.";
    case "checking":
      return "Checking fares and availability before tracking.";
    case "waiting":
      return "Looking up a price for every departure.";
    case "estimate":
      return running
        ? "Checking fares and availability before tracking."
        : "Only verified dates can be tracked.";
    default:
      return day.week?.reason
        ? WHY_NOT[day.week.reason]
        : "No price was returned for this departure.";
  }
}

/** "Flights + hotel". An estimate without a named hotel is made from a few sample hotels. */
export function coversText(
  search: Pick<ComparisonSearch, "hotel">,
  state: DayState,
): string {
  if (!search.hotel) return "Flights";
  const sampled =
    !search.hotel.token && state !== "verified" && state !== "original";
  return sampled ? "Flights + sample hotel" : "Flights + hotel";
}

export const partyText = (adults: number) => plural(adults, "adult");

/** Why a finished comparison has nothing to track, or fewer dates than usual. Null when there is nothing to say. */
export function outcomeText(comparison: Comparison): string | null {
  if (comparison.status === "running") return null;
  const found = (comparison.result?.weeks ?? []).filter(
    (week) => week.status === "verified",
  ).length;
  const stopped = comparison.result?.stopped;
  if (found === 0) {
    const why =
      stopped === "no_hotels"
        ? "No hotels were found in this city."
        : stopped === "limit"
          ? "The search limit ran out."
          : "No dates could be verified.";
    return `${why} This didn't use a comparison.`;
  }
  return stopped ? "It ended early, so some dates weren't checked." : null;
}

/** A day and a half: one daily check and its retries may fail before a price counts as old. */
const FRESH_MS = 36 * 3_600_000;

const isOld = (tracked: { checked_at: string }, now: Date) =>
  now.getTime() - Date.parse(tracked.checked_at) > FRESH_MS;

/** "$3,670 tracked", or the day it was found when that is a while ago. */
export function trackedText(
  tracked: NearbyStart["tracked"],
  now: Date,
): string | null {
  if (!tracked) return null;
  const price = formatPrice(tracked.total);
  if (!isOld(tracked, now)) return `${price} tracked`;
  const found = new Date(tracked.checked_at);
  const two = (value: number) => String(value).padStart(2, "0");
  const day = `${found.getFullYear()}-${two(found.getMonth() + 1)}-${two(found.getDate())}`;
  return `${price} on ${formatShortDate(day)}`;
}

export interface Saving {
  text: string;
  tone: "less" | "more" | "same";
}

/**
 * A verified week against the trip's tracked price, when both pay for the same
 * number of hotel nights. Otherwise it says why the two can't be compared. An
 * old tracked price is no measure of today's, so nothing is said against it.
 */
export function savingText(
  day: DayView,
  tracked: NearbyStart["tracked"],
  now: Date,
): Saving | null {
  if (day.state !== "verified" || day.total === null || !tracked) return null;
  if (isOld(tracked, now)) return null;
  const nights = day.week?.hotel?.nights ?? 0;
  if (tracked.nights === null) return null;
  if (tracked.nights !== nights) {
    return {
      text: `${plural(nights, "hotel night")}. Your tracked price has ${tracked.nights}.`,
      tone: "same",
    };
  }
  // The difference of the two prices as they are shown.
  const gap = Math.round(Number(tracked.total)) - Math.round(day.total);
  if (gap === 0) return { text: "Same as your tracked price", tone: "same" };
  return {
    text: `${formatPrice(Math.abs(gap))} ${gap > 0 ? "less" : "more"} than your tracked price`,
    tone: gap > 0 ? "less" : "more",
  };
}

/** What a saved week is called: "Munich · Sep 8–16". */
export function weekName(
  place: string,
  day: Pick<DayView, "depart" | "back">,
): string {
  const span = ` · ${daySpan(day.depart, day.back)}`;
  return place.slice(0, 100 - span.length) + span;
}

// ---------------------------------------------------------------- calendar

export type CellTone = "verified" | "low" | "peak" | null;

export interface Cell extends DayView {
  /** Day of the month. */
  day: number;
  tone: CellTone;
  /** For screen readers: "Sep 8, Verified, $3,150". */
  spoken: string;
}

export interface Month {
  /** "2027-09" */
  key: string;
  title: string;
  /** Empty places before the 1st, weeks starting on Sunday. */
  blanks: number;
  /** A day outside the window is only its number. */
  cells: (Cell | number)[];
}

/** One in four prices reads as low and about one in six as a peak. */
const LOW_SHARE = 0.25;
const PEAK_SHARE = 0.84;

const MARK: Record<NonNullable<CellTone>, string> = {
  verified: "",
  low: ", lower estimate",
  peak: ", peak",
};

export function calendarMonths(days: readonly DayView[]): Month[] {
  const prices = days
    .flatMap(({ total }) => (total === null ? [] : [total]))
    .sort((a, b) => a - b);
  const low = prices[Math.floor(prices.length * LOW_SHARE)];
  const peak = prices[Math.floor(prices.length * PEAK_SHARE)];
  const toneOf = ({ state, total }: DayView): CellTone => {
    if (state === "verified") return "verified";
    if (total === null || low === peak) return null;
    if (total <= low) return "low";
    return total >= peak ? "peak" : null;
  };
  const byDay = new Map(days.map((day) => [day.depart, day]));
  const keys = [...new Set(days.map(({ depart }) => depart.slice(0, 7)))];
  return keys.map((key) => {
    const [year, month] = key.split("-").map(Number);
    const count = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const first = new Date(Date.UTC(year, month - 1, 1));
    return {
      key,
      title: first.toLocaleDateString("en-US", {
        timeZone: "UTC",
        month: "long",
        year: "numeric",
      }),
      blanks: first.getUTCDay(),
      cells: Array.from({ length: count }, (_, index) => {
        const number = index + 1;
        const view = byDay.get(`${key}-${String(number).padStart(2, "0")}`);
        if (!view) return number;
        const tone = toneOf(view);
        const price = view.total === null ? "" : `, ${formatPrice(view.total)}`;
        return {
          ...view,
          day: number,
          tone,
          spoken: `${formatShortDate(view.depart)}, ${stateText(view.state)}${price}${tone ? MARK[tone] : ""}`,
        };
      }),
    };
  });
}

export function calendarNote(search: ComparisonSearch): string {
  const estimates =
    search.hotel && !search.hotel.token
      ? "Estimates use up to three sample hotels."
      : "Unmarked prices are estimates.";
  return `Select a departure for ${[8, 11].includes(search.nights) ? "an" : "a"} ${search.nights}-night trip. ${estimates}`;
}

// ---------------------------------------------------------------- price details

export interface DetailFlight {
  title: string;
  times: string;
  facts: string;
}

export function detailFlights(
  week: Week,
  route: Pick<ComparisonSearch, "origin" | "destination">,
): DetailFlight[] {
  return ((week.legs ?? []) as unknown as LegOption[]).map((leg, index) => {
    const ends = [route.origin, route.destination];
    if (index > 0) ends.reverse();
    const segments = leg.segments ?? [];
    const from = segments[0]?.departure_airport ?? ends[0];
    const to = segments.at(-1)?.arrival_airport ?? ends[1];
    const later = landsLater(leg);
    return {
      title: `${formatShortDate(index === 0 ? week.depart : week.back)} · ${from} → ${to}`,
      times:
        leg.departure_time && leg.arrival_time
          ? `${formatFlightTime(leg.departure_time)} – ${formatFlightTime(leg.arrival_time)}${later ? ` ${later}` : ""}`
          : "Times not listed",
      facts: `${flightName(leg.label)} · ${stopsLine(leg)}`,
    };
  });
}

const SEAT: Record<string, string> = {
  free: "Seat selection included",
  fee: "Seat selection costs extra",
  none: "No seat selection",
  unknown: "Seat selection not listed",
};

/** "Direct from United, Economy · Seat selection included" */
export function fareLine(fare: Week["fare"]): string | null {
  if (!fare) return null;
  const seller = [fare.seller, fare.name].filter(Boolean).join(", ");
  return `${fare.sold_by_airline ? "Direct from" : "Sold by"} ${seller} · ${SEAT[fare.seat] ?? SEAT.unknown}`;
}

/** "Sep 9–16 · 7 nights · 1 room" */
export function stayLine(hotel: NonNullable<Week["hotel"]>): string {
  return [
    daySpan(hotel.check_in, hotel.check_out),
    plural(hotel.nights, "night"),
    plural(hotel.rooms, "room"),
  ].join(" · ");
}

// ---------------------------------------------------------------- what it costs

/** "2 comparisons left · Resets Apr 1, 2027". Null for an account without a limit. */
export function allowanceText(
  left: ComparisonsLeft | null | undefined,
  timeZone?: string,
): string | null {
  if (!left || left.left === null) return null;
  const count = `${plural(left.left, "comparison")} left`;
  if (!left.resets_at) return count;
  const day = new Date(left.resets_at).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone,
  });
  return `${count} · Resets ${day}`;
}

/** "30 departures · Uses 1 comparison" */
export function costText(cost: ComparisonCost): string {
  const days = plural(cost.days, "departure");
  if (cost.repeat) return `${days} · Free repeat`;
  return cost.comparisons.left === null ? days : `${days} · Uses 1 comparison`;
}

export const HOW_IT_WORKS = [
  "We check up to three promising departures with the sellers. Estimated prices may change once they're verified.",
  "A comparison counts only if at least one date is verified. The same search within an hour is free.",
  "Tracking saves a trip with fixed dates. They won't be scanned again as a flexible window.",
  "Results stay here for a day.",
];

// ---------------------------------------------------------------- the search form

export type HotelChoice = "named" | "sample" | "off";

/** What is typed in the search form. Numbers stay text until they are read. */
export interface SearchDraft {
  origin: string;
  destination: string;
  exact: boolean;
  first: string;
  /** The last departure, or the day back when the dates are exact. */
  last: string;
  nights: string;
  adults: string;
  hotel: HotelChoice;
  city: string;
  rooms: string;
  cabin: string;
  stops: string;
  basicFares: boolean;
  agencyFares: boolean;
  /** Only these airlines, by code. Only a trip's own search brings any. */
  airlines: string[];
  /** The fewest hotel stars, from a trip's own search too. */
  stars: number | null;
}

/** A month of departures starting in six weeks, for a first search. */
export function emptyDraft(today: string): SearchDraft {
  const first = addDays(today, 42);
  return {
    origin: "",
    destination: "",
    exact: false,
    first,
    last: addDays(first, 29),
    nights: "7",
    adults: "2",
    hotel: "sample",
    city: "",
    rooms: "1",
    cabin: "economy",
    stops: "any",
    basicFares: false,
    agencyFares: false,
    airlines: [],
    stars: null,
  };
}

/** The form for a search made before, moved past days that have gone by. */
export function draftOf(search: ComparisonSearch, today: string): SearchDraft {
  const { flight_prefs: flights, hotel } = search;
  const first = search.first_day < today ? today : search.first_day;
  const last =
    daysBetween(first, search.last_day) < 0 ? first : search.last_day;
  const exact = search.first_day === search.last_day;
  return {
    origin: search.origin,
    destination: search.destination,
    exact,
    first,
    last: exact ? addDays(first, search.nights) : last,
    nights: String(search.nights),
    adults: String(search.adults),
    hotel: !hotel ? "off" : hotel.token ? "named" : "sample",
    city: hotel?.city ?? "",
    rooms: String(hotel?.rooms ?? 1),
    cabin: flights?.cabin ?? "economy",
    // A limit of one stop is priced like any number of stops, so that is what it says.
    stops: flights?.stops_mode === "nonstop" ? "nonstop" : "any",
    basicFares: flights?.include_basic_fares ?? false,
    agencyFares: flights?.include_agency_fares ?? false,
    airlines: flights?.airlines ?? [],
    stars: hotel?.min_stars ?? null,
  };
}

const sameAirport = (a: string, b: string) =>
  a.trim().toUpperCase() === b.trim().toUpperCase();

/**
 * The form with another airport. What belonged to the old route stays behind:
 * its airlines and stars, and the named hotel when the city is another one.
 */
export function moveRoute(
  draft: SearchDraft,
  change: { origin?: string; destination?: string },
  placeOf: (airport: string) => string | null | undefined,
): SearchDraft {
  const next = { ...draft, ...change };
  const sameCity = sameAirport(next.destination, draft.destination);
  if (sameCity && sameAirport(next.origin, draft.origin)) return next;
  const moved = { ...next, airlines: [], stars: null };
  if (sameCity) return moved;
  return {
    ...moved,
    hotel: draft.hotel === "named" ? "sample" : draft.hotel,
    city: placeOf(next.destination) ?? draft.city,
  };
}

/**
 * What the search the form started from asked for and this route can still
 * have: its named hotel, its airlines and its stars, each to keep or let go.
 */
export function keptFrom(
  before: ComparisonSearch | null,
  draft: SearchDraft,
): { hotel: string | null; airlines: string[]; stars: number | null } {
  if (!before || !sameAirport(before.destination, draft.destination))
    return { hotel: null, airlines: [], stars: null };
  const hotel = before.hotel?.token ? (before.hotel.name ?? null) : null;
  if (!sameAirport(before.origin, draft.origin))
    return { hotel, airlines: [], stars: null };
  return {
    hotel,
    airlines: before.flight_prefs?.airlines ?? [],
    stars: before.hotel?.min_stars ?? null,
  };
}

/** "Only United, Lufthansa". */
export function onlyAirlines(codes: string[]): string {
  return `Only ${codes.map((code) => AIRLINE_NAMES[code] ?? code).join(", ")}`;
}

/** "Economy · Only United", what the folded flight preferences hold. */
export function prefsText(cabin: string, airlines: string[]): string {
  return airlines.length > 0 ? `${cabin} · ${onlyAirlines(airlines)}` : cabin;
}

/** The other way to give dates, keeping what still makes sense. */
export function switchDates(draft: SearchDraft, exact: boolean): SearchDraft {
  if (exact === draft.exact || !isDay(draft.first)) return { ...draft, exact };
  const nights = wholeNumber(draft.nights) ?? MIN_NIGHTS;
  if (exact) return { ...draft, exact, last: addDays(draft.first, nights) };
  const stay = isDay(draft.last) ? daysBetween(draft.first, draft.last) : 0;
  const fits = stay >= MIN_NIGHTS && stay <= MAX_NIGHTS;
  return {
    ...draft,
    exact,
    nights: fits ? String(stay) : draft.nights,
    last: addDays(draft.first, 29),
  };
}

function wholeNumber(text: string): number | null {
  return /^\d{1,3}$/.test(text.trim()) ? Number(text) : null;
}

/** The problem with a window, in words, or null. */
export function windowProblem(
  first: string,
  last: string,
  nights: number | null,
  today: string,
): string | null {
  if (!isDay(first) || !isDay(last)) return "Enter both dates.";
  if (nights === null || nights < MIN_NIGHTS || nights > MAX_NIGHTS)
    return `Choose ${MIN_NIGHTS}–${MAX_NIGHTS} nights away.`;
  const departures = daysBetween(first, last) + 1;
  if (departures < 1 || departures > MAX_WINDOW_DAYS)
    return `Select 1–${MAX_WINDOW_DAYS} departure days, including both dates.`;
  if (first < today) return "The first departure has passed.";
  const latest = addDays(today, HORIZON_DAYS - nights);
  if (last > latest)
    return `Prices don't reach that far yet. Depart by ${formatShortDate(latest)}, ${latest.slice(0, 4)}.`;
  return null;
}

/**
 * The search a filled-in form asks for, or what is wrong with it. `before` is
 * the search the form started from: it has the named hotel.
 */
export function readDraft(
  draft: SearchDraft,
  before: ComparisonSearch | null,
  today: string,
): { search: ComparisonSearch } | { problem: string } {
  const problem = (text: string) => ({ problem: text });
  const origin = draft.origin.trim().toUpperCase();
  const destination = draft.destination.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(origin) || !/^[A-Z]{3}$/.test(destination))
    return problem("Choose both airports.");
  if (origin === destination) return problem("Choose two different airports.");
  const nights = draft.exact
    ? isDay(draft.first) && isDay(draft.last)
      ? daysBetween(draft.first, draft.last)
      : null
    : wholeNumber(draft.nights);
  const last = draft.exact && isDay(draft.last) ? draft.first : draft.last;
  const wrong = windowProblem(draft.first, last, nights, today);
  if (wrong || nights === null) return problem(wrong ?? "Enter both dates.");
  const adults = wholeNumber(draft.adults);
  if (adults === null || adults < 1 || adults > MAX_PARTY)
    return problem(`Choose 1–${MAX_PARTY} adults.`);

  let hotel: ComparisonSearch["hotel"] = null;
  if (draft.hotel !== "off") {
    const rooms = wholeNumber(draft.rooms);
    if (rooms === null || rooms < 1 || rooms > MAX_PARTY)
      return problem(`Choose 1–${MAX_PARTY} rooms.`);
    if (rooms > adults || rooms * MAX_PER_ROOM < adults)
      return problem(`Allow 1–${MAX_PER_ROOM} adults per room.`);
    const sleeping = { rooms, adults_per_room: Math.ceil(adults / rooms) };
    if (draft.hotel === "named" && before?.hotel?.token)
      hotel = { ...before.hotel, ...sleeping };
    else {
      const city = draft.city.trim();
      if (!city) return problem("Enter the hotel's city.");
      const { stars } = draft;
      hotel = { city, ...sleeping, ...(stars ? { min_stars: stars } : {}) };
    }
  }
  return {
    search: {
      origin,
      destination,
      first_day: draft.first,
      last_day: last,
      nights,
      adults,
      flight_prefs: {
        airlines: draft.airlines,
        cabin: draft.cabin as Schemas["CabinClass"],
        stops_mode: draft.stops as Schemas["StopsMode"],
        include_basic_fares: draft.basicFares,
        include_agency_fares: draft.agencyFares,
      },
      hotel,
    },
  };
}

// ---------------------------------------------------------------- nearby

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, inner]) => inner != null)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, inner]) => [key, sorted(inner)]),
  );
}

/** Whether a comparison is of this trip's own search, whatever its departure days. */
export function comparesTrip(
  comparison: Pick<Comparison, "search">,
  start: Pick<NearbyStart, "search">,
): boolean {
  const key = (search: ComparisonSearch) =>
    JSON.stringify(sorted({ ...search, first_day: null, last_day: null }));
  return key(comparison.search) === key(start.search);
}

export function keepsText(search: ComparisonSearch): string {
  const kept = !search.hotel
    ? "flight settings"
    : search.hotel.token
      ? "hotel"
      : "hotel settings";
  return `Keep your ${search.nights}-night trip, travelers and ${kept}. Compare tracked prices without extras. Your original trip stays unchanged.`;
}

/**
 * Whether a trip page offers its nearby dates: an active round trip with flights
 * tracked, nothing bought and days still to come. The server has the last word.
 */
export function offersNearby(
  trip: {
    status: string;
    track_flights?: boolean | null;
    depart_date?: string | null;
    return_date?: string | null;
    legs?: { origin: string; destination: string }[];
    purchases?: unknown[];
  },
  today: string,
): boolean {
  const { depart_date: depart, return_date: back, legs = [] } = trip;
  if (trip.status !== "active" || !trip.track_flights || !depart || !back)
    return false;
  if ((trip.purchases ?? []).length > 0 || legs.length !== 2) return false;
  const [out, home] = legs;
  if (out.origin !== home.destination || out.destination !== home.origin)
    return false;
  const nights = daysBetween(depart, back);
  return (
    nights >= MIN_NIGHTS &&
    nights <= MAX_NIGHTS &&
    depart >= today &&
    daysBetween(today, back) <= HORIZON_DAYS
  );
}
