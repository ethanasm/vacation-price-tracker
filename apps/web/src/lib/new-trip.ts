/**
 * What the New trip form holds, what is wrong with it, what it sends, and what
 * Review prices says about the answer. Pure. The mobile app keeps a copy
 * (apps/mobile/lib/new-trip.ts); keep the two in step.
 */
import type { components } from "./api/types";
import {
  addDays,
  daysBetween,
  HORIZON_DAYS,
  MAX_NIGHTS,
  MIN_NIGHTS,
  type SearchDraft,
} from "./compare";
import { formatShortDate } from "./format";
import { type LegView, cabinName, dateSpan, daySpan } from "./trip-board";

type Schemas = components["schemas"];
export type TripCreate = Schemas["TripCreate"];
export type TripDraft = Schemas["DraftOut"];
type TripDetail = Schemas["TripDetail"];

export type TripKind = "round_trip" | "one_way" | "multi_city" | "hotel";

export const TRIP_KINDS: readonly (readonly [TripKind, string])[] = [
  ["round_trip", "Round trip"],
  ["one_way", "One way"],
  ["multi_city", "Multi-city"],
  ["hotel", "Hotel"],
];

export const MAX_FLIGHTS = 6;
const MAX_PARTY = 9;
const MAX_PER_ROOM = 4;
const MAX_DEPARTURES = 60;
/** A hotel alone still needs an airport to leave from. Nothing is searched from it. */
const ANYWHERE = ["SFO", "LAX"] as const;

export interface FlightDraft {
  origin: string;
  destination: string;
  date: string;
}

/** The form as typed. Numbers stay text until they are read, and days are "2027-09-18". */
export interface NewTrip {
  kind: TripKind;
  /** A window of departure days, for the Best Week Finder. Round trips only. */
  flexible: boolean;
  origin: string;
  destination: string;
  depart: string;
  back: string;
  first: string;
  last: string;
  nights: string;
  flights: FlightDraft[];
  adults: string;
  rooms: string;
  hotel: boolean;
  city: string;
  /** Typed by hand, so it no longer goes with the destination. */
  ownCity: boolean;
  stars: number | null;
  /** The hotel's nights: a flight can land a day after it leaves. */
  checkIn: string;
  checkOut: string;
  cabin: string;
  stops: string;
  airlines: string[];
  basicFares: boolean;
  agencyFares: boolean;
  /** What the draft is called, until its places change. Empty: named after them. */
  name: string;
  /** Kept as they came: only a draft from elsewhere has any, and the form doesn't show them. */
  roomTypes: string[];
  views: string[];
}

/** An eight-night trip six weeks out, with everything else still to be chosen. */
export function emptyTrip(today: string): NewTrip {
  const depart = addDays(today, 42);
  return {
    kind: "round_trip",
    flexible: false,
    origin: "",
    destination: "",
    depart,
    back: addDays(depart, 8),
    first: depart,
    last: addDays(depart, 29),
    nights: "7",
    flights: [],
    adults: "2",
    rooms: "1",
    hotel: true,
    city: "",
    ownCity: false,
    stars: null,
    checkIn: depart,
    checkOut: addDays(depart, 8),
    cabin: "economy",
    stops: "any",
    airlines: [],
    basicFares: false,
    agencyFares: false,
    name: "",
    roomTypes: [],
    views: [],
  };
}

