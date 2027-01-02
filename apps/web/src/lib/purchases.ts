/**
 * Marking a trip's flights or hotel as bought: the shared copy, the lines the
 * trip page, the trip list and the edit page show, the mark form's draft, and
 * keeping the edit form's tracking switches in step with mark and undo.
 *
 * A bought side is absent server-side (no prices, no offers, its tracking flag
 * off), so these helpers only deal with the purchase record itself.
 */
import type { CancellationUpdate, Purchase, PurchaseCreate, PurchaseKind } from "@/lib/api";
import { dayNumber } from "@/lib/chart-scale";
import { formatDayLabel } from "@/lib/price-history";
import type { Tracking } from "@/lib/trip-board";

/** Copy shared with mobile; keep identical. */
export const PURCHASE_COPY = {
  flight: {
    button: "I bought these flights",
    title: "Mark flights as bought",
    field: "Flights",
    submit: "Mark bought",
    record: "Flights bought",
    chip: "Flights bought",
    marked: "Flights marked as bought. They're no longer tracked.",
    undone: "Flights are tracked again.",
  },
  hotel: {
    button: "I booked this hotel",
    title: "Mark hotel as booked",
    field: "Hotel",
    submit: "Mark booked",
    record: "Hotel booked",
    chip: "Hotel booked",
    marked: "Hotel marked as booked. Hotels are no longer tracked.",
    undone: "Hotels are tracked again.",
  },
} as const satisfies Record<PurchaseKind, Record<string, string>>;

export const MARK_FAILED = "Failed to mark as bought";
export const UNDO_FAILED = "Failed to undo";

export const PURCHASE_KINDS: readonly PurchaseKind[] = ["flight", "hotel"];

const MAX_PRICE = 100_000;
const MAX_LABEL = 200;
const EARLIEST_DAY = "2020-01-01";

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

/** `$1,488` when whole, `$1,488.50` otherwise. */
export function formatMoney(value: number | string): string {
  const n = toNumber(value);
  if (n === null) return "—";
  const cents = Math.round(n * 100);
  const digits = cents % 100 === 0 ? 0 : 2;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(cents / 100);
}

/** `Flights bought Dec 10 · $512 · UA1809 / UA1810` */
export function purchaseRecordLine(purchase: Purchase): string {
  const copy = PURCHASE_COPY[purchase.kind];
  return `${copy.record} ${formatDayLabel(purchase.purchased_on)} · ${formatMoney(purchase.price)} · ${purchase.label}`;
}

/** `Flights bought · $512`, the chart marker's label. */
export function purchaseMarkerLabel(purchase: Purchase): string {
  return `${PURCHASE_COPY[purchase.kind].record} · ${formatMoney(purchase.price)}`;
}

/** The redesigned trip page's words for buying a side. Shared with mobile; keep identical. */
export const BOUGHT_COPY = {
  flight: {
    tab: "Flights",
    open: "Mark flights as bought",
    marked: "Flights marked as bought",
    undoes: "This removes the flights receipt.",
  },
  hotel: {
    tab: "Hotel",
    open: "Mark hotel as bought",
    marked: "Hotel marked as bought",
    undoes: "This removes the hotel receipt and any cancellation reminders.",
  },
} as const satisfies Record<PurchaseKind, Record<string, string>>;

const CHECKS_AFTER_UNDO: Record<Tracking, string> = {
  on: "Price checks resume.",
  paused: "This trip stays paused.",
  over: "The trip's dates have passed, so price checks stay off.",
};

/** What undoing a purchase does, asked before it. */
export function undoLine(kind: PurchaseKind, tracking: Tracking): string {
  return `${BOUGHT_COPY[kind].undoes} ${CHECKS_AFTER_UNDO[tracking]} Your booking stays with the seller.`;
}

/** `Bought Mar 1 · $1,850`, a bought side's chip. */
export function boughtChip(purchase: Purchase): string {
  return `Bought ${formatDayLabel(purchase.purchased_on)} · ${formatMoney(purchase.price)}`;
}

/** What marking `kind` changes, said before it is saved. `others` are the sides still tracked after it. */
export function marksLine(others: readonly PurchaseKind[]): string {
  const [left] = others;
  if (!left) return "No booking is made. Price checks stop for this trip.";
  return `No booking is made. ${left === "flight" ? "Flights stay tracked." : "The hotel stays tracked."}`;
}

/** What was paid across every purchase. */
export function paidTotal(purchases: readonly Purchase[]): number {
  return paidInCents(purchases) / 100;
}

function paidInCents(purchases: readonly Purchase[]): number {
  return purchases.reduce((sum, p) => sum + Math.round((toNumber(p.price) ?? 0) * 100), 0);
}

