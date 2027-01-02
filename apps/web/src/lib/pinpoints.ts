/**
 * A route saved in Pinpoints, the sister app, on its way to becoming a trip here: what its link
 * says, what the preview tells about it, and the form it fills in. Pure. The mobile app keeps a
 * copy (apps/mobile/lib/pinpoints.ts); keep the two in step. The link's fields are agreed with
 * Pinpoints (apps/api/tests/fixtures/pinpoints/contract.json), and it never gives access to anything.
 */
import { addDays, HORIZON_DAYS } from "./compare";
import { editTrip, emptyTrip, type NewTrip } from "./new-trip";

export const PINPOINTS_URL = "https://pinpoints.ethanasm.me";

/** How long a route waits here, counted from its arrival. The server keeps the same limit. */
export const WAIT_MS = 30 * 60_000;
const MAX_LINK = 2048;

export type PinpointsSource = "pinpoints" | "pinpoints_ios";

export interface PinpointsRoute {
  source: PinpointsSource;
  type: "roundtrip" | "oneway";
  origin?: string;
  dest?: string;
  nonstop?: true;
  airline?: string;
  alliance?: string;
  month?: number;
  name?: string;
  hotel_city?: string;
  hotel_name?: string;
  hotel_program?: string;
  return_to?: string;
}

/** A route that waits for someone to sign in, get a plan or come back to it. */
export interface Waiting {
  route: PinpointsRoute;
  /** When it ends, in ms. */
  until: number;
  /** The first account that saw it. No other one gets it. */
  owner: string | null;
  /** `accepted`: its details were reviewed, so the form is next. `later`: asked to finish another time. */
  stage: "new" | "accepted" | "later";
}

/** Why a route can't be used any more, with the way back to where it came from. */
export interface Ended {
  ended: true;
  back: string;
}

const TEXTS = { name: 100, hotel_city: 120, hotel_name: 120, hotel_program: 120 } as const;
const ALLIANCES: Record<string, string> = { STAR_ALLIANCE: "Star Alliance", ONEWORLD: "oneworld", SKYTEAM: "SkyTeam" };
const MONTHS = [
  "January", "February", "March", "April", "May", "June", "July",
  "August", "September", "October", "November", "December",
]; // prettier-ignore

/** What a link's `return_to` may be: Pinpoints itself, and nothing that only looks like it. */
export function wayBack(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const url = new URL(text);
    return url.origin === PINPOINTS_URL && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

type PlaceOf = (airport: string) => string | null | undefined;

/** The route in a link, or null when it holds none. A field that isn't as agreed is left out. */
export function readRoute(query: URLSearchParams, placeOf: PlaceOf): PinpointsRoute | null {
  const source = query.get("from");
  if ((source !== "pinpoints" && source !== "pinpoints_ios") || query.toString().length > MAX_LINK) return null;
  const route: PinpointsRoute = { source, type: query.get("type") === "oneway" ? "oneway" : "roundtrip" };
  for (const field of ["origin", "dest"] as const) {
    const code = query.get(field) ?? "";
    if (/^[A-Z]{3}$/.test(code) && placeOf(code)) route[field] = code;
  }
  if (query.get("nonstop") === "1") route.nonstop = true;
  // One or the other, and only for flights. The airline filters prices and the alliance only hints, so a link with
  // both keeps the airline.
  if (route.origin || route.dest) {
    const airline = query.get("airline") ?? "";
    const alliance = query.get("alliance") ?? "";
    if (/^[A-Z0-9]{2}$/.test(airline)) route.airline = airline;
    else if (Object.hasOwn(ALLIANCES, alliance)) route.alliance = alliance;
  }
  const month = query.get("month") ?? "";
  if (/^(0[1-9]|1[0-2])$/.test(month)) route.month = Number(month);
  for (const field of Object.keys(TEXTS) as (keyof typeof TEXTS)[]) {
    const text = query.get(field);
    if (text && text.length <= TEXTS[field]) route[field] = text;
  }
  const back = wayBack(query.get("return_to"));
  if (back) route.return_to = back;
  return isRoute(route) ? route : null;
}

/** `from` alone only says where someone came from. */
const isRoute = ({ origin, dest, hotel_city, hotel_name }: PinpointsRoute) =>
  Boolean(origin || dest || hotel_city || hotel_name);

/** The route as a link again, for the app or for the page after signing in. */
export function routeQuery({ source, month, nonstop, ...rest }: PinpointsRoute): string {
  const query = new URLSearchParams({ from: source, ...rest });
  if (nonstop) query.set("nonstop", "1");
  if (month) query.set("month", String(month).padStart(2, "0"));
  return query.toString();
}

/** A waiting route as it was stored, or null for anything that isn't one. */
export function readWaiting(text: string | null, placeOf: PlaceOf): Waiting | null {
  try {
    const kept = JSON.parse(text ?? "null") as Partial<Waiting> | null;
    if (!kept?.route || typeof kept.until !== "number") return null;
    const route = readRoute(new URLSearchParams(routeQuery(kept.route)), placeOf);
    const stage = kept.stage === "accepted" || kept.stage === "later" ? kept.stage : "new";
    return route && { route, until: kept.until, owner: typeof kept.owner === "string" ? kept.owner : null, stage };
  } catch {
    return null;
  }
}

export const arrived = (route: PinpointsRoute, now: number): Waiting => ({
  route,
  until: now + WAIT_MS,
  owner: null,
  stage: "new",
});

/** What is left of a waiting route for `userId` (null before signing in): itself, or that it ended. */
export function stillWaiting(waiting: Waiting, userId: string | null, now = Date.now()): Waiting | Ended {
  const mine = waiting.owner === null || waiting.owner === userId;
  return mine && now < waiting.until ? { ...waiting, owner: waiting.owner ?? userId } : endedWith(waiting.route);
}

export const endedWith = (route?: PinpointsRoute): Ended => ({ ended: true, back: route?.return_to ?? PINPOINTS_URL });

// ---------------------------------------------------------------- what the preview says

export interface Preview {
  kicker: string;
  title: string;
  places: string;
  /** "April 2027" */
  month: string | null;
  carried: string;
  confirm: string;
}

const list = (parts: readonly string[]) =>
  parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "");
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

