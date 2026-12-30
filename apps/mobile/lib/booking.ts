/**
 * The Book step: which prices the list opens with, its lines, and what the
 * bought form starts from. The logic and copy are shared with web
 * (apps/web/src/lib/booking.ts); keep them the same.
 */
import type { BookingOption, BookingOptions, BookingTicket, PurchaseKind } from './api/client';
import { formatMoney } from './purchases';

export const BOOK_COPY = {
  flight: {
    button: 'Book flights',
    title: 'Book your flights',
    loading: 'Asking who sells these flights now. This can take up to 20 seconds.',
    asked: 'Did you book your flights?',
  },
  hotel: {
    button: 'Book hotel',
    title: 'Book your hotel',
    loading: 'Asking who sells this hotel now.',
    asked: 'Did you book your hotel?',
  },
} as const satisfies Record<PurchaseKind, Record<string, string>>;

export const BOOK_FAILED = "Couldn't find out who sells this right now. Try again in a few minutes.";

/** `Checked at 6:02 PM, for 2 travelers. You book and pay on the seller's site.` */
export function checkedLine(found: BookingOptions): string {
  const one = found.travelers === 1;
  const who = found.kind === 'flight' ? (one ? 'traveler' : 'travelers') : one ? 'adult' : 'adults';
  const at = new Date(found.checked_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `Checked at ${at}, for ${found.travelers} ${who}. You book and pay on the seller's site.`;
}

/** What a screen reader hears when the list arrives, instead of every price in it. */
export function arrivedLine(found: BookingOptions): string {
  const listed = found.tickets.reduce((n, ticket) => n + splitOptions(ticket).fits.length, 0);
  return `${counted(listed, 'price', 'prices')} found.`;
}

/** The prices the trip's settings allow, then the rest. */
export function splitOptions(ticket: BookingTicket): { fits: BookingOption[]; others: BookingOption[] } {
  const options = ticket.options ?? [];
  return { fits: options.filter((o) => o.fits), others: options.filter((o) => !o.fits) };
}

function counted(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The button that opens the prices the trip's settings leave out. */
export function othersLine(kind: PurchaseKind, n: number): string {
  return kind === 'flight'
    ? `Show ${counted(n, 'fare', 'fares')} your fare settings leave out`
    : `Show ${counted(n, 'price', 'prices')} for fewer guests`;
}

/** How the tracked price moved since the last check, or null when it did not. */
export function moveLine(ticket: BookingTicket): string | null {
  const now = (ticket.options ?? []).find((o) => o.tracked);
  if (!now || ticket.last_price == null) return null;
  const moved = Math.round((Number(now.price) - Number(ticket.last_price)) * 100) / 100;
  if (!Number.isFinite(moved) || moved === 0) return null;
  const way = moved > 0 ? 'Up' : 'Down';
  return `${way} ${formatMoney(Math.abs(moved))} since the last check (${formatMoney(ticket.last_price)})`;
}

/** What was opened, by the ticket's place in the list. */
export type Opened = Readonly<Record<number, BookingOption>>;

/** What the opened prices come to, once every ticket's seller has been opened; null until then. */
export function openedTotal(tickets: readonly BookingTicket[], opened: Opened): number | null {
  let total = 0;
  for (let i = 0; i < tickets.length; i += 1) {
    if (!opened[i]) return null;
    total += Number(opened[i].price);
  }
  return tickets.length > 0 && Number.isFinite(total) ? Math.round(total * 100) / 100 : null;
}

/** Where a price's Book button goes: a page on the API that passes the browser on to the seller. */
export function sellerUrl(apiUrl: string, path: string): string {
  return `${apiUrl.replace(/\/+$/, '')}${path}`;
}
