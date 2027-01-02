/**
 * What the redesigned trip page says and draws: the price board, the itinerary
 * rows and the comparison lists. Pure. Port of apps/web/src/lib/trip-board.ts;
 * keep the two in step.
 */
import { type AlertPrices, alertGap, type PriceAlert, startUpper } from './alert-line';
import { arrivalDays, buildChartSeries, durationLabel, formatMoneyString, type HotelOffer, type PriceSnapshot } from './aurora';
import { dayNumber } from './chart-scale';
import {
  carrierNames,
  fareText,
  itinerarySteps,
  type LegOption,
  type LegRowState,
  legRowState,
  optionCarriers,
  rowSummary,
  shownOption,
  type TripLegDetail,
  type TripTicketOut,
} from './leg-board';
import { formatShortDate } from './pair-verdict';
import { formatMoney } from './typed-price';

/** '$1,820', or a dash when there is no price. */
export function formatPrice(price: number | string | null): string {
  return price === null || Number.isNaN(Number(price)) ? '—' : formatMoneyString(String(price));
}

/** '4:35 PM' from an airport-local time, which carries no zone. */
export function formatFlightTime(iso: string): string {
  const time = /T(\d{2}):(\d{2})/.exec(iso);
  if (!time) return iso;
  const hour = Number(time[1]);
  return `${hour % 12 || 12}:${time[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** 'Jul 15, 6:00 AM', in the viewer's own time. */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// ---------------------------------------------------------------- history

/** One day's checks: the cheapest complete one, and each side of it. */
export interface DayPrices {
  day: string;
  label: string;
  total?: number;
  minFlight?: number;
  minHotel?: number;
}

/** A trip's checks by the viewer's day, oldest first. */
export function dailyPrices(history: PriceSnapshot[], bothSides: boolean): DayPrices[] {
  return buildChartSeries(history, null, null, { bothSides }).points.flatMap(({ day, label, total, minFlight, hotel }) =>
    day ? [{ day, label, total, minFlight, minHotel: hotel }] : [],
  );
}

export interface PricePoint {
  day: string;
  label: string;
  value: number;
}

/** How far back the board looks. */
export const HISTORY_DAYS = 30;
/** A typical price from fewer days than this would be a guess. */
const TYPICAL_MIN_DAYS = 5;

/** The days with a price, no older than `HISTORY_DAYS` before the newest. Oldest first, as given. */
export function recentPoints<T extends { day: string; label: string }>(
  rows: readonly T[],
  priceOf: (row: T) => number | undefined,
): PricePoint[] {
  const points = rows.flatMap((row) => {
    const value = priceOf(row);
    return value !== undefined && value > 0
      ? [{ day: row.day, label: row.label, value }]
      : [];
  });
  const newest = points.at(-1);
  return newest
    ? points.filter(
        (point) => dayNumber(newest.day) - dayNumber(point.day) <= HISTORY_DAYS,
      )
    : [];
}

export function lowestOf(points: readonly PricePoint[]): PricePoint | null {
  let low: PricePoint | null = null;
  for (const point of points)
    if (low === null || point.value < low.value) low = point;
  return low;
}

/** The middle price of the days checked, or null with too few of them. */
export function typicalOf(points: readonly PricePoint[]): number | null {
  if (points.length < TYPICAL_MIN_DAYS) return null;
  const sorted = points.map((point) => point.value).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The day before the newest one: what today's prices are compared with. */
export function dayBefore(points: readonly PricePoint[]): PricePoint | null {
  return points.at(-2) ?? null;
}

export interface PriceMove {
  direction: 'up' | 'down' | 'flat';
  /** '↑ $60', or 'Unchanged'. */
  text: string;
  /** The same for a screen reader: 'Up $60'. */
  spoken: string;
}

export function priceMove(
  now: number | null,
  before: number | null | undefined,
): PriceMove | null {
  if (now === null || before === null || before === undefined) return null;
  const change = Math.round(now) - Math.round(before);
  if (change === 0)
    return { direction: 'flat', text: 'Unchanged', spoken: 'Unchanged' };
  const amount = formatPrice(Math.abs(change));
  return change < 0
    ? { direction: 'down', text: `↓ ${amount}`, spoken: `Down ${amount}` }
    : { direction: 'up', text: `↑ ${amount}`, spoken: `Up ${amount}` };
}

// ---------------------------------------------------------------- chart

export interface ChartShape {
  line: string;
  area: string;
  dots: { x: number; y: number }[];
  /** Where the target's dashed line goes, or null when it is too far off to draw. */
  targetY: number | null;
}

/** The line through `points` in a `width` by `height` box, days at their true distance. */
export function chartShape(
  points: readonly PricePoint[],
  target: number | null,
  { width, height, pad = 8 }: { width: number; height: number; pad?: number },
): ChartShape {
  if (points.length === 0)
    return { line: '', area: '', dots: [], targetY: null };
  const values = points.map((point) => point.value);
  let low = Math.min(...values);
  let high = Math.max(...values);
  const room = Math.max((high - low) * 1.5, high * 0.1);
  const drawn =
    target !== null && target >= low - room && target <= high + room
      ? target
      : null;
  if (drawn !== null) {
    low = Math.min(low, drawn);
    high = Math.max(high, drawn);
  }
  const air = Math.max((high - low) * 0.15, 1);
  const bottom = low - air;
  const top = high + air;
  const first = dayNumber(points[0].day);
  const span = dayNumber(points[points.length - 1].day) - first;
  const round = (n: number) => Math.round(n * 10) / 10;
  const x = (day: string) =>
    round(
      span === 0
        ? width - pad
        : pad + ((dayNumber(day) - first) / span) * (width - 2 * pad),
    );
  const y = (value: number) =>
    round(pad + ((top - value) / (top - bottom)) * (height - 2 * pad));
  const dots = points.map((point) => ({ x: x(point.day), y: y(point.value) }));
  const line = dots
    .map((dot, i) => `${i ? 'L' : 'M'}${dot.x} ${dot.y}`)
    .join(' ');
  return {
    line,
    area: `${line} V${height} H${dots[0].x} Z`,
    dots,
    targetY: drawn === null ? null : y(drawn),
  };
}

/** About how wide and tall "Target $12,345.67" is on the chart. */
const LABEL = { width: 112, above: 8, below: 17, middle: 5 };

/** Where the target's label goes: over or under its line, at the end where the price lines are farthest from it. */
export function targetLabel(
  { dots: first, targetY }: Pick<ChartShape, 'dots' | 'targetY'>,
  { width, height, pad = 7 }: { width: number; height: number; pad?: number },
  others: readonly ChartShape['dots'][] = [],
): { x: number; y: number; anchor: 'start' | 'end' } | null {
  if (targetY === null) return null;
  // A price line's height at `x`, between the two days around it.
  const lineAt = (dots: ChartShape['dots'], x: number) => {
    const next = dots.findIndex((dot) => dot.x >= x);
    if (next <= 0) return dots[next === 0 ? 0 : dots.length - 1].y;
    const [a, b] = [dots[next - 1], dots[next]];
    return a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y);
  };
  let best: { x: number; y: number; anchor: 'start' | 'end' } | null = null;
  let most = -1;
  for (const anchor of ['start', 'end'] as const)
    for (const y of [targetY - LABEL.above, targetY + LABEL.below]) {
      if (y < LABEL.below || y > height - 4) continue;
      const from = anchor === 'start' ? pad : width - pad - LABEL.width;
      const gaps = [first, ...others].flatMap((dots) =>
        [0, 1, 2, 3, 4, 5, 6, 7, 8].map((step) =>
          Math.abs(lineAt(dots, from + (step / 8) * LABEL.width) - (y - LABEL.middle)),
        ),
      );
      const room = Math.min(...gaps);
      if (room > most) {
        most = room;
        best = { x: anchor === 'start' ? pad : width - pad, y, anchor };
      }
    }
  return best;
}

/** The point nearest `x`, for a finger or pointer on the chart. */
export function nearestDot(dots: readonly { x: number }[], x: number): number {
  let best = 0;
  dots.forEach((dot, i) => {
    if (Math.abs(dot.x - x) < Math.abs(dots[best].x - x)) best = i;
  });
  return best;
}

// ---------------------------------------------------------------- alert

function targetOf(alert: PriceAlert | null | undefined): number | null {
  const value = Number(alert?.threshold_value ?? 0);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Whether the trip is being checked: on, paused by the traveler, or over with its dates. */
export type Tracking = 'on' | 'paused' | 'over';

export function trackingOf(status: string): Tracking {
  if (status === 'paused') return 'paused';
  return status === 'expired' ? 'over' : 'on';
}

/** The heading over the tracked price. */
export const TRACKING_WORD: Record<Tracking, string> = { on: 'Tracked', paused: 'Paused', over: 'Ended' };

/** Why the next check won't come, or null when it will. */
export const TRACKING_STOPPED: Record<Tracking, string | null> = {
  on: null,
  paused: 'Tracking is paused. Resume it for a check every morning.',
  over: 'This trip’s dates have passed, so it isn’t checked any more.',
};

const WATCHED_SIDE = {
  trip_total: 'total',
  flight_total: 'flight',
  hotel_total: 'hotel',
} as const;

/** Which price the alert is held to. */
export function watchedSide(alert: PriceAlert | null | undefined): keyof AlertPrices {
  return alert ? WATCHED_SIDE[alert.threshold_type] : 'total';
}

/**
 * The prices to show to the cent: one less than a dollar from its alert, which whole dollars could
 * put on the wrong side of it. With one side left to track, its price is the total too.
 */
export function centsShown(
  alert: PriceAlert | null | undefined,
  prices: AlertPrices,
  tracking: Tracking,
  sides: { trackFlights: boolean; trackHotels: boolean },
): { total: boolean; flight: boolean; hotel: boolean } {
  const target = alert ? targetOf(alert) : null;
  const watched = watchedSide(alert);
  const price = prices[watched];
  const near = target !== null && tracking === 'on' && price !== null && Math.abs(price - target) < 1;
  const one = sides.trackFlights !== sides.trackHotels;
  return {
    total: near && (watched === 'total' || one),
    flight: near && (watched === 'flight' || (one && sides.trackFlights)),
    hotel: near && (watched === 'hotel' || (one && sides.trackHotels)),
  };
}

/** A tracked price: whole dollars, or to the cent beside an alert it nearly equals. */
export function quote(price: number | string | null, cents: boolean): string {
  return cents && price !== null ? formatMoney(price) : formatPrice(price);
}

/** How many type sizes wide a price is on the flaps, spaces included, so one with cents can be made to fit. */
export function flapEms(text: string): number {
  const marks = text.replace(/[^.,]/g, '').length;
  const digits = text.replace(/\D/g, '').length;
  return 0.6 + 0.94 * digits + 0.46 * marks;
}

/** The board's alert line. A trip that isn't checked comes first: nothing is being watched then. */
export function alertStatus(
  alert: PriceAlert | null | undefined,
  prices: AlertPrices,
  tracking: Tracking,
): string {
  if (!alert) return 'Set a price alert';
  if (tracking !== 'on') return tracking === 'paused' ? 'Alert paused' : 'Alert ended';
  const target = targetOf(alert);
  if (target === null) return 'Alert on any drop';
  const gap = alertGap(alert, prices);
  if (!gap) return 'Edit alert';
  const lead =
    alert.threshold_type === 'flight_total'
      ? 'Flights '
      : alert.threshold_type === 'hotel_total'
        ? 'Hotel '
        : '';
  const price = prices[watchedSide(alert)];
  const off = Math.abs((price ?? 0) - target);
  if (off < 1) return startUpper(`${lead}${price === target ? 'at' : `just ${gap.reached ? 'below' : 'above'} ${formatMoney(target)}`} target`);
  return `${lead}${formatPrice(off)} ${gap.reached ? 'below' : 'above'} ${formatMoney(target)} target`;
}

/** What stands in for a price there is none of. Only a tracked trip is waiting for its next check. */
export function noPriceNote(tracking: Tracking): string {
  if (tracking === 'on') return 'Waiting for a price';
  return tracking === 'paused' ? 'No price yet' : 'No price';
}

/** Under the tracked price in the breakdown: what the alert is doing with it. */
export function alertFollows(
  alert: PriceAlert | null | undefined,
  prices: AlertPrices,
  tracking: Tracking,
): string {
  if (!alert) return 'No alert is set.';
  if (tracking !== 'on') return tracking === 'paused' ? 'Your alert is paused.' : 'Your alert has ended.';
  const side = {
    trip_total: 'total',
    flight_total: 'flight',
    hotel_total: 'hotel',
  } as const;
  if (prices[side[alert.threshold_type]] === null)
    return 'Your alert is waiting for a complete price.';
  if (alert.threshold_type === 'flight_total')
    return "Your alert follows the flights' price.";
  if (alert.threshold_type === 'hotel_total')
    return "Your alert follows the hotel's price.";
  return 'Your alert follows this price.';
}

// ---------------------------------------------------------------- words

/** 'UA194' as people read it, 'UA 194'; a connection's flights joined by ' + '. */
export function flightName(label: string): string {
  return label
    .split(/\s*\+\s*/)
    .map((flight) =>
      flight.replace(/^([A-Z][A-Z0-9]|\d[A-Z])(\d{1,4})$/, '$1 $2'),
    )
    .join(' + ');
}

/** 'Sep 18–26, 2027', 'Sep 28 – Oct 4, 2027', or one day alone. */
export function dateSpan(from: string, to: string | null | undefined): string {
  const year = (day: string) => day.slice(0, 4);
  if (!to) return `${formatShortDate(from)}, ${year(from)}`;
  if (year(from) !== year(to))
    return `${formatShortDate(from)}, ${year(from)} – ${formatShortDate(to)}, ${year(to)}`;
  return `${daySpan(from, to)}, ${year(to)}`;
}

/** 'Sep 18–26', or 'Sep 28 – Oct 4'. */
export function daySpan(from: string, to: string): string {
  if (from.slice(0, 7) === to.slice(0, 7))
    return `${formatShortDate(from)}–${Number(to.slice(8, 10))}`;
  return `${formatShortDate(from)} – ${formatShortDate(to)}`;
}

/** 'Total for both travelers'. */
export function forTravelers(adults: number): string {
  if (adults === 1) return 'Total for 1 traveler';
  return adults === 2
    ? 'Total for both travelers'
    : `Total for all ${adults} travelers`;
}

export function stopsLine(
  option: Pick<LegOption, 'stops' | 'stop_airports'>,
): string {
  if (option.stops <= 0) return 'Nonstop';
  const where = (option.stop_airports ?? []).join(', ');
  return `${option.stops} ${option.stops === 1 ? 'stop' : 'stops'}${where ? ` in ${where}` : ''}`;
}

/** '+1 day', or null when it lands the day it left. */
export function landsLater(
  option: Pick<LegOption, 'departure_time' | 'arrival_time'>,
): string | null {
  const days = arrivalDays(option.departure_time, option.arrival_time);
  return days === null
    ? null
    : `${days} ${days === '+1' || days === '-1' ? 'day' : 'days'}`;
}

/** 'CDG → ORY' when a connection leaves from another airport than it landed at. */
export function airportChange(
  option: Pick<LegOption, 'segments'> | undefined,
): string | null {
  for (const step of itinerarySteps(option)) {
    if (step.kind === 'layover' && step.changeTo)
      return `${step.airport} → ${step.changeTo}`;
  }
  const segments = option?.segments ?? [];
  for (let i = 1; i < segments.length; i += 1) {
    const landed = segments[i - 1].arrival_airport;
    const leaves = segments[i].departure_airport;
    if (landed && leaves && landed !== leaves) return `${landed} → ${leaves}`;
  }
  return null;
}

// ---------------------------------------------------------------- itinerary

/** 'Round-trip flights', 'Flight', or 'Ticket 2 · 2 flights' when there are several. */
export function ticketTitle(
  ticket: TripTicketOut,
  index: number,
  count: number,
): string {
  const flights = (ticket.leg_ids ?? []).length;
  if (count > 1)
    return `Ticket ${index + 1} · ${flights > 1 ? `${flights} flights` : 'One way'}`;
  if (ticket.kind === 'round_trip') return 'Round-trip flights';
  return flights > 1 ? `${flights} flights, one ticket` : 'Flight';
}

export interface LegView {
  state: LegRowState;
  from: string;
  to: string;
  /** The flight the row shows. Null when it names one that isn't there, or none. */
  option: LegOption | null;
  times: { departs: string; arrives: string; later: string | null } | null;
  /** 'United UA 194 · Nonstop · 10h 55m'. */
  facts: string | null;
  /** In place of the flight: why there is none. */
  problem: string | null;
  /** In place of the flight, while its prices are on their way. */
  waiting: string | null;
  airportChange: string | null;
  /** Compare, or pick one because the saved flight is gone. Null while there is nothing to choose from. */
  action: string | null;
  actionCount: number | null;
  /** The ticket's seller, seats and the fare left out. */
  fare: string | null;
}

/** 'return' for the second flight of a round trip, 'departure' for its first, else 'flight'. */
function legRole(
  leg: TripLegDetail,
  ticket: TripTicketOut | undefined,
): string {
  if (ticket?.kind !== 'round_trip') return 'flight';
  return (ticket.leg_ids ?? [])[1] === leg.id ? 'return' : 'departure';
}

export function legView(
  leg: TripLegDetail,
  ticket: TripTicketOut | undefined,
  nameOf: (code: string) => string,
): LegView {
  const state = legRowState(leg, ticket, false);
  const options = leg.board?.options ?? [];
  const gone = state === 'pick_not_listed' || state === 'not_on_one_ticket';
  const waiting =
    state === 'stale_return'
      ? 'Checking other flights on this ticket…'
      : state === 'pending'
        ? 'Not priced yet'
        : state === 'pricing' && options.length === 0
          ? "Checking this flight's price…"
          : null;
  const option = gone || waiting || state === 'no_fare' ? null : (shownOption(leg) ?? null);
  const saved = flightName(leg.picked_label ?? leg.picked_key ?? '');
  let problem: string | null = null;
  if (state === 'pick_not_listed') problem = `${saved} unavailable`;
  else if (state === 'not_on_one_ticket')
    problem = `${saved} isn't sold on one ticket with your other flights`;
  else if (state === 'no_fare') problem = rowSummary(leg, state);
  else if (!option && !waiting)
    problem = saved ? `${saved} has no price today` : 'No price today';
  const airline = option ? carrierNames(optionCarriers(option), nameOf) : null;
  const segments = option?.segments ?? [];
  const canChoose = options.length > 0 && state !== 'stale_return';
  const choose = gone || !option;
  return {
    state,
    from: segments[0]?.departure_airport ?? leg.origin,
    to: segments.at(-1)?.arrival_airport ?? leg.destination,
    option,
    times:
      option?.departure_time && option.arrival_time
        ? {
            departs: formatFlightTime(option.departure_time),
            arrives: formatFlightTime(option.arrival_time),
            later: landsLater(option),
          }
        : null,
    facts: option
      ? [
          [airline, flightName(option.label)].filter(Boolean).join(' '),
          stopsLine(option),
          option.duration_minutes
            ? durationLabel(option.duration_minutes)
            : null,
          leg.picked_key ? null : 'Cheapest',
        ]
          .filter(Boolean)
          .join(' · ')
      : null,
    problem,
    waiting,
    airportChange: airportChange(option ?? undefined),
    action: canChoose
      ? choose
        ? `Choose ${legRole(leg, ticket)}`
        : 'Compare'
      : null,
    actionCount: canChoose && !choose ? options.length : null,
    fare: fareText(ticket, formatPrice),
  };
}

