/**
 * Pair verdict: is the picked flight + hotel pair at, near, or above its
 * lowest tracked price? Pure and React-free. Port of
 * apps/web/src/lib/pair-verdict.ts, with identical semantics and constants.
 */
import type { components } from './api/types';
import {
  flightStableKey,
  parsePrice,
  selectedOfferDailyMin,
  type FlightOffer,
  type PriceSnapshot,
} from './aurora';
import { localDayKey } from './local-day';

type RouteInsights = components['schemas']['RouteInsights'];

export type VerdictState = 'learning' | 'lowest' | 'near_low' | 'above';

export interface PairVerdict {
  state: VerdictState;
  /** Days where every tracked side was found. */
  countedDays: number;
  /** Pair price in the newest check that priced the pair (where trip detail reads its offers); falls back to the latest counted day's minimum. */
  current: number | null;
  low: number | null;
  high: number | null;
  /** YYYY-MM-DD: the viewer's day of the first counted check (localDayKey(created_at)). */
  firstDay: string | null;
  /** Inclusive days from firstDay to the latest counted day: the N in "Lowest in N days". */
  daysTracked: number;
  /** current - low */
  aboveLow: number | null;
  /** Newest snapshot created_at. */
  lastCheckedAt: string | null;
  /** now - lastCheckedAt > STALE_MS */
  stale: boolean;
}

export interface VerdictInput {
  selectedFlightKey: string | null;
  trackFlights: boolean;
  trackHotels: boolean;
  now: Date;
  /**
   * The trip's flight basis key (per-ticket pricing). When set, the flight side
   * is each check's flight_price for these flights and selectedFlightKey is ignored.
   */
  flightBasisKey?: string | null;
}

/** The flight side of a day's (or one check's) snapshots, or null when none priced it. */
function flightSide(snapshots: PriceSnapshot[], input: Omit<VerdictInput, 'now'>): number | null {
  const { selectedFlightKey, flightBasisKey } = input;
  if (flightBasisKey) {
    const prices = snapshots
      .filter((s) => s.flight_basis_key === flightBasisKey)
      .map((s) => (s.flight_price == null ? Number.NaN : Number(s.flight_price)))
      .filter((n) => Number.isFinite(n));
    return prices.length > 0 ? Math.min(...prices) : null;
  }
  return selectedFlightKey
    ? selectedOfferDailyMin(
        snapshots,
        (s) => (s.flight_offers ?? []) as FlightOffer[],
        flightStableKey,
        selectedFlightKey,
      )
    : null;
}

/**
 * The hotel side of a day's (or one check's) snapshots. The server prices each
 * check by the trip's hotel: the saved pick, or the cheapest that day. A check
 * with no hotels listed priced another stay, so it never counts.
 */
function hotelSide(snapshots: PriceSnapshot[]): number | null {
  const prices = snapshots
    .filter((s) => (s.hotel_offers ?? []).length > 0)
    .flatMap((s) => parsePrice(s.hotel_price) ?? []);
  return prices.length > 0 ? Math.min(...prices) : null;
}

export const VERDICT_MIN_DAYS = 5;
export const NEAR_LOW_PCT = 0.03;
export const NEAR_LOW_FLOOR = 25;
export const STALE_MS = 36 * 3600_000;
/** Insights older than this (relative to the newest snapshot) are not shown. */
const INSIGHTS_MAX_AGE_MS = 48 * 3600_000;
const DAY_MS = 86_400_000;

/** The selected pair's price in one snapshot, or null if a tracked side is absent. */
function newestPairPrice(
  snapshot: PriceSnapshot | null,
  input: Omit<VerdictInput, 'now'>,
): number | null {
  if (!snapshot) return null;
  const { trackFlights, trackHotels } = input;
  if (!trackFlights && !trackHotels) return null;
  let total = 0;
  if (trackFlights) {
    const flight = flightSide([snapshot], input);
    if (flight === null) return null;
    total += flight;
  }
  if (trackHotels) {
    const hotel = hotelSide([snapshot]);
    if (hotel === null) return null;
    total += hotel;
  }
  return total;
}

