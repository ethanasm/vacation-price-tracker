/**
 * Several sets of flights on one trip's price chart: what each line draws and says.
 * Pure. The mobile app keeps a copy (apps/mobile/lib/compare-flights.ts); keep the two in step.
 */
import type { PriceSnapshot, TripDetail } from "./api";
import { dayNumber } from "./chart-scale";
import { formatFlightTime, formatPrice } from "./format";
import { carrierNames, optionCarriers, shownOption } from "./leg-board";
import { localDayKey } from "./local-day";
import { formatDayLabel, parsePrice } from "./price-history";
import { chartShape, flightName, HISTORY_DAYS, landsLater, lowestOf, type PricePoint, stopsLine } from "./trip-board";
// ---- the same in both apps from here on ----

export type ComparedSet = NonNullable<TripDetail["compared_flights"]>[number];
type Flight = ComparedSet["flights"][number];
type Leg = NonNullable<TripDetail["legs"]>[number];

/** One set of flights that could be added, and its flights by leg. */
export interface CompareOptions {
  legs: { leg_id: string; flights: Flight[] }[];
  options: { keys: string[]; price: string; check_id: string; priced_at: string; first_priced_at: string }[];
  more?: boolean;
}

export const LETTERS = ["A", "B", "C"] as const;
export const MAX_COMPARED = LETTERS.length;
/** How many sets the list opens with. */
export const FIRST_OPTIONS = 5;

/** What a row says of a flight. */
type Facts = Pick<Flight, "label"> & Partial<Pick<Flight, "departure_time" | "arrival_time" | "stops" | "carriers">>;

/** One line of the chart and its row. */
export interface ChartLine {
  /** Null for the tracked flights. */
  id: string | null;
  /** 0, 1 or 2: the letter and color. -1 for the tracked flights. */
  slot: number;
  name: string;
  airline: string | null;
  flights: Facts[];
  points: PricePoint[];
  /** The newest day's price: the last check's, where the line draws the day's cheapest. */
  latest: number | null;
}

// ---------------------------------------------------------------- lines

/**
 * What a compared set cost on each of the viewer's days: the cheapest check of the day, and the last one.
 * On a trip that tracks a hotel too, each check's own hotel price is in it, as in the tracked total.
 */
export function comparedDays(
  set: Pick<ComparedSet, "prices">,
  history: readonly Pick<PriceSnapshot, "id" | "created_at" | "flight_price" | "hotel_price">[],
  withHotel: boolean,
): { points: PricePoint[]; latest: number | null } {
  // When no check ever had a hotel price, the flights stand alone, as the tracked total does.
  const needHotel = withHotel && history.some((check) => parsePrice(check.hotel_price) !== null);
  const days = new Map<string, { value: number; at: string; last: number }>();
  for (const check of history) {
    const fare = parsePrice(set.prices?.[check.id]);
    const hotel = parsePrice(check.hotel_price);
    const day = localDayKey(check.created_at);
    if (fare === null || !day || (needHotel && hotel === null)) continue;
    const value = fare + (needHotel ? (hotel ?? 0) : 0);
    const known = days.get(day);
    const newer = !known || check.created_at > known.at;
    days.set(day, {
      value: Math.min(value, known?.value ?? value),
      at: newer ? check.created_at : known.at,
      last: newer ? value : known.last,
    });
  }
  const sorted = [...days].sort(([a], [b]) => (a < b ? -1 : 1));
  return {
    points: sorted.map(([day, { value }]) => ({ day, label: formatDayLabel(day), value })),
    latest: sorted.at(-1)?.[1].last ?? null,
  };
}

/** Each check's hotel price, for a trip whose total has one. */
export function hotelPrices(history: Parameters<typeof comparedDays>[1]): Map<string, number> {
  return new Map(
    history.flatMap((check): [string, number][] => {
      const price = parsePrice(check.hotel_price);
      return price === null ? [] : [[check.id, price]];
    }),
  );
}

const nameOfAll = (flights: readonly Facts[]) => flights.map(({ label }) => flightName(label)).join(" · ");

/** Names that wrap between flights, never inside one. */
export const unbroken = (name: string) => name.replace(/(\w) (?=\d)/g, "$1\u00a0");

function airlineOf(flights: readonly Facts[], nameOf: (code: string) => string): string | null {
  return carrierNames(
    flights.flatMap(({ carriers }) => carriers ?? []),
    nameOf,
  );
}