/** '★ 4.7 · Altstadt', with the hotel's stars when nobody has scored it. */
export function hotelFacts(
  hotel: Pick<HotelOffer, 'rating' | 'review_rating' | 'address'>,
): string {
  const score =
    hotel.review_rating != null
      ? `★ ${hotel.review_rating.toFixed(1)}`
      : hotel.rating
        ? `${hotel.rating}-star hotel`
        : null;
  return [score, hotel.address].filter(Boolean).join(' · ');
}

export function breakfastLine(hotel: Pick<HotelOffer, 'breakfast'>): string {
  if (hotel.breakfast === 'included') return 'Breakfast included';
  return hotel.breakfast === 'extra'
    ? 'Breakfast costs extra'
    : 'Breakfast not listed';
}

/** The price lists name no cancellation terms; the sellers do, in the Book step. */
export const CANCELLATION_UNKNOWN =
  "Cancellation terms aren't in the price list. Each seller's show when you book.";

// ---------------------------------------------------------------- comparing

export type FlightSort = 'price' | 'departure' | 'duration';
export type HotelSort = 'price' | 'rating';

/** What narrows a comparison list. Kept on the page only: never saved, never tracked. */
export interface Narrowing {
  query: string;
  chips: readonly string[];
}

export const NO_NARROWING: Narrowing = { query: '', chips: [] };

