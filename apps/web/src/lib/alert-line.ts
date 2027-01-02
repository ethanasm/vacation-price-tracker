/**
 * The price alert as the trip page and the trips list show it, and the prefs
 * an edit saves. Mirrored by apps/mobile/lib/alert-line.ts; keep them in step.
 */
import { formatPrice } from "./format";
import { formatMoney, readPrice } from "./typed-price";

export type AlertType = "trip_total" | "flight_total" | "hotel_total";

/** The alert in force (the API's `alert`): a null price is an alert on any drop. */
export interface PriceAlert {
  threshold_type: AlertType;
  threshold_value?: string | number | null;
}

/** The newest prices; null when a side has none. */
export interface AlertPrices {
  total: number | null;
  flight: number | null;
  hotel: number | null;
}

/** The saved alert fields, as the trip's `notification_prefs`. */
export interface AlertPrefs {
  threshold_type: AlertType;
  threshold_value: number;
  notify_without_threshold: boolean;
  email_enabled: boolean;
}

/** The highest price the database column holds, rounded down. */
const MAX_ALERT_PRICE = 99_999_999;
const TOO_HIGH = "Enter a price up to $99,999,999";

const WATCHED = {
  trip_total: { price: "total", below: "Alert me below", anyDrop: "Alert me on any drop", lead: "", label: "Alert me when the total is below" },
  flight_total: {
    price: "flight",
    below: "Alert me when flights are below",
    anyDrop: "Alert me when flights drop",
    lead: "Flights ",
    label: "Alert me when flights are below",
  },
  hotel_total: {
    price: "hotel",
    below: "Alert me when the hotel is below",
    anyDrop: "Alert me when the hotel drops",
    lead: "Hotel ",
    label: "Alert me when the hotel is below",
  },
} as const;

