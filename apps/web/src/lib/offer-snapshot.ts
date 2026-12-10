import type { PriceSnapshot } from "@/lib/api";

export interface TrackedSides {
  trackFlights: boolean;
  trackHotels: boolean;
}

function hasEveryTrackedSide(snapshot: PriceSnapshot, { trackFlights, trackHotels }: TrackedSides): boolean {
  if (trackFlights && (snapshot.flight_offers ?? []).length === 0) return false;
  if (trackHotels && (snapshot.hotel_offers ?? []).length === 0) return false;
  return true;
}

/**
 * The check trip detail reads its flight and hotel offers from: the newest
 * snapshot that found every tracked side, or the newest snapshot when none did.
 *
 * Both offer lists come from one check so the picked pair's total is a price
 * that was quoted together. A check that missed a tracked side is skipped, the
 * same way the pair verdict (`lib/pair-verdict.ts`) leaves it uncounted.
 * Mirrors `apps/mobile/lib/offer-snapshot.ts`.
 */
export function offerSnapshot(
  history: PriceSnapshot[],
  tracked: TrackedSides,
): PriceSnapshot | undefined {
  const newestFirst = [...history].sort((a, b) => b.created_at.localeCompare(a.created_at));
  return newestFirst.find((s) => hasEveryTrackedSide(s, tracked)) ?? newestFirst[0];
}
