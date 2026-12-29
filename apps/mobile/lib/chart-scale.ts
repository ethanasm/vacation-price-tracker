/**
 * Where things sit on the price chart: days at their true distance, the
 * lowest price and the alert price. Mirrors
 * apps/web/src/lib/chart-scale.ts.
 */

const DAY_MS = 86_400_000;

/** A YYYY-MM-DD day as a day count, so a week apart is drawn seven days apart. */
export const dayNumber = (day: string): number => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

/**
 * Each point's place along the x-axis, 0 to 1, at its day's true distance.
 * A point with no day counts as the day after the one ahead of it. One day
 * alone sits at the end, under the Now badge.
 */
export function dayPositions(days: readonly (string | undefined)[]): number[] {
  const at: number[] = [];
  for (const day of days) {
    const previous = at[at.length - 1] ?? 0;
    at.push(day === undefined ? previous + 1 : at.length > 0 ? Math.max(previous, dayNumber(day)) : dayNumber(day));
  }
  const span = at[at.length - 1] - at[0];
  return at.map((d) => (span > 0 ? (d - at[0]) / span : 1));
}

/**
 * The lowest price of a line, on the first day it was seen (a pick a check did not list
 * carries its last price on, so a later day may not have seen it). Null for a flat or
 * one-point line.
 */
export function lowestPoint<T>(
  points: readonly T[],
  priceOf: (point: T) => number | undefined
): { point: T; value: number } | null {
  let lowest: { point: T; value: number } | null = null;
  let highest = 0;
  for (const point of points) {
    const value = priceOf(point);
    if (value === undefined || value <= 0) continue;
    highest = Math.max(highest, value);
    if (lowest === null || value < lowest.value) lowest = { point, value };
  }
  return lowest !== null && lowest.value < highest ? lowest : null;
}

interface AlertFields {
  threshold_type?: string | null;
  threshold_value?: string | number | null;
  notify_without_threshold?: boolean;
  email_enabled?: boolean;
}

/**
 * The price an alert waits for, when it is about the side the chart shows.
 * Null when alerts are off, tell of any drop, or watch another side.
 * `adjustment` replaces the stored alert once a side is bought.
 */
export function alertPrice(
  trip: { notification_prefs?: AlertFields | null; alert_adjustment?: AlertFields | null },
  view: 'total' | 'flight' | 'hotel',
  sides: { trackFlights: boolean; trackHotels: boolean }
): number | null {
  const prefs = trip.notification_prefs;
  if (!prefs || prefs.email_enabled === false) return null;
  const alert = trip.alert_adjustment ?? prefs;
  if (alert.notify_without_threshold) return null;
  const oneSide = sides.trackFlights !== sides.trackHotels;
  const watched = { trip_total: 'total', flight_total: 'flight', hotel_total: 'hotel' }[alert.threshold_type ?? ''];
  // With one side tracked, that side's price is the trip total.
  if (watched !== view && !(oneSide && watched === 'total')) return null;
  const value = Number(alert.threshold_value);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Whether the alert price is close enough to the prices to draw. A far one
 * would squash the line flat, so the legend names it instead.
 */
export function alertPriceFits(target: number, [lo, hi]: [number, number]): boolean {
  const room = Math.max((hi - lo) * 1.5, hi * 0.1);
  return target >= lo - room && target <= hi + room;
}

/** A fitted range stretched to hold the alert price, with a little air around it. */
export function withAlertPrice([lo, hi]: [number, number], target: number | null): [number, number] {
  if (target === null || !alertPriceFits(target, [lo, hi])) return [lo, hi];
  const air = Math.max(Math.round((hi - lo) * 0.1), 1);
  return [Math.max(0, Math.min(lo, Math.floor(target) - air)), Math.max(hi, Math.ceil(target) + air)];
}