/** The tracked line and the compared ones, all cut to the same 30 days. */
export function chartLines(
  trip: Pick<TripDetail, "legs" | "compared_flights">,
  tracked: { points: PricePoint[]; price: number | null },
  history: Parameters<typeof comparedDays>[1],
  withHotel: boolean,
  nameOf: (code: string) => string,
): ChartLine[] {
  const legs = trip.legs ?? [];
  const sets = trip.compared_flights ?? [];
  const picked = legs.every((leg) => leg.picked_key);
  const flights = picked ? legs.map(trackedFacts) : [];
  const lines: ChartLine[] = [
    {
      id: null,
      slot: -1,
      // Without a pick for every flight the line follows each day's cheapest, whichever flights those were.
      name: picked ? nameOfAll(flights) : "Cheapest flights",
      airline: airlineOf(flights, nameOf),
      flights,
      points: tracked.points,
      latest: tracked.price,
    },
    ...sets.map((set) => ({
      id: set.id,
      slot: set.slot,
      name: nameOfAll(set.flights),
      airline: airlineOf(set.flights, nameOf),
      flights: set.flights,
      ...comparedDays(set, history, withHotel),
    })),
  ];
  const newest = Math.max(...lines.flatMap(({ points }) => points.slice(-1).map((point) => dayNumber(point.day))));
  return lines.map((line) => ({
    ...line,
    points: line.points.filter((point) => newest - dayNumber(point.day) <= HISTORY_DAYS),
  }));
}

function trackedFacts(leg: Leg): Facts {
  const option = shownOption(leg);
  const saved = leg.picked_label ?? leg.picked_key ?? "";
  // The list can show another flight while the picked one is missing.
  return option && option.key === leg.picked_key ? { ...option, carriers: optionCarriers(option) } : { label: saved };
}

// ---------------------------------------------------------------- chart

export interface ChartDay {
  day: string;
  label: string;
  x: number;
}

export interface LineShape {
  solid: string;
  /** Over the days this set had no price. */
  gap: string;
  /** One for each of the chart's days, null where there was no price. */
  dots: ({ x: number; y: number } | null)[];
  /** Where a history that began after the others starts. */
  start: { x: number; y: number } | null;
  end: { x: number; y: number } | null;
  /** The height of its letter at the chart's edge. */
  badge: number;
}

export interface LinesShape {
  days: ChartDay[];
  lines: LineShape[];
  targetY: number | null;
}

const BADGE = 18;

/** All the lines on one scale. The last `right` units are kept for their letters. */
export function linesShape(
  lines: readonly (readonly PricePoint[])[],
  target: number | null,
  { width, height, right }: { width: number; height: number; right: number },
): LinesShape {
  const all = lines.flat().sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const shape = chartShape(all, target, { width: width - right, height });
  const at = new Map(all.map((point, i) => [point, shape.dots[i]]));
  const days: ChartDay[] = [];
  all.forEach((point, i) => {
    if (days.at(-1)?.day !== point.day) days.push({ day: point.day, label: point.label, x: shape.dots[i].x });
  });
  const drawn = lines.map((points): LineShape => {
    const dots = days.map(({ day }) => {
      const point = points.find((each) => each.day === day);
      return (point && at.get(point)) ?? null;
    });
    let solid = "";
    let gap = "";
    let before = -1;
    dots.forEach((dot, i) => {
      if (!dot) return;
      const here = `${dot.x} ${dot.y}`;
      const last = before < 0 ? null : dots[before];
      if (last && i - before === 1) solid += `L${here}`;
      else solid += `M${here}`;
      if (last && i - before > 1) gap += `M${last.x} ${last.y}L${here}`;
      before = i;
    });
    const first = dots.findIndex(Boolean);
    const end = before < 0 ? null : dots[before];
    return { solid, gap, dots, start: first > 0 ? dots[first] : null, end, badge: end?.y ?? 0 };
  });
  spread(
    drawn.filter((line) => line.end),
    height,
  );
  return { days, lines: drawn, targetY: shape.targetY };
}

/** Moves the letters apart so none covers another, each as near its line's end as that allows. */
function spread(lines: LineShape[], height: number) {
  const order = [...lines].sort((a, b) => a.badge - b.badge);
  let floor = BADGE / 2;
  for (const line of order) {
    line.badge = Math.max(line.badge, floor);
    floor = line.badge + BADGE;
  }
  let ceiling = height - BADGE / 2;
  for (const line of order.reverse()) {
    line.badge = Math.min(line.badge, ceiling);
    ceiling = line.badge - BADGE;
  }
}

// ---------------------------------------------------------------- rows

/** "$193 less", "$53 more" or "Same price" than the tracked flights that day. Null without both prices. */
export function difference(
  price: number | null,
  tracked: number | null,
): { text: string; direction: "up" | "down" | "flat" } | null {
  if (price === null || tracked === null) return null;
  const gap = Math.round(price) - Math.round(tracked);
  if (gap === 0) return { text: "Same price", direction: "flat" };
  return gap < 0
    ? { text: `${formatPrice(-gap)} less`, direction: "down" }
    : { text: `${formatPrice(gap)} more`, direction: "up" };
}

/** A line's price on one of the chart's days. With no day pointed at, its newest day's last check. */
export function priceOn(line: ChartLine, days: readonly Pick<ChartDay, "day">[], day: string | null): number | null {
  const newest = days.at(-1)?.day;
  const point = line.points.find((each) => each.day === (day ?? newest));
  // The board's own number is the last check's, and its row has to agree with it.
  if (day === null && (line.slot < 0 || point)) return line.latest;
  return point?.value ?? null;
}