/** `Everything's booked · $2,000.50 paid`, the trip page once nothing is left to track. */
export function everythingBookedLine(purchases: readonly Purchase[]): string {
  return `Everything's booked · ${formatMoney(paidInCents(purchases) / 100)} paid`;
}

/** `Booked · $2,000.50`, the trip list's total once nothing is left to track. */
export function bookedLine(purchases: readonly Purchase[]): string {
  return `Booked · ${formatMoney(paidInCents(purchases) / 100)}`;
}

export function purchaseOf(
  purchases: readonly Purchase[] | null | undefined,
  kind: PurchaseKind,
): Purchase | null {
  return purchases?.find((p) => p.kind === kind) ?? null;
}

export function boughtSides(
  purchases: readonly Purchase[] | null | undefined,
): Record<PurchaseKind, boolean> {
  return {
    flight: purchaseOf(purchases, "flight") !== null,
    hotel: purchaseOf(purchases, "hotel") !== null,
  };
}

/**
 * Every side is bought or was never tracked: the trip is no longer checked,
 * and its page shows only the records. The API's rule (`has_side_to_track`):
 * a side is left to track when its flag is on and it isn't bought. Reads the
 * raw flags, not hotel preferences, so the list, the detail page and mobile
 * agree. A trip that never tracked anything (impossible through the API) is
 * not "booked".
 */
export function nothingLeftToTrack(
  trip:
    | {
        track_flights?: boolean | null;
        track_hotels?: boolean | null;
        purchases?: readonly Purchase[] | null;
      }
    | null
    | undefined,
): boolean {
  if (!trip || (trip.purchases?.length ?? 0) === 0) return false;
  // A bought side is untracked even if its stored flag is stale.
  const bought = boughtSides(trip.purchases);
  return (trip.track_flights === false || bought.flight) && (trip.track_hotels === false || bought.hotel);
}

/**
 * A mark refused because the trip changed elsewhere (409 already bought or
 * any other conflict, 422 the side isn't tracked): retrying can't succeed, so
 * the form closes and the trip refetches. A refused input (422
 * validation-error) or anything else keeps the form open with what was typed.
 */
export function closesMarkForm(error: { status: number; type?: string }): boolean {
  return error.status === 409 || (error.type?.endsWith("/side-not-tracked") ?? false);
}

/** The local calendar day as `YYYY-MM-DD`. */
export function localIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** What the mark form edits. */
export interface PurchaseDraft {
  label: string;
  price: string;
  /** `YYYY-MM-DD` */
  purchasedOn: string;
}

/** A price as the form shows it: no cents when whole. */
function draftPrice(value: number | string | null | undefined): string {
  const n = toNumber(value);
  if (n === null || n <= 0) return "";
  const cents = Math.round(n * 100);
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

/** The mark form starts from the current pick, dated today. */
export function purchaseDraft(
  pick: { label?: string | null; price?: number | string | null },
  today: Date,
): PurchaseDraft {
  return {
    label: (pick.label ?? "").slice(0, MAX_LABEL),
    price: draftPrice(pick.price),
    purchasedOn: localIsoDate(today),
  };
}

/**
 * The typed price without a dollar sign, separators or spaces. "185,25" means 185.25:
 * some number pads only have a comma.
 */
function plainPrice(price: string): string {
  const typed = price.replace(/[$\s]/g, "");
  return /^\d+,\d{1,2}$/.test(typed) ? typed.replace(",", ".") : typed.replace(/,/g, "");
}

function isRealDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return (
    date.getFullYear() === y &&
    date.getMonth() === m - 1 &&
    date.getDate() === d
  );
}

/** A message per field that is wrong; empty when the draft can be sent. */
export type DraftErrors = Partial<Record<keyof PurchaseDraft, string>>;

/**
 * What's wrong with a draft, by field. Mirrors the API's limits: price above
 * 0 and at most $100,000 with up to 2 decimals, a 1–200 character label, and
 * a date from 2020-01-01 to tomorrow (timezone slack).
 */
export function draftErrors(draft: PurchaseDraft, today: Date): DraftErrors {
  const errors: DraftErrors = {};
  const price = plainPrice(draft.price);
  const amount = Number.parseFloat(price);
  if (!/^\d+(\.\d{1,2})?$/.test(price) || amount <= 0 || amount > MAX_PRICE) {
    errors.price = "Enter what you paid, up to $100,000";
  }
  const label = draft.label.trim();
  if (label.length === 0 || label.length > MAX_LABEL) {
    errors.label = "Name what you bought (up to 200 characters)";
  }
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const day = draft.purchasedOn;
  if (!isRealDay(day) || day < EARLIEST_DAY || day > localIsoDate(tomorrow)) {
    errors.purchasedOn = "Pick a date from 2020 to today";
  }
  return errors;
}

