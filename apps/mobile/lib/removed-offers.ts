import type { ExcludedOffer, ExcludedOfferKind } from './api/client';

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
