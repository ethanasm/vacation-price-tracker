/**
 * What the redesigned trip page says once a side is bought: what was bought, what is
 * left of the budget, and what the alert watches now. Pure. The website keeps a
 * copy (apps/web/src/lib/bought.ts); keep the two in step.
 */
import type { PriceAlert } from './alert-line';
import type { PurchaseKind, TripDetail } from './api/client';
import { formatShortDate } from './pair-verdict';
import { formatMoney, paidTotal } from './purchases';
import { daySpan, type Tracking } from './trip-board';

const CABINS: Record<string, string> = {
  premium_economy: 'Premium economy',
  business: 'Business',
  first: 'First class',
};

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** 'Sep 18–26 · 2 adults · Business', or 'Sep 19–26 · 7 nights · 1 room'. */
export function sideFacts(
  trip: Pick<
    TripDetail,
    'depart_date' | 'return_date' | 'adults' | 'flight_prefs' | 'hotel_prefs'
  >,
  kind: PurchaseKind,
): string {
  const prefs = trip.hotel_prefs;
  const from = (kind === 'hotel' && prefs?.check_in) || trip.depart_date;
  const to =
    kind === 'hotel' && prefs?.check_in ? prefs.check_out : trip.return_date;
  const span = to ? daySpan(from, to) : formatShortDate(from);
  if (kind === 'flight')
    return [
      span,
      count(trip.adults ?? 1, 'adult'),
      CABINS[trip.flight_prefs?.cabin ?? ''] ?? 'Economy',
    ].join(' · ');
  const nights = to
    ? Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)
    : 0;
  return [
    span,
    nights > 0 && count(nights, 'night'),
    count(prefs?.rooms ?? 1, 'room'),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** A purchase's or a pick's name as people read it: 'United UA 194 + UA 195'. A hotel's stays as it is. */
export function soldName(kind: PurchaseKind, name: string): string {
  if (kind === 'hotel') return name;
  return name.replace(/\b([A-Z][A-Z0-9]|\d[A-Z])(\d{1,4})\b/g, '$1 $2');
}

export interface BudgetLine {
  label: string;
  amount: string;
}

type AlertTrip = Pick<TripDetail, 'purchases' | 'notification_prefs'>;

/** The trip's budget: its alert price, when that is for the whole trip and something already counts toward it. */
function budgetOf({ purchases, notification_prefs }: AlertTrip): number | null {
  if (!purchases?.length || notification_prefs?.threshold_type !== 'trip_total')
    return null;
  if (
    notification_prefs.notify_without_threshold ||
    notification_prefs.email_enabled === false
  )
    return null;
  const budget = Number(notification_prefs.threshold_value);
  return budget > 0 ? budget : null;
}

/** 'Already paid' and 'Trip budget', under the tracked price. Empty before a purchase. */
export function budgetLines(trip: AlertTrip): BudgetLine[] {
  const purchases = trip.purchases ?? [];
  if (purchases.length === 0) return [];
  const budget = budgetOf(trip);
  return [
    { label: 'Already paid', amount: formatMoney(paidTotal(purchases)) },
    ...(budget === null
      ? []
      : [{ label: 'Trip budget', amount: formatMoney(budget) }]),
  ];
}

export const EXTRAS_NOTE = 'Costs you added don’t change the tracked price or your alert.';

/**
 * Under the tracked price: what is paid, what the traveler added, and what it all comes to.
 * Empty for a trip with neither. With everything bought, the board's own price is what was paid.
 */
export function costLines(
  trip: AlertTrip & Pick<TripDetail, 'receipt'>,
  { complete, allBought }: { /** Every side left to buy has its price. */ complete: boolean; allBought: boolean },
): BudgetLine[] {
  const extras = trip.receipt?.extra_costs ?? [];
  const paid = allBought ? [] : budgetLines(trip);
  const estimate = trip.receipt?.estimated_total;
  return [
    ...paid,
    ...extras.map(({ label, amount }) => ({ label, amount: formatMoney(Number(amount)) })),
    ...(estimate != null && complete && (extras.length > 0 || paid.length > 0)
      ? [{ label: 'Estimated total', amount: formatMoney(Number(estimate)) }]
      : []),
  ];
}

/** The board's alert line once one side is bought: 'Flights under $1,750'. Null before, when the board words it. */
export function remainingAlert(
  trip: AlertTrip & { alert?: PriceAlert | null },
  tracking: Tracking,
): string | null {
  const purchases = trip.purchases ?? [];
  if (purchases.length === 0) return null;
  if (tracking !== 'on') return tracking === 'paused' ? 'Price checks paused' : 'Price checks ended';
  const { alert } = trip;
  if (!alert) {
    const budget = budgetOf(trip);
    return budget !== null && paidTotal(purchases) >= budget
      ? 'Alerts off · Budget used up'
      : null;
  }
  const price = Number(alert.threshold_value ?? 0);
  if (!(price > 0)) return 'Watching for price drops';
  const side =
    alert.threshold_type === 'flight_total'
      ? 'Flights'
      : alert.threshold_type === 'hotel_total'
        ? 'Hotel'
        : 'Trip';
  return `${side} under ${formatMoney(price)}`;
}

/** Under the breakdown's paid lines: what paying changed. */
export function paymentsNote(trip: AlertTrip, allBought: boolean): string {
  if (allBought) return 'Everything is bought, so price checks have stopped.';
  const budget = budgetOf(trip);
  return [
    budget !== null &&
      `Payments count toward your ${formatMoney(budget)} budget.`,
    'Only unbought items get price checks.',
  ]
    .filter(Boolean)
    .join(' ');
}