/**
 * The selected pair's price in the newest check that priced it (every tracked
 * side of the pick present). That is the check trip detail reads its offers
 * from (`offerSnapshot` in lib/offer-snapshot.ts), so the verdict's "today"
 * matches the hero's total. Null when no check priced the pair.
 */
function latestPairPrice(history: PriceSnapshot[], input: Omit<VerdictInput, 'now'>): number | null {
  const newestFirst = [...history].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const snapshot of newestFirst) {
    const price = newestPairPrice(snapshot, input);
    if (price !== null) return price;
  }
  return null;
}

/** Smallest |change| the trend chip shows; anything less would read "0.0%". */
const TREND_MIN_PCT = 0.05;

/**
 * The change chip beside the pair total: the picked pair's price in the newest
 * check against its price in the check before, both priced the way the verdict
 * prices a day (the selected offers, every tracked side present). Null when
 * either check lacks a tracked side of the pick, there is only one check, or
 * the change rounds to 0.0%.
 */
export function pairTrend(
  history: PriceSnapshot[],
  input: Omit<VerdictInput, 'now'>,
): { percent: string; down: boolean } | null {
  const [newest, previous] = [...history].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const current = newestPairPrice(newest ?? null, input);
  const before = newestPairPrice(previous ?? null, input);
  if (current === null || before === null || before <= 0) return null;
  const pct = ((current - before) / before) * 100;
  if (Math.abs(pct) < TREND_MIN_PCT) return null;
  return { percent: `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`, down: pct < 0 };
}

export function computePairVerdict(history: PriceSnapshot[], input: VerdictInput): PairVerdict {
  const { trackFlights, trackHotels, now } = input;

  const byDay = new Map<string, PriceSnapshot[]>();
  let lastCheckedAt: string | null = null;
  for (const snapshot of history) {
    const day = localDayKey(snapshot.created_at);
    if (!day) continue;
    byDay.set(day, [...(byDay.get(day) ?? []), snapshot]);
    if (lastCheckedAt === null || Date.parse(snapshot.created_at) > Date.parse(lastCheckedAt)) {
      lastCheckedAt = snapshot.created_at;
    }
  }

  const prices: { day: string; price: number }[] = [];
  for (const day of [...byDay.keys()].sort((a, b) => a.localeCompare(b))) {
    const snapshots = byDay.get(day) ?? [];
    let total = 0;
    let counted = trackFlights || trackHotels;
    if (trackFlights) {
      const flight = flightSide(snapshots, input);
      if (flight === null) counted = false;
      else total += flight;
    }
    if (trackHotels) {
      const hotel = hotelSide(snapshots);
      if (hotel === null) counted = false;
      else total += hotel;
    }
    if (counted) prices.push({ day, price: total });
  }

  const stale = lastCheckedAt !== null && now.getTime() - Date.parse(lastCheckedAt) > STALE_MS;

  if (prices.length === 0) {
    return {
      state: 'learning',
      countedDays: 0,
      current: null,
      low: null,
      high: null,
      firstDay: null,
      daysTracked: 0,
      aboveLow: null,
      lastCheckedAt,
      stale,
    };
  }

  const all = prices.map((p) => p.price);
  const low = Math.min(...all);
  const high = Math.max(...all);
  const latest = prices[prices.length - 1];
  const firstDay = prices[0].day;
  const daysTracked = Math.round((Date.parse(latest.day) - Date.parse(firstDay)) / DAY_MS) + 1;
  // "Today" is the latest check that priced the pair, so a cheaper
  // earlier-today quote still counts toward `low` but not `current`. A newer
  // check that missed a tracked side is skipped rather than falling back to
  // the day's per-side minimums, which can mix prices from two checks.
  const current = latestPairPrice(history, input) ?? latest.price;
  const aboveLow = current - low;

  let state: VerdictState;
  if (prices.length < VERDICT_MIN_DAYS) state = 'learning';
  else if (current <= low) state = 'lowest';
  else if (aboveLow <= Math.max(low * NEAR_LOW_PCT, NEAR_LOW_FLOOR)) state = 'near_low';
  else state = 'above';

  return {
    state,
    countedDays: prices.length,
    current,
    low,
    high,
    firstDay,
    daysTracked,
    aboveLow,
    lastCheckedAt,
    stale,
  };
}