function alertValue(alert: PriceAlert | null | undefined): number | null {
  const value = Number(alert?.threshold_value ?? 0);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** "Alert me below $15,000", or that there is no alert. */
export function alertSummary(alert: PriceAlert | null | undefined): string {
  if (!alert) return "No price alert";
  const value = alertValue(alert);
  const words = WATCHED[alert.threshold_type];
  return value === null ? words.anyDrop : `${words.below} ${formatMoney(value)}`;
}

/** The label of the price field in the editor. */
export function alertFieldLabel(type: AlertType): string {
  return WATCHED[type].label;
}

/** The prices an alert is held to: no total when one of two tracked sides has no price. */
export function alertPrices(prices: AlertPrices, sides: { trackFlights: boolean; trackHotels: boolean }): AlertPrices {
  const partial = sides.trackFlights && sides.trackHotels && (prices.flight === null) !== (prices.hotel === null);
  return partial ? { ...prices, total: null } : prices;
}

export function startUpper(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * How far the price is from the alert: "$242 below your alert". `named` adds
 * the alert price, for places that don't show it already. Null for an alert on
 * any drop, or when the watched side has no price.
 */
export function alertGap(
  alert: PriceAlert | null | undefined,
  prices: AlertPrices,
  { named = false }: { named?: boolean } = {},
): { text: string; reached: boolean } | null {
  const value = alertValue(alert);
  if (!alert || value === null) return null;
  const words = WATCHED[alert.threshold_type];
  const price = prices[words.price];
  if (price === null) return null;
  const target = named ? `your ${formatMoney(value)} alert` : "your alert";
  const gap = Math.round(Math.abs(price - value));
  const reached = price <= value;
  if (gap === 0) {
    // Within half a dollar. The price shows whole dollars, so say which side it is on.
    const near = price === value ? "at" : reached ? "just below" : "just above";
    return { text: startUpper(`${words.lead}${near} ${target}`), reached };
  }
  return { text: `${words.lead}${formatPrice(gap)} ${reached ? "below" : "above"} ${target}`, reached };
}

/** The trips list's line: the gap, or the alert price while there is no price. Null for an alert on any drop. */
export function alertListLine(
  alert: PriceAlert | null | undefined,
  prices: AlertPrices,
): { text: string; reached: boolean } | null {
  const value = alertValue(alert);
  if (value === null) return null;
  return alertGap(alert, prices, { named: true }) ?? { text: `Alert below ${formatMoney(value)}`, reached: false };
}

/** A typed alert price ("15,000", "$15000", "185,25"), or null when it isn't one. */
export function parseAlertPrice(text: string): number | null {
  const value = readPrice(text);
  return value !== null && value > 0 && value <= MAX_ALERT_PRICE ? value : null;
}

/** What is wrong with the price typed in an alert editor, where a price is needed, or null. */
export function alertEditProblem(text: string): string | null {
  if (parseAlertPrice(text) !== null) return null;
  const value = text.trim() ? readPrice(text) : 0;
  if (value === null) return "Enter a price like 185.25 or 185,25";
  return value > MAX_ALERT_PRICE ? TOO_HIGH : "Enter a price above $0";
}

/**
 * What is wrong with the alert price typed on a trip form, or undefined. Blank and 0 are fine:
 * the alert is then on any drop.
 */
export function alertPriceProblem(text: string): string | undefined {
  if (!text.trim() || readPrice(text) === 0 || parseAlertPrice(text) !== null) return undefined;
  return (readPrice(text) ?? 0) > MAX_ALERT_PRICE ? TOO_HIGH : "Enter a price above $0, or leave it blank";
}

/**
 * The alert price a trip form saves, 0 for any drop. What can't be used is only let through
 * while the alert is off, and then the saved price stays.
 */
export function alertPriceToSave(text: string, saved = ""): number {
  return parseAlertPrice(alertPriceProblem(text) ? saved : text) ?? 0;
}

/** What an alert editor holds: the watched side, the price in its field, and how a change is saved. */
export interface AlertDraft {
  /** The side the field is about. */
  type: AlertType;
  price: string;
  /** The rule a change is saved as: the trip's budget stays one after a purchase. */
  savedType: AlertType;
  /** Already paid, added back to the price when the rule is the trip's budget. */
  paid: number;
  /** The stored rule, kept as it is when the alert is turned off. */
  rule: AlertType;
  stored: number;
}

/**
 * What the editor starts from. With one side bought, the price is for the side
 * still open; a trip budget is still saved as one, so undoing the purchase
 * brings it back.
 */
export function alertDraft(trip: {
  alert?: PriceAlert | null;
  notification_prefs?: { threshold_type?: AlertType; threshold_value?: string | number } | null;
  purchases?: readonly { kind: string; price?: string | number }[];
}): AlertDraft {
  const asText = (value: number | null) => (value === null ? "" : String(value));
  const stored = Number(trip.notification_prefs?.threshold_value ?? 0);
  const rule = trip.notification_prefs?.threshold_type ?? "trip_total";
  const [bought] = trip.purchases ?? [];
  if (!bought) {
    const value = trip.alert ? alertValue(trip.alert) : stored > 0 ? stored : null;
    return { type: trip.alert?.threshold_type ?? rule, price: asText(value), savedType: rule, paid: 0, rule, stored };
  }
  const open: AlertType = bought.kind === "flight" ? "hotel_total" : "flight_total";
  const budget = rule === "trip_total";
  return {
    type: open,
    price: asText(alertValue(trip.alert)),
    savedType: budget ? rule : open,
    paid: budget ? Number(bought.price ?? 0) : 0,
    rule,
    stored,
  };
}

export type AlertChange = { kind: "below"; price: number } | { kind: "any" } | { kind: "off" };

/** The `notification_prefs` that save a change. Turning it off keeps its price for next time. */
export function alertPrefs(draft: AlertDraft, change: AlertChange): AlertPrefs {
  let value = 0;
  if (change.kind === "below") value = Math.round((change.price + draft.paid) * 100) / 100;
  if (change.kind === "off") value = draft.stored;
  return {
    threshold_type: change.kind === "off" ? draft.rule : draft.savedType,
    threshold_value: value,
    notify_without_threshold: change.kind === "any",
    email_enabled: change.kind !== "off",
  };
}