/** The next time that month comes around: the first day of it that someone can still leave on. */
function nextMonth(month: number, today: string): { year: number; first: string } {
  const tomorrow = addDays(today, 1);
  const [year, now] = tomorrow.split("-").map(Number);
  const then = month < now ? year + 1 : year;
  const first = `${then}-${String(month).padStart(2, "0")}-01`;
  return { year: then, first: first > tomorrow ? first : tomorrow };
}

export function previewOf(
  route: PinpointsRoute,
  today: string,
  placeOf: PlaceOf,
  airlineName: (code: string) => string,
): Preview {
  const { origin, dest, month } = route;
  const flies = Boolean(origin || dest);
  const place = (code: string) => placeOf(code) ?? code;
  const round = route.type === "roundtrip";
  const carried = flies
    ? [
        origin && dest ? "departure and destination airports" : origin ? "departure airport" : "destination airport",
        round ? "round trip" : "one way",
        ...(route.nonstop ? ["nonstop flights"] : []),
        ...(route.airline ? [`${airlineName(route.airline)} flights`] : []),
      ]
    : [];
  if (route.hotel_city) carried.push("the hotel's city");
  const missing = [
    ...(flies && !origin ? ["where you leave from"] : []),
    ...(flies && !dest ? ["where you're going"] : []),
    ...(flies ? [] : ["the nearest airport"]),
    "dates",
    "travelers",
    "a hotel",
  ];
  const notes = [sentence(`choose ${list(missing)}`)];
  if (route.alliance) notes.push(`${ALLIANCES[route.alliance]} is a hint. No airline filter is applied.`);
  if (route.hotel_name) notes.push(`${route.hotel_name} isn't picked yet. Look for it once the prices are in.`);
  let title = route.hotel_city ?? route.hotel_name ?? "";
  let places = "Hotel";
  if (origin && dest) {
    title = `${origin} → ${dest}`;
    places = `${place(origin)} to ${place(dest)}`;
  } else if (dest) [title, places] = [`To ${dest}`, place(dest)];
  else if (origin) [title, places] = [`From ${origin}`, place(origin)];
  const named = month ? MONTHS[month - 1] : null;
  return {
    kicker: flies ? [round ? "Round trip" : "One way", ...(route.nonstop ? ["Nonstop"] : [])].join(" · ") : "Hotel",
    title,
    places,
    month: month && named ? `${named} ${nextMonth(month, today).year}` : null,
    carried: [
      ...(carried.length > 0 ? [sentence(list(carried))] : []),
      ...(named ? [`${named} is a suggestion.`] : []),
    ].join(" "),
    confirm: notes.join(" "),
  };
}

/** Said whatever the link held: it has no field for these. */
export const NOT_CARRIED = "Hotel programs, weather and flight time limits from Pinpoints won't filter prices.";

// ---------------------------------------------------------------- into the form

function kindOf(route: PinpointsRoute): NewTrip["kind"] {
  if (!route.origin && !route.dest) return "hotel";
  return route.type === "oneway" ? "one_way" : "round_trip";
}

/** The New trip form with the route filled in. Dates, travelers and the hotel are still to be confirmed. */
export function formFromRoute(route: PinpointsRoute, today: string, placeOf: PlaceOf): NewTrip {
  const empty = emptyTrip(today);
  const dates: Partial<NewTrip> = {};
  if (route.month) {
    const depart = nextMonth(route.month, today).first;
    const back = addDays(depart, 8);
    // Airlines sell about eleven months ahead, so last month's name can be too far away.
    if (back <= addDays(today, HORIZON_DAYS)) Object.assign(dates, { depart, back, checkIn: depart, checkOut: back });
  }
  const form = editTrip(
    { ...empty, ...dates, kind: kindOf(route) },
    {
      origin: route.origin ?? "",
      destination: route.dest ?? "",
      stops: route.nonstop ? "nonstop" : "any",
      airlines: route.airline ? [route.airline] : [],
    },
    placeOf,
  );
  return {
    ...form,
    ...(route.hotel_city ? { city: route.hotel_city, ownCity: true } : {}),
    name: route.name ?? "",
  };
}