const isDay = (text: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(text) &&
  !Number.isNaN(Date.parse(`${text}T12:00:00Z`));
const isAirport = (code: string) => /^[A-Z]{3}$/.test(code);
const plural = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

function whole(text: string): number | null {
  return /^\d{1,3}$/.test(text.trim()) ? Number(text) : null;
}

/** What `placeForAirport` gives on each client. */
type PlaceOf = (airport: string) => string | null | undefined;

/** Where the hotel is looked for: the first place flown to. */
function stayAirport(trip: NewTrip): string {
  return trip.kind === "multi_city"
    ? (trip.flights[0]?.destination ?? "")
    : trip.destination;
}

const hasHotel = (trip: NewTrip) => trip.kind === "hotel" || trip.hotel;
const isWindow = (trip: NewTrip) => trip.kind === "round_trip" && trip.flexible;
/** A trip with exact flights says when the hotel starts and ends. */
export const asksStay = (trip: NewTrip) =>
  trip.hotel && trip.kind !== "hotel" && !isWindow(trip);

/** The hotel has nights of its own, not simply the round trip's days. */
const ownStay = (trip: NewTrip) =>
  asksStay(trip) &&
  !(
    trip.kind === "round_trip" &&
    trip.checkIn === trip.depart &&
    trip.checkOut === trip.back
  );

// ---------------------------------------------------------------- changes

/**
 * The form with `change` made, and with what follows from it: the hotel's city
 * goes with the destination, the days keep their order, and rooms go with the
 * number of adults until someone picks their own.
 */
export function editTrip(
  trip: NewTrip,
  change: Partial<NewTrip>,
  placeOf: PlaceOf,
): NewTrip {
  const next = { ...trip, ...change };
  const now = stayAirport(next);
  // Letter by letter, "Mun" is an airport too. So what matters is who filled the city in, not what it says.
  if (change.city !== undefined) next.ownCity = change.city.trim() !== "";
  else if (now !== stayAirport(trip) && !trip.ownCity)
    next.city = placeOf(now) ?? "";
  if (tripName(next, placeOf) !== tripName(trip, placeOf)) next.name = "";
  if (change.depart && isDay(change.depart) && isDay(trip.depart)) {
    // The trip keeps its length when its first day moves past its last.
    if (isDay(next.back) && next.back <= next.depart)
      next.back = addDays(
        next.depart,
        Math.max(1, daysBetween(trip.depart, trip.back)),
      );
  }
  if (next.kind === "round_trip" && (change.depart || change.back))
    Object.assign(next, movedStay(trip, next));
  if (change.adults !== undefined) {
    const enough = (adults: string) =>
      String(Math.ceil((whole(adults) || 1) / MAX_PER_ROOM));
    if (trip.rooms === enough(trip.adults)) next.rooms = enough(next.adults);
  }
  return next;
}

/** A round trip's nights after its days moved: as long after the flights as they were. */
function movedStay(
  trip: NewTrip,
  next: NewTrip,
): Pick<NewTrip, "checkIn" | "checkOut"> {
  const days = [trip.depart, trip.back, trip.checkIn, trip.checkOut];
  if (![...days, next.depart, next.back].every(isDay)) return withStay(next);
  const checkIn = addDays(next.depart, daysBetween(trip.depart, trip.checkIn));
  const checkOut = addDays(next.back, daysBetween(trip.back, trip.checkOut));
  return checkOut > checkIn ? { checkIn, checkOut } : withStay(next);
}

/** The form for another kind of trip, keeping the route and days that still fit. */
export function switchKind(
  trip: NewTrip,
  kind: TripKind,
  placeOf: PlaceOf,
): NewTrip {
  if (kind === trip.kind) return trip;
  const first = trip.flights[0];
  const next: NewTrip = { ...trip, kind, checkIn: "", checkOut: "" };
  if (trip.kind === "multi_city" && first) {
    next.origin = first.origin;
    next.destination = first.destination;
    next.depart = first.date;
    const last = trip.flights.at(-1)?.date ?? "";
    next.back = last > first.date ? last : addDays(first.date, 5);
  }
  if (kind === "multi_city") {
    const middle = isDay(trip.depart) ? addDays(trip.depart, 4) : trip.depart;
    next.flights = [
      {
        origin: trip.origin,
        destination: trip.destination,
        date: trip.depart,
      },
      { origin: trip.destination, destination: "", date: middle },
    ];
  }
  if (kind === "one_way" || kind === "multi_city") return withStay(next);
  return withStay(
    editTrip({ ...next, destination: trip.destination }, next, placeOf),
  );
}

/** With a stay filled in: from the first flight to the next one, or five nights after a one-way. */
function withStay(trip: NewTrip): NewTrip {
  const [first, second] = trip.flights;
  const from =
    trip.kind === "multi_city" ? (first?.date ?? "") : trip.depart;
  if (!isDay(from)) return trip;
  const next = trip.kind === "multi_city" ? second?.date : trip.back;
  const to =
    trip.kind !== "one_way" && next && next > from ? next : addDays(from, 5);
  return { ...trip, checkIn: from, checkOut: to };
}

/** One flight of a multi-city trip changed. The next one leaves from where it lands. */
export function editFlight(
  trip: NewTrip,
  index: number,
  change: Partial<FlightDraft>,
  placeOf: PlaceOf,
): NewTrip {
  const old = trip.flights[index];
  if (!old) return trip;
  const flights = trip.flights.map((flight, at) => {
    if (at === index) return { ...flight, ...change };
    const follows =
      at === index + 1 &&
      change.destination !== undefined &&
      (flight.origin === "" || flight.origin === old.destination);
    return follows
      ? { ...flight, origin: change.destination as string }
      : flight;
  });
  const next = editTrip(trip, { flights }, placeOf);
  const kept =
    trip.checkIn === trip.flights[0]?.date &&
    trip.checkOut === trip.flights[1]?.date;
  return change.date !== undefined && index < 2 && kept ? withStay(next) : next;
}

export function addFlight(trip: NewTrip): NewTrip {
  const last = trip.flights.at(-1);
  if (trip.flights.length >= MAX_FLIGHTS) return trip;
  return {
    ...trip,
    flights: [
      ...trip.flights,
      {
        origin: last?.destination ?? "",
        destination: "",
        date: last && isDay(last.date) ? addDays(last.date, 3) : "",
      },
    ],
  };
}

export function removeFlight(
  trip: NewTrip,
  index: number,
  placeOf: PlaceOf,
): NewTrip {
  if (trip.flights.length <= 2) return trip;
  const flights = trip.flights.filter((_, at) => at !== index);
  const next = editTrip(trip, { flights }, placeOf);
  return index < 2 ? withStay(next) : next;
}

/** A one-way trip's first day moved: the stay moves with it. */
export function moveDeparture(
  trip: NewTrip,
  depart: string,
  placeOf: PlaceOf,
): NewTrip {
  const next = editTrip(trip, { depart }, placeOf);
  if (trip.kind !== "one_way" || !isDay(depart)) return next;
  if (!isDay(trip.checkIn) || !isDay(trip.checkOut) || !isDay(trip.depart))
    return withStay(next);
  const moved = daysBetween(trip.depart, depart);
  return {
    ...next,
    checkIn: addDays(trip.checkIn, moved),
    checkOut: addDays(trip.checkOut, moved),
  };
}

// ---------------------------------------------------------------- problems

const fullDay = (day: string) => `${formatShortDate(day)}, ${day.slice(0, 4)}`;

/** What is wrong with the form, in words, or null. */
export function tripProblem(trip: NewTrip, today: string): string | null {
  const latest = addDays(today, HORIZON_DAYS);
  const open = (day: string) => isDay(day) && day >= today && day <= latest;
  const { kind, flights } = trip;
  if (kind === "multi_city") {
    for (const [index, flight] of flights.entries()) {
      const before = flights[index - 1];
      if (
        !isAirport(flight.origin) ||
        !isAirport(flight.destination) ||
        flight.origin === flight.destination ||
        !open(flight.date) ||
        (before && flight.date < before.date)
      )
        return `Check the route and date of flight ${index + 1}. Each flight must follow the previous arrival.`;
    }
  } else if (kind === "hotel") {
    if (!isAirport(trip.destination)) return "Choose where you're staying.";
  } else if (!isAirport(trip.origin) || !isAirport(trip.destination))
    return "Choose both airports.";
  else if (trip.origin === trip.destination)
    return "Choose different airports for departure and arrival.";

  if (isWindow(trip)) {
    const nights = whole(trip.nights);
    if (nights === null || nights < MIN_NIGHTS || nights > MAX_NIGHTS)
      return `Choose ${MIN_NIGHTS}–${MAX_NIGHTS} nights away.`;
    const departures =
      open(trip.first) && open(trip.last)
        ? daysBetween(trip.first, trip.last) + 1
        : 0;
    if (departures < 1 || departures > MAX_DEPARTURES)
      return `Choose 1–${MAX_DEPARTURES} consecutive departure dates within the next ${HORIZON_DAYS} days.`;
    if (addDays(trip.last, nights) > latest)
      return `Your last return falls after ${fullDay(latest)}. Move the window earlier.`;
  } else if (kind !== "multi_city") {
    const ends = kind === "one_way" || (open(trip.back) && trip.back > trip.depart);
    if (!open(trip.depart) || !ends)
      return `Check your dates. Travel from ${fullDay(today)} through ${fullDay(latest)}.`;
  }

  const adults = whole(trip.adults);
  const rooms = hasHotel(trip) ? whole(trip.rooms) : 1;
  const fits = (count: number | null) =>
    count !== null && count >= 1 && count <= MAX_PARTY;
  if (!fits(adults) || !fits(rooms))
    return `Choose 1–${MAX_PARTY} adults and 1–${MAX_PARTY} rooms.`;
  if (hasHotel(trip)) {
    const [people, beds] = [adults as number, rooms as number];
    if (beds > people || beds * MAX_PER_ROOM < people)
      return `Allow 1–${MAX_PER_ROOM} adults per room.`;
    if (!trip.city.trim()) return "Enter the hotel's city.";
  }
  if (asksStay(trip)) {
    const arrives = kind === "multi_city" ? flights[0].date : trip.depart;
    let leaves = latest;
    if (kind === "multi_city") leaves = flights[1].date;
    else if (kind === "round_trip") leaves = trip.back;
    if (
      !open(trip.checkIn) ||
      !open(trip.checkOut) ||
      trip.checkIn < arrives ||
      trip.checkOut <= trip.checkIn ||
      trip.checkOut > leaves
    )
      return "Check in after arrival and choose at least one night before leaving.";
  }
  return null;
}

// ---------------------------------------------------------------- what it sends

/** What the trip is called: "Munich", or "Vienna & London". */
export function tripName(trip: NewTrip, placeOf: PlaceOf): string {
  const place = (code: string) => placeOf(code) ?? code;
  if (trip.kind !== "multi_city") return (place(trip.destination) || trip.city).slice(0, 100);
  const home = trip.flights[0]?.origin;
  const stops = trip.flights
    .map(({ destination }) => destination)
    .filter((code, index, all) => code !== home && all.indexOf(code) === index);
  const names = stops.length > 0 ? stops : [trip.flights[0]?.destination ?? ""];
  return names.slice(0, 2).map(place).join(" & ").slice(0, 100);
}

/** The trip to price. Only for a form without a problem. */
export function tripPayload(trip: NewTrip, placeOf: PlaceOf): TripCreate {
  const adults = whole(trip.adults) ?? 1;
  const rooms = whole(trip.rooms) ?? 1;
  const hotel = hasHotel(trip);
  const flies = trip.kind !== "hotel";
  const round = trip.kind === "round_trip" || trip.kind === "hotel";
  const legs =
    trip.kind === "multi_city"
      ? trip.flights.map(({ origin, destination, date }) => ({
          origin,
          destination,
          depart_date: date,
        }))
      : null;
  const origin = flies
    ? (legs?.[0].origin ?? trip.origin)
    : trip.destination === ANYWHERE[0]
      ? ANYWHERE[1]
      : ANYWHERE[0];
  return {
    name: trip.name || tripName(trip, placeOf),
    origin_airport: origin,
    destination_code: legs?.[0].destination ?? trip.destination,
    is_round_trip: round,
    depart_date: legs?.[0].depart_date ?? trip.depart,
    return_date: legs ? legs.at(-1)?.depart_date : round ? trip.back : null,
    adults,
    track_flights: flies,
    track_hotels: hotel,
    flight_prefs: flies
      ? {
          airlines: trip.airlines,
          stops_mode: trip.stops as Schemas["StopsMode"],
          cabin: trip.cabin as Schemas["CabinClass"],
          include_basic_fares: trip.basicFares,
          include_agency_fares: trip.agencyFares,
        }
      : null,
    hotel_prefs: hotel
      ? {
          rooms,
          adults_per_room: Math.ceil(adults / rooms),
          city: trip.city.trim(),
          room_selection_mode: "cheapest",
          min_star_rating: trip.stars,
          preferred_room_types: trip.roomTypes,
          preferred_views: trip.views,
          check_in: ownStay(trip) ? trip.checkIn : null,
          check_out: ownStay(trip) ? trip.checkOut : null,
        }
      : null,
    notification_prefs: {
      threshold_type: "trip_total",
      threshold_value: 0,
      notify_without_threshold: true,
      email_enabled: true,
    },
    legs,
  };
}

/** The same form as the Best Week Finder's search, for a window of days. */
export function windowSearch(trip: NewTrip): SearchDraft {
  return {
    origin: trip.origin,
    destination: trip.destination,
    exact: false,
    first: trip.first,
    last: trip.last,
    nights: trip.nights,
    adults: trip.adults,
    hotel: trip.hotel ? "sample" : "off",
    city: trip.city,
    rooms: trip.rooms,
    cabin: trip.cabin,
    stops: trip.stops === "nonstop" ? "nonstop" : "any",
    basicFares: trip.basicFares,
    agencyFares: trip.agencyFares,
    airlines: trip.airlines,
    stars: trip.stars,
  };
}

// ---------------------------------------------------------------- back into the form

type SavedTrip = Pick<
  TripDetail,
  | "origin_airport"
  | "destination_code"
  | "depart_date"
  | "return_date"
  | "adults"
  | "legs"
  | "flight_prefs"
> & {
  track_flights?: boolean | null;
  track_hotels?: boolean | null;
  hotel_prefs?: Partial<Schemas["HotelPrefs"]> | null;
};

/** The form for a saved trip, as it was filled in. `name` is the draft's own. */
export function formOf(
  trip: SavedTrip,
  today: string,
  placeOf: PlaceOf,
  name = "",
): NewTrip {
  const legs = trip.legs ?? [];
  const { flight_prefs: fares, hotel_prefs: stay } = trip;
  const [out, home] = legs;
  const plain =
    legs.length === 2 &&
    out.origin === home.destination &&
    out.destination === home.origin;
  let kind: TripKind = "round_trip";
  if (trip.track_flights === false) kind = "hotel";
  else if (legs.length > 1 && !plain) kind = "multi_city";
  else if (!trip.return_date) kind = "one_way";
  const empty = emptyTrip(today);
  const city = stay?.city ?? "";
  return {
    ...empty,
    name,
    roomTypes: stay?.preferred_room_types ?? [],
    views: stay?.preferred_views ?? [],
    kind,
    origin: kind === "hotel" ? "" : trip.origin_airport,
    destination: trip.destination_code,
    depart: trip.depart_date,
    back: trip.return_date ?? addDays(trip.depart_date, 8),
    flights:
      kind === "multi_city"
        ? legs.map(({ origin, destination, depart_date }) => ({
            origin,
            destination,
            date: depart_date,
          }))
        : [],
    adults: String(trip.adults),
    rooms: String(stay?.rooms ?? 1),
    hotel: trip.track_hotels !== false,
    city,
    ownCity: city !== "" && city !== placeOf(legs[0]?.destination ?? trip.destination_code),
    stars: stay?.min_star_rating ?? null,
    checkIn: stay?.check_in ?? trip.depart_date,
    checkOut: stay?.check_out ?? trip.return_date ?? "",
    cabin: fares?.cabin ?? "economy",
    stops: fares?.stops_mode ?? "any",
    airlines: fares?.airlines ?? [],
    basicFares: fares?.include_basic_fares ?? false,
    agencyFares: fares?.include_agency_fares ?? false,
  };
}

/** A form kept on the device, or null for anything that isn't one. */
export function readForm(text: string | null, today: string): NewTrip | null {
  if (!text) return null;
  try {
    const saved: unknown = JSON.parse(text);
    if (saved === null || typeof saved !== "object") return null;
    const kept = saved as Record<string, unknown>;
    const form = emptyTrip(today) as unknown as Record<string, unknown>;
    for (const key of Object.keys(form)) {
      const value = kept[key];
      const fits =
        key === "stars"
          ? value === null || typeof value === "number"
          : Array.isArray(form[key])
            ? Array.isArray(value)
            : typeof value === typeof form[key];
      if (!fits) return null;
      form[key] = value;
    }
    const trip = form as unknown as NewTrip;
    const whole = trip.flights.every((flight) =>
      [flight?.origin, flight?.destination, flight?.date].every(
        (part) => typeof part === "string",
      ),
    );
    return whole && TRIP_KINDS.some(([kind]) => kind === trip.kind)
      ? trip
      : null;
  } catch {
    return null;
  }
}

/** Whether there is anything in the form worth keeping. */
export function isStarted(trip: NewTrip): boolean {
  return Boolean(
    trip.origin ||
      trip.destination ||
      (trip.ownCity && trip.city) ||
      trip.flights.some(({ origin, destination }) => origin || destination),
  );
}

// ---------------------------------------------------------------- the itinerary card

export interface Recap {
  title: string;
  when: string;
  party: string;
  /** "Economy", or "3 flights". Null for a hotel alone. */
  flights: string | null;
  /** "1 room · 8 nights". Null without a hotel. */
  stay: string | null;
  /** "Check in Sep 19 · Munich" */
  checkIn: string | null;
}

export function recap(
  trip: NewTrip,
  problem: string | null,
  placeOf: PlaceOf,
): Recap {
  const codes =
    trip.kind === "multi_city"
      ? trip.flights.flatMap(({ origin, destination }, index) =>
          index > 0 && trip.flights[index - 1].destination === origin
            ? [destination]
            : [origin, destination],
        )
      : [trip.origin, trip.destination];
  const title =
    trip.kind === "hotel"
      ? (placeOf(trip.destination) ?? trip.destination)
      : codes.filter(Boolean).join(" → ");
  const stays = hasHotel(trip) && !problem;
  const from = asksStay(trip) ? trip.checkIn : trip.depart;
  const to = asksStay(trip) ? trip.checkOut : trip.back;
  const rooms = plural(whole(trip.rooms) ?? 1, "room");
  const window = isWindow(trip);
  let when = "Check your trip details";
  if (!problem) {
    if (window) when = `${daySpan(trip.first, trip.last)} · ${trip.nights} nights away`;
    else if (trip.kind === "multi_city")
      when = dateSpan(trip.flights[0].date, trip.flights.at(-1)?.date);
    else
      when = dateSpan(trip.depart, trip.kind === "one_way" ? null : trip.back);
  }
  const nights = window
    ? Number(trip.nights)
    : stays
      ? daysBetween(from, to)
      : 0;
  return {
    title: title || "Your trip",
    when,
    party: plural(whole(trip.adults) ?? 1, "adult"),
    flights:
      trip.kind === "hotel"
        ? null
        : trip.kind === "multi_city"
          ? plural(trip.flights.length, "flight")
          : cabinName(trip.cabin),
    stay: stays
      ? [rooms, window || nights > 0 ? `${window ? "up to " : ""}${plural(nights, "night")}` : null]
          .filter(Boolean)
          .join(" · ")
      : null,
    checkIn: !stays || window
      ? null
      : `Check in ${formatShortDate(from)} · ${trip.city.trim()}`,
  };
}

/** "Economy · Nonstop · Direct sellers", what the folded flight preferences hold. */
export function fareSummary(trip: NewTrip): string {
  const stops = { nonstop: "Nonstop", "1-stop": "Up to 1 stop" }[trip.stops];
  return [
    cabinName(trip.cabin),
    stops ?? "Any stops",
    trip.agencyFares ? "Agencies allowed" : "Direct sellers",
  ].join(" · ");
}

// ---------------------------------------------------------------- Review prices

/** How often to ask for news while prices are on their way. */
export const REVIEW_POLL_MS = 3_000;

/** A choice the last answer no longer has. Nothing takes its place until the traveler says so. */
export interface LostPick {
  kind: "flight" | "hotel";
  /** The flight's leg, to clear or change it. */
  legId: string | null;
  /** "Lufthansa LH 459 is no longer available for SFO to MUC." */
  text: string;
}

const listed = (names: readonly string[]) =>
  names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
    : names[0];

/**
 * "LH 459 and Platzl Hotel don't fit your changes. …": named, so nothing takes a pick's place unseen.
 * A flight that came along with another one's pick is named too: nobody chose it yet.
 */
export function droppedText(
  lost: readonly { label: string; filled_with?: string | null }[],
): { text: string; action: string } {
  const filled = lost.flatMap(({ filled_with }) => filled_with ?? []);
  const gone = `${listed(lost.map(({ label }) => label))} ${lost.length > 1 ? "don't" : "doesn't"} fit your changes.`;
  const came = `${listed(filled)} came with the other flight you chose`;
  if (filled.length === 0)
    return {
      text: `${gone} Choose again below, or use the cheapest we found.`,
      action: "Use the cheapest",
    };
  // What came along stays: the other flight's price is for the two together.
  if (filled.length < lost.length)
    return {
      text: `${gone} ${came}. Choose again below, or keep that and use the cheapest for the rest.`,
      action: "Use the cheapest",
    };
  const it = filled.length > 1 ? "them" : "it";
  return {
    text: `${gone} ${came}. Keep ${it}, or choose again below.`,
    action: `Keep ${it}`,
  };
}

/** The saved choices that the last check didn't find, from each flight's row and the hotel's. */
export function lostPicks(
  rows: readonly { legId: string; view: LegView }[],
  hotel: { picked: string | null; listed: boolean; checking: boolean },
): LostPick[] {
  const flights = rows.flatMap(({ legId, view }): LostPick[] =>
    view.state === "pick_not_listed" || view.state === "not_on_one_ticket"
      ? [{ kind: "flight", legId, text: `${view.problem}.` }]
      : [],
  );
  const gone = hotel.picked !== null && !hotel.listed && !hotel.checking;
  return [
    ...flights,
    ...(gone
      ? [
          {
            kind: "hotel" as const,
            legId: null,
            text: `${hotel.picked} unavailable.`,
          },
        ]
      : []),
  ];
}

/** "Saved for review until 4:12 PM.", so nobody is surprised by its end. */
export function expiryText(expires: string, now: Date, timeZone?: string): string {
  const end = new Date(expires);
  const day = (date: Date) => date.toLocaleDateString("en-US", { timeZone });
  const time = end.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
  const when =
    day(end) === day(now)
      ? time
      : `${end.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone })}, ${time}`;
  return `Saved for review until ${when}.`;
}

/**
 * Why there is no room, before the list of trips to pause. The plan's places are not the only
 * limit: with one of them free (or the plan unknown) the server's own words say what it was.
 */
export function capacityText(
  active: number,
  plan: { trial: boolean; allowed: number } | null,
  said: string,
): string {
  if (!plan || active < plan.allowed) return said;
  const full =
    active === 1
      ? plan.trial
        ? "Your trial includes one active trip."
        : "Your plan includes one active trip."
      : active === 2
        ? "Both active trips are in use."
        : `All ${active === 3 ? "three" : active} active trips are in use.`;
  return `${full} Pause one to continue. Its history and your current choices will stay here.`;
}

/**
 * What to say when pausing `name` for another trip went wrong. Only an answer from the server
 * (`status`) is proof that nothing was saved: without one, the save may have gone through.
 */
export function pauseProblem(why: string, name: string, status: number | null): string {
  return status !== null && status >= 400 && status < 500
    ? `${why} ${name} is still tracked.`
    : `${why} We don't know if ${name} was paused. Try again to be sure.`;
}
