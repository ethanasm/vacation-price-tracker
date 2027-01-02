/**
 * Marking a trip's flights or hotel as bought: the copy, lines and form logic
 * behind trip detail, the edit screen, the trip card and the chart marker.
 * The copy is shared word for word with web (apps/web/src/lib/purchases.ts).
 *
 * A bought side is absent server-side (no prices, no offers, `track_<kind>`
 * false), so the screens only add the record, the mark/undo actions and the
 * nothing-left-to-track state.
 */
import type { CancellationUpdate, Purchase, PurchaseCreate, PurchaseKind } from './api/client';
import { ApiError, isProblem } from './api/errors';
import type { Tracking } from './trip-board';
import { addDaysIso, parseIsoDate } from './trip-form';
import type { TrackedSides } from './offer-snapshot';
import type { ChartPoint } from './aurora';

export const MARK_COPY: Record<PurchaseKind, { button: string; title: string; field: string; submit: string }> = {
  flight: {
    button: 'I bought these flights',
    title: 'Mark flights as bought',
    field: 'Flights',
    submit: 'Mark bought',
  },
  hotel: {
    button: 'I booked this hotel',
    title: 'Mark hotel as booked',
    field: 'Hotel',
    submit: 'Mark booked',
  },
};

/** Confirmation after a mark. */
export const MARKED_MESSAGE: Record<PurchaseKind, string> = {
  flight: "Flights marked as bought. They're no longer tracked.",
  hotel: 'Hotel marked as booked. Hotels are no longer tracked.',
};

/** Confirmation after an undo. */
export const UNDONE_MESSAGE: Record<PurchaseKind, string> = {
  flight: 'Flights are tracked again.',
  hotel: 'Hotels are tracked again.',
};

export const MARK_FAILED_TITLE = 'Failed to mark as bought';
export const UNDO_FAILED_TITLE = 'Failed to undo';

/** Earliest purchase date the API accepts. */
export const PURCHASE_MIN_DATE = '2020-01-01';
const MAX_PRICE = 100000;
const MAX_LABEL = 200;

const SIDE_DONE: Record<PurchaseKind, string> = { flight: 'Flights bought', hotel: 'Hotel booked' };

/** Trip-card chip for a bought side. */
export function purchaseChipLabel(kind: PurchaseKind): string {
  return SIDE_DONE[kind];
}