/** "since Jan 2" for a later start, else "2 days missing". */
function historyNote(line: ChartLine, days: readonly ChartDay[]): string | null {
  const first = days.findIndex(({ day }) => day === line.points[0]?.day);
  if (first < 0) return null;
  if (first > 0) return `since ${days[first].label}`;
  const missing = days.length - line.points.length;
  return missing > 0 ? `${missing} ${missing === 1 ? "day" : "days"} missing` : null;
}

/** "Tracked · United", "Delta · since Jan 2". */
export function rowFacts(line: ChartLine, days: readonly ChartDay[]): string {
  return [line.slot < 0 ? "Tracked" : null, line.airline, historyNote(line, days)].filter(Boolean).join(" · ");
}

/** A round trip's two flights are "Out" and "Back"; any other trip's go by their airports. */
export function legNames(legs: readonly Pick<Leg, "origin" | "destination">[]): string[] {
  const [out, back] = legs;
  if (legs.length === 2 && out.origin === back.destination && out.destination === back.origin) return ["Out", "Back"];
  return legs.map((leg) => `${leg.origin} → ${leg.destination}`);
}

/** An open row's lines: "Out 8:05 AM to 4:20 PM · Nonstop", then "Lowest $2,928 on Jan 13". */
export function rowDetails(line: ChartLine, names: readonly string[]): string[] {
  const details = line.flights.map((flight, i) => {
    const times =
      flight.departure_time && flight.arrival_time
        ? [
            `${formatFlightTime(flight.departure_time)} to ${formatFlightTime(flight.arrival_time)}`,
            landsLater({ departure_time: flight.departure_time, arrival_time: flight.arrival_time }),
          ]
            .filter(Boolean)
            .join(" ")
        : flightName(flight.label);
    const stops = flight.stops == null ? null : stopsLine({ stops: flight.stops, stop_airports: [] });
    return [`${names[i] ?? ""} ${times}`.trim(), stops].filter(Boolean).join(" · ");
  });
  const low = lowestOf(line.points);
  return low ? [...details, `Lowest ${formatPrice(low.value)} on ${low.label}`] : details;
}

/** What a screen reader hears for a day: every line's price. */
export function spokenDay(lines: readonly ChartLine[], day: ChartDay): string {
  const prices = lines.map((line) => {
    const price = line.points.find((point) => point.day === day.day)?.value;
    const who = line.slot < 0 ? "tracked" : LETTERS[line.slot];
    return `${who} ${price === undefined ? "no price" : formatPrice(price)}`;
  });
  return [day.label, ...prices].join(", ");
}

// ---------------------------------------------------------------- adding

export interface OptionRow {
  keys: string[];
  name: string;
  /** "8:05 AM out · 5:15 PM back". */
  times: string;
  /** With the hotel price of the same check, when the trip's total has one. */
  price: number;
  /** "since Jan 2", or the day of a price that isn't the newest day's. */
  note: string | null;
  /** The line it is already on the chart as. */
  on: ComparedSet | null;
}

/** The sets to choose from, as the list shows them. */
export function optionRows(
  found: CompareOptions,
  legs: readonly Pick<Leg, "origin" | "destination">[],
  sets: readonly ComparedSet[],
  chart: { hotels: ReadonlyMap<string, number> | null; firstDay: string | null; checkedDay: string },
): OptionRow[] {
  const known = found.legs.map((leg) => new Map(leg.flights.map((flight) => [flight.key, flight])));
  const round = legNames(legs)[0] === "Out";
  return found.options.map(({ keys, price, check_id, priced_at, first_priced_at }) => {
    const flights = keys.map((key, i): Facts => known[i]?.get(key) ?? { label: key });
    const times = flights.flatMap((flight, i) => {
      if (!flight.departure_time) return [];
      const leaves = formatFlightTime(flight.departure_time);
      return [round ? `${leaves} ${i ? "back" : "out"}` : `${legs[i]?.origin ?? ""} ${leaves}`.trim()];
    });
    const [pricedDay, firstDay] = [localDayKey(priced_at), localDayKey(first_priced_at)];
    const older = pricedDay < chart.checkedDay;
    const late = chart.firstDay !== null && firstDay > chart.firstDay;
    const when = older ? `on ${formatDayLabel(pricedDay)}` : late ? `since ${formatDayLabel(firstDay)}` : null;
    const hotel = chart.hotels?.get(check_id);
    return {
      keys,
      name: nameOfAll(flights),
      times: times.join(" · "),
      price: Number(price) + (hotel ?? 0),
      note: [when, chart.hotels?.size && hotel === undefined ? "flights only" : null].filter(Boolean).join(", ") || null,
      on: sets.find((set) => set.flights.every((flight, i) => flight.key === keys[i])) ?? null,
    };
  });
}

/** One flight in a filter: "UA 1196 · 8:05 AM". */
export function choiceLabel(flight: Flight): string {
  return [flightName(flight.label), flight.departure_time ? formatFlightTime(flight.departure_time) : null]
    .filter(Boolean)
    .join(" · ");
}

/** "Show all 17", or "Show the 100 cheapest" when there are more than were sent. */
export function showAllLabel(found: Pick<CompareOptions, "options" | "more">): string {
  return found.more ? `Show the ${found.options.length} cheapest` : `Show all ${found.options.length}`;
}