/**
 * Route insights from the newest snapshot that has them, unless that snapshot
 * is more than 48h older than the newest snapshot overall. Null when flights
 * aren't tracked.
 */
export function latestRouteInsights(
  history: PriceSnapshot[],
  { trackFlights }: { trackFlights: boolean },
): RouteInsights | null {
  // Google's flight-route band says nothing once flights aren't tracked
  // (bought, or never tracked).
  if (!trackFlights || history.length === 0) return null;
  const sorted = [...history].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const withInsights = sorted.find((s) => s.route_insights != null);
  if (!withInsights?.route_insights) return null;
  const age = Date.parse(sorted[0].created_at) - Date.parse(withInsights.created_at);
  return age > INSIGHTS_MAX_AGE_MS ? null : withInsights.route_insights;
}

/**
 * Pick names for the strip: a null label means that side is not tracked and is
 * not shown. Tracked-but-unselected sides fall back to "Your flight"/"Your hotel".
 */
export function pairLabels(input: {
  trackFlights: boolean;
  trackHotels: boolean;
  flightLabel?: string | null;
  hotelLabel?: string | null;
}): { flightLabel: string | null; hotelLabel: string | null } {
  return {
    flightLabel: input.trackFlights ? (input.flightLabel ?? 'Your flight') : null,
    hotelLabel: input.trackHotels ? (input.hotelLabel ?? 'Your hotel') : null,
  };
}

/** The verdict's wording for the sides still tracked. */
export interface VerdictCopy {
  waiting: string;
  tracking: (days: number) => string;
  goodTime: string;
  /** Footnote naming where the low/high range comes from. */
  range: string;
  /** Accessible name of the verdict card. */
  label: string;
}

/**
 * The verdict names what is still being tracked: "this pair" for flights +
 * hotel, otherwise the one side left ("this hotel", "these flights"), so a
 * trip whose flights are bought doesn't talk about a pair it no longer has.
 */
export function verdictCopy({
  trackFlights,
  trackHotels,
}: {
  trackFlights: boolean;
  trackHotels: boolean;
}): VerdictCopy {
  const oneSide = trackFlights !== trackHotels;
  const subject = !oneSide ? 'this pair' : trackFlights ? 'these flights' : 'this hotel';
  const kind = !oneSide ? 'Pair' : trackFlights ? 'Flight' : 'Hotel';
  return {
    waiting: `Waiting for the first full check of ${subject}.`,
    tracking: (days) => `Tracking ${subject} for ${days} ${days === 1 ? 'day' : 'days'}.`,
    goodTime: `A good time to book ${subject}.`,
    range: `${kind} range from your tracking`,
    label: `${kind} price verdict`,
  };
}

/**
 * The route-level word to show. The API normalizes Google's level codes into
 * `price_level`; read that, never the raw code (Google uses several codes for
 * one level). Only the words the card has copy for are returned.
 */
export function routeLevelWord(insights: RouteInsights): 'low' | 'typical' | null {
  if (insights.price_level === 'low') return 'low';
  if (insights.price_level === 'typical') return 'typical';
  return null;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "Jan 15" from YYYY-MM-DD or an ISO timestamp; "—" when unparseable. Mirrors web formatShortDate.
 * A timestamp gives its own date part (the UTC day for the API's moments); show when
 * something happened with `formatLocalShortDate` instead.
 */
export function formatShortDate(dateString: string): string {
  const [year, month, day] = dateString.split('T')[0].split('-').map(Number);
  if (!year || !month || !day || month > 12) return '—';
  if (day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return '—';
  return `${SHORT_MONTHS[month - 1]} ${day}`;
}

/**
 * A moment (an ISO timestamp, e.g. when a price was checked) as "Dec 13" in the
 * viewer's own day; "—" when unparseable. Mirrors web formatLocalShortDate. Use
 * `formatShortDate` for plain dates such as travel dates, which must not shift.
 */
export function formatLocalShortDate(iso: string | null | undefined, timeZone?: string): string {
  const day = localDayKey(iso, timeZone);
  return day ? formatShortDate(day) : '—';
}
