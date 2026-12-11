import type { ExcludedOffer, ExcludedOfferKind } from './api/client';
import { ApiError } from './api/errors';

/** Confirmation after a remove on trip detail; the same copy as web. */
export const OFFER_REMOVED_MESSAGE = 'Removed from tracking. Restore it from trip settings.';

/** How long trip detail shows the remove confirmation. */
export const REMOVED_NOTICE_MS = 5000;

/**
 * Where trip detail shows the remove confirmation: under the list the offer
 * was removed from, or after the sections when that list is now empty (it is
 * not rendered then). Null when there is nothing to confirm.
 */
export function removedNoticePlacement(
  kind: ExcludedOfferKind | null,
  counts: { flights: number; hotels: number },
): ExcludedOfferKind | 'end' | null {
  if (kind === null) return null;
  const listed = kind === 'flight' ? counts.flights : counts.hotels;
  return listed > 0 ? kind : 'end';
}

/**
 * A Restore that failed with 404: the removed entry is already gone (restored
 * elsewhere, or the list is stale), so the caller treats it as restored
 * rather than leave a row that 404s on every retry.
 */
export function isRestoreGone(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

export interface RemovedOfferGroup {
  kind: ExcludedOfferKind;
  title: string;
  offers: ExcludedOffer[];
}

const GROUPS: readonly { kind: ExcludedOfferKind; title: string }[] = [
  { kind: 'flight', title: 'Flights' },
  { kind: 'hotel', title: 'Hotels' },
];

/**
 * A trip's removed offers grouped for the edit screen's "Removed from
 * tracking" section: Flights then Hotels, each keeping the API's newest-first
 * order, with empty groups left out. `hiddenIds` drops rows restored a moment
 * ago, before the trip refetch lands. No groups means nothing is removed.
 */
export function removedOfferGroups(
  offers: readonly ExcludedOffer[],
  hiddenIds: ReadonlySet<string> = new Set(),
): RemovedOfferGroup[] {
  const visible = offers.filter((o) => !hiddenIds.has(o.id));
  return GROUPS.flatMap(({ kind, title }) => {
    const rows = visible.filter((o) => o.kind === kind);
    return rows.length > 0 ? [{ kind, title, offers: rows }] : [];
  });
}
