/**
 * The picked pair's change since the last check, its names and Google's route
 * range. The verdict itself is worded by the API (`trip.verdict`). Pure and
 * React-free. Port of apps/web/src/lib/pair-verdict.ts.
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

interface PairInput {
  selectedFlightKey: string | null;
  trackFlights: boolean;
  trackHotels: boolean;
  /**
   * The trip's flight basis key (per-ticket pricing). When set, the flight side
   * is each check's flight_price for these flights and selectedFlightKey is ignored.
   */
  flightBasisKey?: string | null;
}

/** The flight side of a day's (or one check's) snapshots, or null when none priced it. */
function flightSide(snapshots: PriceSnapshot[], input: PairInput): number | null {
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

/** Insights older than this (relative to the newest snapshot) are not shown. */
const INSIGHTS_MAX_AGE_MS = 48 * 3600_000;
/** The selected pair's price in one snapshot, or null if a tracked side is absent. */
function newestPairPrice(
  snapshot: PriceSnapshot | null,
  input: PairInput,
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
  input: PairInput,
): { percent: string; down: boolean } | null {
  const [newest, previous] = [...history].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const current = newestPairPrice(newest ?? null, input);
  const before = newestPairPrice(previous ?? null, input);
  if (current === null || before === null || before <= 0) return null;
  const pct = ((current - before) / before) * 100;
  if (Math.abs(pct) < TREND_MIN_PCT) return null;
  return { percent: `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`, down: pct < 0 };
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
