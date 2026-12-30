/**
 * Where things sit on the price chart: days at their true distance, the
 * lowest price and the alert price. Mirrored by
 * apps/mobile/lib/chart-scale.ts.
 */

const DAY_MS = 86_400_000;

/** A YYYY-MM-DD day as a day count, so a week apart is drawn seven days apart. */
export const dayNumber = (day: string): number => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);

/**
 * The rows with an empty one in each stretch of days that had no check, so the
 * line breaks there instead of reading as prices nobody saw.
 */
export function withGaps<T extends { day: string }>(rows: readonly T[]): (T | { day: string; label: string })[] {
  return rows.flatMap((row, i) => {
    const next = rows[i + 1];
    if (!next || dayNumber(next.day) - dayNumber(row.day) <= 1) return [row];
    const gapDay = new Date((dayNumber(row.day) + 1) * DAY_MS).toISOString().slice(0, 10);
    return [row, { day: gapDay, label: "" }];
  });
}

/** The rows with an empty one for `day`, when no row has it and it is the newest. Unchanged for null. */
export function withCheckingDay<T extends { day: string }>(
  rows: readonly T[],
  day: string | null,
  label: string,
): (T | { day: string; label: string })[] {
  const last = rows[rows.length - 1];
  if (!day || !last || last.day >= day) return [...rows];
  return [...rows, { day, label }];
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
  view: "total" | "flight" | "hotel",
  sides: { trackFlights: boolean; trackHotels: boolean }
): number | null {
  const prefs = trip.notification_prefs;
  if (!prefs || prefs.email_enabled === false) return null;
  const alert = trip.alert_adjustment ?? prefs;
  if (alert.notify_without_threshold) return null;
  const oneSide = sides.trackFlights !== sides.trackHotels;
  const watched = { trip_total: "total", flight_total: "flight", hotel_total: "hotel" }[alert.threshold_type ?? ""];
  // With one side tracked, that side's price is the trip total.
  if (watched !== view && !(oneSide && watched === "total")) return null;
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