export function isNarrowed({ query, chips }: Narrowing): boolean {
  return query.trim() !== '' || chips.length > 0;
}

export function toggleChip(chips: readonly string[], chip: string): string[] {
  return chips.includes(chip)
    ? chips.filter((other) => other !== chip)
    : [...chips, chip];
}

export const NONSTOP = 'nonstop';
const AIRLINE = 'airline:';
/** More would push the list off a phone's screen. */
const MAX_AIRLINE_CHIPS = 3;

export interface ChipChoice {
  id: string;
  label: string;
}

/** Nonstop, then the airlines with the most flights. Only what would leave something out. */
export function flightChips(
  options: readonly LegOption[],
  nameOf: (code: string) => string,
): ChipChoice[] {
  const nonstop = options.filter((option) => option.stops === 0).length;
  const counts = new Map<string, number>();
  for (const option of options) {
    const name = carrierNames(optionCarriers(option), nameOf);
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const airlines =
    counts.size > 1
      ? [...counts].sort((a, b) => b[1] - a[1]).slice(0, MAX_AIRLINE_CHIPS)
      : [];
  return [
    ...(nonstop > 0 && nonstop < options.length
      ? [{ id: NONSTOP, label: 'Nonstop only' }]
      : []),
    ...airlines.map(([name]) => ({ id: `${AIRLINE}${name}`, label: name })),
  ];
}

/** Sorts a flight of unknown length after the rest. */
const LAST = 1_000_000;
/** The same for one of unknown departure: '~' comes after every digit. */
const leaves = (option: LegOption) => option.departure_time ?? '~';

export function narrowFlights(
  options: readonly LegOption[],
  { query, chips }: Narrowing,
  sort: FlightSort,
  priceOf: (option: LegOption) => number,
  nameOf: (code: string) => string,
): LegOption[] {
  const words = query.trim().toLowerCase();
  const airlines = chips
    .filter((chip) => chip.startsWith(AIRLINE))
    .map((chip) => chip.slice(AIRLINE.length));
  const kept = options.filter((option) => {
    if (chips.includes(NONSTOP) && option.stops !== 0) return false;
    const name = carrierNames(optionCarriers(option), nameOf) ?? '';
    if (airlines.length > 0 && !airlines.includes(name)) return false;
    const text = [
      name,
      option.label,
      flightName(option.label),
      ...(option.stop_airports ?? []),
    ]
      .join(' ')
      .toLowerCase();
    return text.includes(words);
  });
  const by: Record<FlightSort, (a: LegOption, b: LegOption) => number> = {
    price: (a, b) => priceOf(a) - priceOf(b),
    departure: (a, b) =>
      leaves(a) === leaves(b) ? 0 : leaves(a) < leaves(b) ? -1 : 1,
    duration: (a, b) =>
      (a.duration_minutes ?? LAST) - (b.duration_minutes ?? LAST),
  };
  return kept.sort(by[sort]);
}

const HOTEL_CHIPS: (ChipChoice & { fits: (hotel: HotelOffer) => boolean })[] = [
  {
    id: 'breakfast',
    label: 'Breakfast included',
    fits: (hotel) => hotel.breakfast === 'included',
  },
  {
    id: 'rated',
    label: '4.5+ rating',
    fits: (hotel) => (hotel.review_rating ?? 0) >= 4.5,
  },
  {
    id: 'stars',
    label: '4 stars or more',
    fits: (hotel) => (hotel.rating ?? 0) >= 4,
  },
];

/** The filters this list can answer: one that nothing fits, or everything does, isn't shown. */
export function hotelChips(hotels: readonly HotelOffer[]): ChipChoice[] {
  return HOTEL_CHIPS.filter(({ fits }) => {
    const count = hotels.filter(fits).length;
    return count > 0 && count < hotels.length;
  }).map(({ id, label }) => ({ id, label }));
}

export function narrowHotels(
  hotels: readonly HotelOffer[],
  { query, chips }: Narrowing,
  sort: HotelSort,
): HotelOffer[] {
  const words = query.trim().toLowerCase();
  const wanted = HOTEL_CHIPS.filter(({ id }) => chips.includes(id));
  const kept = hotels.filter(
    (hotel) =>
      wanted.every(({ fits }) => fits(hotel)) &&
      `${hotel.name} ${hotel.address ?? ''}`.toLowerCase().includes(words),
  );
  const score = (hotel: HotelOffer) => hotel.review_rating ?? -1;
  return kept.sort((a, b) =>
    sort === 'rating' ? score(b) - score(a) : Number(a.price) - Number(b.price),
  );
}

/** Why 'Track cheapest' waits while a list is narrowed: it would pick from flights that aren't on screen. */
export function cheapestWaits(
  total: number,
  kind: 'flights' | 'hotels',
): string {
  return `Clear filters to track the cheapest of all ${total} ${kind}. Or select one below.`;
}

/** What a listed price is for: the round trip, the ticket, or this flight alone. */
export function columnLabel(leg: TripLegDetail, ticket: TripTicketOut): string {
  if (ticket.kind === 'one_way') return 'One way';
  if (ticket.kind !== 'round_trip') return 'Shared ticket';
  if ((ticket.leg_ids ?? [])[0] === leg.id) return 'Round trip';
  return leg.board?.assumes_label ? `With ${flightName(leg.board.assumes_label)}` : 'Round trip';
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Sat Sep 18". */
export function legDay(day: string): string {
  return `${WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]} ${formatShortDate(day)}`;
}

const CABINS: Record<string, string> = {
  economy: 'Economy',
  premium_economy: 'Premium economy',
  business: 'Business',
  first: 'First class',
};

export function cabinName(code: string | null | undefined): string {
  return CABINS[code ?? 'economy'] ?? '';
}
