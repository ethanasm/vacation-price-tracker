import type { ApiFlightOffer, ApiHotelOffer, PriceSnapshot, RouteInsights } from "@/lib/api";
import { localDayKey } from "@/lib/local-day";

/**
 * Build a stable flight key from carrier, flight number, route, and date.
 * Format: "UA-100|SFO-LAX|2024-03-15" for each segment, joined by "+".
 * This key remains stable across API responses for the "same" flight.
 */
export const flightStableKey = (flight: ApiFlightOffer): string => {
  const segments = (flight.itineraries ?? []).flatMap((it) => it.segments ?? []);
  if (segments.length === 0) {
    // Fallback for flat structure - use airline code, flight number, and departure date
    const code = flight.airline_code ?? "";
    const num = flight.flight_number ?? "";
    const date = flight.departure_time?.slice(0, 10) ?? "";
    if (code && num && date) {
      return `${code}-${num}|${date}`;
    }
    // Last resort: use ID (not stable across API calls, but better than nothing)
    return flight.id;
  }
  return segments
    .map((s) => {
      const code = s.carrier_code ?? "";
      const num = s.flight_number ?? "";
      const dep = s.departure_airport ?? "";
      const arr = s.arrival_airport ?? "";
      const date = s.departure_time?.slice(0, 10) ?? "";
      return `${code}-${num}|${dep}-${arr}|${date}`;
    })
    .join("+");
};

/**
 * Build a stable hotel key from the hotel name (normalized).
 * This key remains stable across API responses for the "same" hotel.
 */
export const hotelStableKey = (hotel: ApiHotelOffer): string => {
  // Normalize: lowercase, trim, remove extra whitespace
  return (hotel.name ?? "").toLowerCase().trim().replace(/\s+/g, " ");
};