/** Whole cents of a price, or 0 when it is not a number. */
function toCents(value: string | number): number {
  const n = typeof value === 'number' ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/** `$1,488` when whole, `$1,488.50` otherwise. */
export function formatMoney(value: string | number): string {
  const cents = toCents(value);
  const dollars = Math.floor(cents / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const rest = cents % 100;
  return rest === 0 ? `$${dollars}` : `$${dollars}.${String(rest).padStart(2, '0')}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `Dec 9` from `YYYY-MM-DD`. */
export function purchaseDayLabel(iso: string): string {
  const [, mo, dom] = iso.split('-');
  const month = MONTHS[Number.parseInt(mo, 10) - 1];
  return month && dom ? `${month} ${Number.parseInt(dom, 10)}` : iso;
}

/** `Flights bought Dec 9 · $512 · UA670 / UA702`. */
export function purchaseRecordLine(p: Purchase): string {
  return `${SIDE_DONE[p.kind]} ${purchaseDayLabel(p.purchased_on)} · ${formatMoney(p.price)} · ${p.label}`;
}

/** Chart marker label: `Flights bought · $512`. */
export function purchaseMarkerLabel(p: Purchase): string {
  return `${SIDE_DONE[p.kind]} · ${formatMoney(p.price)}`;
}

/** The redesigned trip page's words for buying a side. Shared with web; keep identical. */
export const BOUGHT_COPY = {
  flight: {
    tab: 'Flights',
    open: 'Mark flights as bought',
    marked: 'Flights marked as bought',
    undoes: 'This removes the flights receipt.',
  },
  hotel: {
    tab: 'Hotel',
    open: 'Mark hotel as bought',
    marked: 'Hotel marked as bought',
    undoes: 'This removes the hotel receipt and any cancellation reminders.',
  },
} as const satisfies Record<PurchaseKind, Record<string, string>>;

const CHECKS_AFTER_UNDO: Record<Tracking, string> = {
  on: 'Price checks resume.',
  paused: 'This trip stays paused.',
  over: "The trip's dates have passed, so price checks stay off.",
};

/** What undoing a purchase does, asked before it. */
export function undoLine(kind: PurchaseKind, tracking: Tracking): string {
  return `${BOUGHT_COPY[kind].undoes} ${CHECKS_AFTER_UNDO[tracking]} Your booking stays with the seller.`;
}

/** `Bought Mar 1 · $1,850`, a bought side's chip. */
export function boughtChip(p: Purchase): string {
  return `Bought ${purchaseDayLabel(p.purchased_on)} · ${formatMoney(p.price)}`;
}

/** What marking a side changes, said before it is saved. `others` are the sides still tracked after it. */
export function marksLine(others: readonly PurchaseKind[]): string {
  const [left] = others;
  if (!left) return 'No booking is made. Price checks stop for this trip.';
  return `No booking is made. ${left === 'flight' ? 'Flights stay tracked.' : 'The hotel stays tracked.'}`;
}

/** What was paid across every purchase, summed in cents. */
export function paidTotal(purchases: readonly Purchase[]): number {
  return purchases.reduce((sum, p) => sum + toCents(p.price), 0) / 100;
}

/** Trip detail's line once nothing is left to track. */
export function everythingBookedLine(purchases: readonly Purchase[]): string {
  return `Everything's booked · ${formatMoney(paidTotal(purchases))} paid`;
}

/** Trip card's total once nothing is left to track. */
export function bookedCardTotal(purchases: readonly Purchase[]): string {
  return `Booked · ${formatMoney(paidTotal(purchases))}`;
}

const KIND_ORDER: Record<PurchaseKind, number> = { flight: 0, hotel: 1 };

/** Purchases in display order, flights before the hotel (as on web). */
export function orderedPurchases(purchases: readonly Purchase[] | null | undefined): Purchase[] {
  return [...(purchases ?? [])].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

export function purchaseFor(purchases: readonly Purchase[] | null | undefined, kind: PurchaseKind): Purchase | null {
  return (purchases ?? []).find((p) => p.kind === kind) ?? null;
}

export interface BoughtSides {
  flight: boolean;
  hotel: boolean;
}

export function boughtSides(purchases: readonly Purchase[] | null | undefined): BoughtSides {
  return { flight: purchaseFor(purchases, 'flight') !== null, hotel: purchaseFor(purchases, 'hotel') !== null };
}

/**
 * Every side is either bought or never tracked: the trip is no longer checked,
 * and its page shows only the records. Reads the raw tracking flags (not
 * hotel_prefs), so it works on a list summary as well as the detail.
 */
export function nothingLeftToTrack(
  trip: { track_flights?: boolean | null; track_hotels?: boolean | null; purchases?: Purchase[] | null } | null | undefined,
): boolean {
  if (!trip || (trip.purchases ?? []).length === 0) return false;
  // A bought side is untracked even if its stored flag is stale (see trackedSides).
  const bought = boughtSides(trip.purchases);
  return (trip.track_flights === false || bought.flight) && (trip.track_hotels === false || bought.hotel);
}

/** Sides the trip page offers to mark: tracked, with no purchase yet. */
export function markableSides(tracked: TrackedSides, purchases: readonly Purchase[] | null | undefined): PurchaseKind[] {
  const bought = boughtSides(purchases);
  const sides: PurchaseKind[] = [];
  if (tracked.trackFlights && !bought.flight) sides.push('flight');
  if (tracked.trackHotels && !bought.hotel) sides.push('hotel');
  return sides;
}

export interface PurchaseForm {
  label: string;
  price: string;
  /** YYYY-MM-DD */
  date: string;
}

export type PurchaseFormErrors = Partial<Record<keyof PurchaseForm, string>>;

/** A price as the user would type it: `512`, `976.50`; '' when unknown or $0 (no pick). */
export function priceInput(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const n = typeof value === 'number' ? value : Number.parseFloat(value);
  if (!Number.isFinite(n)) return '';
  const cents = Math.round(n * 100);
  if (cents <= 0) return '';
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

/**
 * The form starts from the current pick: its label, its price (the hero's
 * figure when there is no pick; $0 leaves it blank), and today.
 */
export function markPrefill(
  label: string | null | undefined,
  price: string | number | null | undefined,
  today: string,
): PurchaseForm {
  return { label: (label ?? '').slice(0, MAX_LABEL), price: priceInput(price), date: today };
}

// Whole digits, then optionally 1 or 2 decimals: `12.` and `.5` are refused, as on web.
const PRICE_RE = /^\d+(\.\d{1,2})?$/;

/**
 * The typed price without a dollar sign, separators or spaces. "185,25" means 185.25:
 * some number pads only have a comma.
 */
function plainPrice(price: string): string {
  const typed = price.replace(/[$\s]/g, '');
  return /^\d+,\d{1,2}$/.test(typed) ? typed.replace(',', '.') : typed.replace(/,/g, '');
}

/** What a price field keeps of what is typed: digits and both separators, which `plainPrice` reads. */
export function typedPrice(text: string): string {
  return text.replace(/[^0-9.,]/g, '');
}

/** The API's limits, checked before sending so the form can say what's wrong (web's copy). */
export function validatePurchaseForm(form: PurchaseForm, today: string): PurchaseFormErrors {
  const errors: PurchaseFormErrors = {};
  const label = form.label.trim();
  if (!label || label.length > MAX_LABEL) errors.label = 'Name what you bought (up to 200 characters)';

  const price = plainPrice(form.price);
  const amount = Number.parseFloat(price);
  if (!PRICE_RE.test(price) || !Number.isFinite(amount) || amount <= 0 || amount > MAX_PRICE) {
    errors.price = 'Enter what you paid, up to $100,000';
  }

  // Tomorrow is allowed: the server's timezone slack.
  const date = form.date.trim();
  if (!parseIsoDate(date) || date < PURCHASE_MIN_DATE || date > addDaysIso(today, 1)) {
    errors.date = 'Pick a date from 2020 to today';
  }
  return errors;
}

/** The POST body; `offerKey` is the pick's server stable_key, when there was one. */
export function buildPurchaseBody(
  kind: PurchaseKind,
  form: PurchaseForm,
  offerKey: string | null | undefined,
  cancellation?: CancellationUpdate | null,
): PurchaseCreate {
  const body: PurchaseCreate = {
    kind,
    price: (toCents(plainPrice(form.price)) / 100).toFixed(2),
    purchased_on: form.date.trim(),
    label: form.label.trim(),
  };
  if (offerKey) body.offer_key = offerKey;
  if (cancellation) body.cancellation = cancellation;
  return body;
}

/**
 * A mark refused because the trip changed elsewhere (409 already bought or
 * any other conflict, 422 the side isn't tracked): retrying can't succeed, so
 * the sheet closes and the trip refetches. A refused input (422
 * validation-error), a network error or anything else keeps the sheet open
 * with what was typed. Matches web's closesMarkForm.
 */
export function closesMarkSheet(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 409 || isProblem(err, 'side-not-tracked'));
}

/**
 * An Undo that failed with 404: the purchase is already gone (undone
 * elsewhere, or the page is stale), so the caller treats it as undone.
 */
export function isUndoGone(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

/**
 * Keep the edit form's tracking switches in step with the trip's purchases: a
 * side bought since the last load turns off, a side whose purchase was undone
 * turns back on. Anything else is the user's own choice and is left alone
 * (the same object comes back).
 */
export function syncTrackingSwitches(prev: BoughtSides, next: BoughtSides, enabled: BoughtSides): BoughtSides {
  const sync = (kind: PurchaseKind): boolean => {
    if (prev[kind] === next[kind]) return enabled[kind];
    return !next[kind];
  };
  const flight = sync('flight');
  const hotel = sync('hotel');
  return flight === enabled.flight && hotel === enabled.hotel ? enabled : { flight, hotel };
}

/**
 * Give each purchase date its own x slot on the chart: a date with no check
 * gets an empty point (no prices, `empty: true`, plotted by no series) in date
 * order, so the marker sits on the real date. A date before the chart's first
 * day adds nothing (the marker is clamped to that day), nor does a chart with
 * no days. The same array comes back when nothing was added. Matches web.
 */
export function withPurchaseSlots(points: ChartPoint[], days: readonly string[]): ChartPoint[] {
  const dated = points.filter((p) => p.day !== undefined);
  const first = dated[0]?.day;
  if (first === undefined) return points;
  const have = new Set(dated.map((p) => p.day));
  // A purchase made today sits on the Now point.
  const now = points.find((p) => p.nowDay !== undefined)?.nowDay;
  const slots: ChartPoint[] = [];
  for (const day of days) {
    if (day < first || have.has(day) || (now !== undefined && day >= now)) continue;
    have.add(day);
    slots.push({ day, label: purchaseDayLabel(day), total: 0, hotel: 0, minFlight: 0, empty: true });
  }
  if (slots.length === 0) return points;
  const ordered = [...dated, ...slots].sort((a, b) => (a.day as string).localeCompare(b.day as string));
  return [...ordered, ...points.filter((p) => p.day === undefined)];
}

/**
 * Where a purchase marker sits: on its own date (see withPurchaseSlots),
 * clamped to the chart's first day; on the Now point when the chart has no
 * days. Null when nothing is plotted.
 */
export function purchaseMarkerIndex(points: readonly { day?: string }[], purchasedOn: string): number | null {
  if (points.length === 0) return null;
  const firstDated = points.findIndex((p) => p.day !== undefined);
  if (firstDated === -1) return points.length - 1;
  if (purchasedOn <= (points[firstDated].day as string)) return firstDated;
  const index = points.findIndex((p) => p.day === undefined || p.day >= purchasedOn);
  return index === -1 ? points.length - 1 : index;
}

/** Vertical step between stacked marker labels, in px. */
const MARKER_LABEL_STEP = 16;
/** Gap between a marker label and its line or the plot's foot, in px. */
const MARKER_LABEL_GAP = 4;

/**
 * Where a chart marker's label sits, as absolute-position offsets: at the foot
 * of the plot (`plotBottom` above the chart's bottom edge), never the top,
 * where the "Now" badge holds the top-right corner and a purchase made today
 * lands. Beside its line, reading rightward in the left half and leftward in
 * the right half so it stays inside; each later marker (`tier`) climbs a line
 * so labels on nearby days don't print over each other. Matches web. `textScale` is
 * how far the labels have grown with the reader's text size.
 */
export function markerLabelPlacement(
  lineX: number,
  width: number,
  tier: number,
  plotBottom: number,
  textScale = 1,
): { left: number; bottom: number } | { right: number; bottom: number } {
  const bottom = plotBottom + MARKER_LABEL_GAP + tier * MARKER_LABEL_STEP * textScale;
  return lineX < width / 2
    ? { left: lineX + MARKER_LABEL_GAP, bottom }
    : { right: Math.max(width - lineX + MARKER_LABEL_GAP, 0), bottom };
}