/** The POST body for a valid draft. */
export function purchaseBody(
  kind: PurchaseKind,
  draft: PurchaseDraft,
  offerKey: string | null | undefined,
  cancellation?: CancellationUpdate | null,
): PurchaseCreate {
  const body: PurchaseCreate = {
    kind,
    price: plainPrice(draft.price),
    purchased_on: draft.purchasedOn,
    label: draft.label.trim(),
  };
  if (offerKey) body.offer_key = offerKey;
  if (cancellation) body.cancellation = cancellation;
  return body;
}

/**
 * Where a marker's label sits: at the foot of the plot, reading rightward from
 * the line or leftward. Never the top: the chart's "Now" badge holds the
 * top-right corner, where a purchase made today lands.
 */
export type MarkerPosition = "insideBottomLeft" | "insideBottomRight";

/** Vertical step between stacked marker labels, in px (their fontSize is 11). */
export const MARKER_LINE_HEIGHT = 14;

/**
 * A purchase marker: its day, label, which way the label reads, its line
 * (0 = bottom) and that line's vertical offset in px (negative = up).
 */
export interface PurchaseMarker {
  day: string;
  label: string;
  position: MarkerPosition;
  tier: number;
  dy: number;
}

/** A chart row: a day on the x-axis and its label. */
interface DayRow {
  day: string;
  label: string;
}

/**
 * Give each purchase a row on the chart at its own date, and a marker there.
 *
 * A purchase day with no check gets an empty row (a day and a label, no
 * prices), inserted in date order; no line has a price there. A purchase
 * before the chart's first day is clamped to that day rather than stretching
 * the chart back. One after the last check
 * (the usual case: bought today, last checked yesterday) extends the chart to
 * its day. Labels sit at the foot of the plot, clear of the "Now" badge in
 * the top-right corner (as on mobile). The label reads rightward in the left
 * half of the plot and leftward in the right half, so it stays inside the
 * plot. Each later marker's label climbs a line (`tier`, `dy`), as on mobile,
 * so two purchases on the same or nearby days don't print over each other.
 */
export function withPurchaseDays<T extends DayRow>(
  rows: readonly T[],
  purchases: readonly Purchase[] | null | undefined,
): { rows: (T | DayRow)[]; markers: PurchaseMarker[] } {
  if (!purchases?.length || rows.length === 0) return { rows: [...rows], markers: [] };
  // ISO days sort by date as strings.
  const firstDay = rows.map((row) => row.day).sort((a, b) => a.localeCompare(b))[0];
  const placed = purchases.map((p) => ({
    day: p.purchased_on.localeCompare(firstDay) < 0 ? firstDay : p.purchased_on,
    label: purchaseMarkerLabel(p),
  }));

  const merged: (T | DayRow)[] = [...rows];
  for (const { day } of placed) {
    if (!merged.some((row) => row.day === day)) {
      merged.push({ day, label: formatDayLabel(day) });
    }
  }
  merged.sort((a, b) => a.day.localeCompare(b.day));

  // Days sit at their true distance, so the halves are halves of the dates.
  const middle = (dayNumber(merged[0].day) + dayNumber(merged[merged.length - 1].day)) / 2;
  const markers = placed.map(({ day, label }, tier) => {
    const position: MarkerPosition = dayNumber(day) >= middle ? "insideBottomRight" : "insideBottomLeft";
    // 0 rather than -0 for the first line.
    const dy = tier === 0 ? 0 : -tier * MARKER_LINE_HEIGHT;
    return { day, label, position, tier, dy };
  });
  return { rows: merged, markers };
}

/** The edit form's tracking state for the two sides. */
export interface FormPurchaseState {
  trackFlights: boolean;
  trackHotels: boolean;
  boughtFlights?: boolean;
  boughtHotels?: boolean;
}

/**
 * Bring the edit form in step with the trip's purchases: a bought side's
 * switch is off; a side that was bought and no longer is (undone) is on again,
 * as the server tracks it again. A side that was never bought keeps whatever
 * the user set.
 */
export function syncFormPurchases(
  form: FormPurchaseState,
  bought: Record<PurchaseKind, boolean>,
): Required<FormPurchaseState> {
  const side = (
    track: boolean,
    wasBought: boolean | undefined,
    isBought: boolean,
  ) => {
    if (isBought) return { track: false, bought: true };
    if (wasBought) return { track: true, bought: false };
    return { track, bought: false };
  };
  const flight = side(form.trackFlights, form.boughtFlights, bought.flight);
  const hotel = side(form.trackHotels, form.boughtHotels, bought.hotel);
  return {
    trackFlights: flight.track,
    trackHotels: hotel.track,
    boughtFlights: flight.bought,
    boughtHotels: hotel.bought,
  };
}