export const parsePrice = (value: string | null | undefined): number | null => {
  if (value === null || value === undefined) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** Format an ISO "YYYY-MM-DD" day key into a short label like "Jul 15". */
export const formatDayLabel = (day: string): string => {
  const [, month, dom] = day.split("-");
  const monthIdx = Number.parseInt(month, 10) - 1;
  const name = MONTHS[monthIdx];
  if (!name || !dom) return day;
  return `${name} ${Number.parseInt(dom, 10)}`;
};

export interface DailyPricePoint {
  /** The viewer's calendar day (YYYY-MM-DD) of the checks, used for chronological ordering. */
  day: string;
  /** Short, human-readable axis label, e.g. "Jul 15". */
  label: string;
  /** Unset when the day's checks missed a tracked side: one side alone is not the trip's total. */
  total?: number;
  /** Unset when the day's checks have no price for that side. */
  minFlight?: number;
  minHotel?: number;
  selectedFlight?: number;
  selectedHotel?: number;
  /**
   * Flight provider the day's plotted snapshot was taken from
   * ("skiplagged" / "kiwi" / "fast_flights" / "searchapi"; null on rows predating the marker).
   */
  provider: string | null;
}

/**
 * Display names for the known flight providers, keyed by the provider marker
 * stored on each snapshot. The chart tooltip names the day's provider ("via
 * SearchApi"). Earlier sources stay listed for the snapshots they left.
 */
export const PROVIDER_META: Record<string, { label: string }> = {
  skiplagged: { label: "Skiplagged" },
  kiwi: { label: "Kiwi" },
  fast_flights: { label: "Fast Flights" },
  searchapi: { label: "SearchApi" },
};

interface AggregateOptions {
  selectedFlightKey?: string | null;
  selectedHotelKey?: string | null;
  /** The trip tracks flights and a hotel, so a check with one of them is not a total. */
  bothSides?: boolean;
}

/** Whether a check priced both the flights and the hotel. */
const isComplete = (snapshot: PriceSnapshot): boolean =>
  parsePrice(snapshot.flight_price) !== null && parsePrice(snapshot.hotel_price) !== null;

const snapshotTotal = (snapshot: PriceSnapshot): number | null => {
  const minFlight = parsePrice(snapshot.flight_price);
  const minHotel = parsePrice(snapshot.hotel_price);
  // No priced component at all (e.g. a degraded provider response with only
  // unpriced/$0 offers) is not a real $0 total — signal "nothing to plot".
  if (minFlight === null && minHotel === null) return null;
  return (minFlight ?? 0) + (minHotel ?? 0);
};

/**
 * Cheapest price for the selected offer across ALL of a day's snapshots.
 *
 * A day can hold several snapshots (daily cron + manual refreshes), and the
 * selected offer's best quote may live in a snapshot other than the day's
 * cheapest-total one — matching only there would show a stale carried-forward
 * value even though the offer WAS quoted that day.
 */
export function selectedOfferDailyMin<T>(
  snapshots: PriceSnapshot[],
  offersOf: (snapshot: PriceSnapshot) => T[],
  keyOf: (offer: T) => string,
  selectedKey: string
): number | null {
  let min: number | null = null;
  for (const snapshot of snapshots) {
    for (const offer of offersOf(snapshot)) {
      if (keyOf(offer) !== selectedKey) continue;
      const price = parsePrice((offer as { price?: string | null }).price);
      if (price != null && (min === null || price < min)) {
        min = price;
      }
    }
  }
  return min;
}

/**
 * Collapse a list of price snapshots into one point per calendar day so the
 * price-history chart stays readable over long tracking windows.
 *
 * For each of the viewer's days the total/min lines come from the snapshot with the
 * cheapest total (flight + hotel) — the best price seen that day. The optional
 * selected-flight and selected-hotel lines are matched across ALL of the day's
 * snapshots (cheapest match wins) and carry their last known price forward
 * across days where the selected offer wasn't returned at all.
 *
 * On a trip that tracks both sides, a check that missed one never stands for the
 * day when another has both, and alone it gives that day no total. (When no check
 * ever had both, the side there is stands as the total, as in the hero.)
 *
 * Input may be in any order (the API returns newest-first); output is always
 * sorted oldest -> newest.
 */
export function aggregateDailyPriceHistory(
  priceHistory: PriceSnapshot[],
  options: AggregateOptions = {}
): DailyPricePoint[] {
  const { selectedFlightKey, selectedHotelKey } = options;
  const needBoth = Boolean(options.bothSides) && priceHistory.some(isComplete);
  const isPartial = (snapshot: PriceSnapshot) => needBoth && !isComplete(snapshot);

  // Group snapshots by the viewer's calendar day, tracking the cheapest-total snapshot.
  const cheapestByDay = new Map<string, PriceSnapshot>();
  const snapshotsByDay = new Map<string, PriceSnapshot[]>();
  for (const snapshot of priceHistory) {
    const day = localDayKey(snapshot.created_at);
    if (!day) continue;
    const total = snapshotTotal(snapshot);
    // Skip degraded snapshots (no priced offers) so they neither plot a fake $0
    // point nor displace a genuinely-priced snapshot as the day's cheapest.
    if (total === null) continue;
    snapshotsByDay.set(day, [...(snapshotsByDay.get(day) ?? []), snapshot]);
    const existing = cheapestByDay.get(day);
    const existingTotal = existing ? snapshotTotal(existing) : null;
    const existingPartial = existing !== undefined && isPartial(existing);
    const better = existingPartial === isPartial(snapshot) ? total < (existingTotal ?? Infinity) : existingPartial;
    if (existingTotal === null || better) {
      cheapestByDay.set(day, snapshot);
    }
  }

  // ISO YYYY-MM-DD keys sort chronologically; use localeCompare for a stable,
  // explicit string comparison.
  const days = [...cheapestByDay.keys()].sort((a, b) => a.localeCompare(b));

  let lastKnownSelectedFlight: number | null = null;
  let lastKnownSelectedHotel: number | null = null;

  return days.map((day) => {
    const snapshot = cheapestByDay.get(day) as PriceSnapshot;
    const daySnapshots = snapshotsByDay.get(day) ?? [];
    const partial = isPartial(snapshot);
    const minFlight = parsePrice(snapshot.flight_price) ?? (partial ? undefined : 0);
    const minHotel = parsePrice(snapshot.hotel_price) ?? (partial ? undefined : 0);

    let selectedHotel: number | undefined;
    if (selectedHotelKey) {
      const price = selectedOfferDailyMin(
        daySnapshots,
        (s) => (s.hotel_offers ?? []) as ApiHotelOffer[],
        hotelStableKey,
        selectedHotelKey
      );
      if (price != null) {
        selectedHotel = price;
        lastKnownSelectedHotel = price;
      } else if (lastKnownSelectedHotel != null) {
        selectedHotel = lastKnownSelectedHotel;
      }
    }

    let selectedFlight: number | undefined;
    if (selectedFlightKey) {
      const price = selectedOfferDailyMin(
        daySnapshots,
        (s) => (s.flight_offers ?? []) as ApiFlightOffer[],
        flightStableKey,
        selectedFlightKey
      );
      if (price != null) {
        selectedFlight = price;
        lastKnownSelectedFlight = price;
      } else if (lastKnownSelectedFlight != null) {
        selectedFlight = lastKnownSelectedFlight;
      }
    }

    return {
      day,
      label: formatDayLabel(day),
      total: partial ? undefined : (minFlight ?? 0) + (minHotel ?? 0),
      minFlight,
      selectedFlight,
      minHotel,
      selectedHotel,
      provider: snapshot.provider ?? null,
    };
  });
}

export type ChartView = "total" | "flight" | "hotel";

/** A chart row: a tracked day, or a Google route-history day before tracking began. */
export interface ChartRow extends Partial<Omit<DailyPricePoint, "day" | "label">> {
  day: string;
  label: string;
  routeHistory?: number;
}

/**
 * Google's route history, cut to the days strictly before the chart's own
 * tracked data starts so the two series never overlap.
 */
export function routeHistoryPoints(
  insights: RouteInsights | null,
  firstTrackedDay: string | null
): { day: string; routeHistory: number }[] {
  if (!insights) return [];
  return (insights.history ?? [])
    .filter(([day]) => firstTrackedDay === null || day < firstTrackedDay)
    .map(([day, price]) => ({ day, routeHistory: price }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

/** Google's typical price range; null unless both ends are present. */
export function routeBand(
  insights: RouteInsights | null
): { low: number; high: number } | null {
  const low = insights?.typical_low;
  const high = insights?.typical_high;
  return low != null && high != null ? { low, high } : null;
}

/**
 * Merge Google history points into the tracked rows on one ordered x-axis,
 * labelling them with the same format as tracked days.
 */
export function mergeRouteHistory(
  rows: DailyPricePoint[],
  points: { day: string; routeHistory: number }[]
): ChartRow[] {
  const merged: ChartRow[] = [
    ...points.map((p) => ({ ...p, label: formatDayLabel(p.day) })),
    ...rows,
  ];
  return merged.sort((a, b) => a.day.localeCompare(b.day));
}

/** Views that make sense for a trip; a single entry means hide the switch. */
export function availableChartViews(opts: {
  trackFlights: boolean;
  trackHotels: boolean;
}): ChartView[] {
  if (opts.trackFlights && opts.trackHotels) return ["total", "flight", "hotel"];
  return opts.trackHotels && !opts.trackFlights ? ["hotel"] : ["flight"];
}

/**
 * Y-axis domain fitted to the given series (plus an optional band), padded so
 * lines do not touch the edges. Recharts' default starts at $0, which squashes
 * a single leg's movement.
 */
export function fittedDomain(
  rows: ChartRow[],
  keys: (keyof ChartRow)[],
  band?: { low: number; high: number } | null
): [number, number] | undefined {
  const values: number[] = [];
  for (const row of rows) {
    for (const key of keys) {
      const v = row[key];
      if (typeof v === "number" && v > 0) values.push(v);
    }
  }
  if (band) values.push(band.low, band.high);
  if (values.length === 0) return undefined;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = Math.max((max - min) * 0.1, max * 0.01, 1);
  return [Math.max(0, Math.floor(min - pad)), Math.ceil(max + pad)];
}

/** Round axis numbers (steps of 1, 2, 2.5 or 5 times a power of ten) inside a fitted range. */
export function fittedTicks([lo, hi]: [number, number]): number[] {
  const span = hi - lo;
  if (!Number.isFinite(span) || span <= 0) return [lo];
  const rawStep = span / 4;
  const pow = 10 ** Math.floor(Math.log10(rawStep));
  const step = Math.max(1, [1, 2, 2.5, 5].map((m) => m * pow).find((s) => s >= rawStep) ?? 10 * pow);
  const ticks: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
  return ticks;
}
