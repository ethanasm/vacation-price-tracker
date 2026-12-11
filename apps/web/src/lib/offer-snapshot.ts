import type { ApiFlightOffer, ApiHotelOffer, PriceSnapshot } from "@/lib/api";

export interface TrackedSides {
  trackFlights: boolean;
  trackHotels: boolean;
}

/** The trip fields that say which sides are tracked. */
interface TrackingFields {
  track_flights?: boolean | null;
  track_hotels?: boolean | null;
  hotel_prefs?: unknown;
  /** Bought sides: absent from the trip, whatever the stored flag says. */
  purchases?: readonly { kind: string }[] | null;
}

/**
 * How far behind the newest check trip detail may reach for one that found
 * every tracked side (the same window route insights use). Past it, a side that
 * keeps coming back empty shows as missing instead of pinning both lists to an
 * old quote.
 */
export const OFFER_SNAPSHOT_MAX_AGE_MS = 48 * 3600_000;

/**
 * Which sides a trip tracks: the one definition trip detail uses everywhere.
 * A bought side is not tracked (the API also turns its flag off; reading the
 * purchases too keeps a stale flag from bringing the side back).
 */
export function trackedSides(trip: TrackingFields | null | undefined): TrackedSides {
  const bought = (kind: string) => trip?.purchases?.some((p) => p.kind === kind) ?? false;
  return {
    trackFlights: trip?.track_flights !== false && !bought("flight"),
    trackHotels: trip?.hotel_prefs != null && trip?.track_hotels !== false && !bought("hotel"),
  };
}

function hasEveryTrackedSide(snapshot: PriceSnapshot, { trackFlights, trackHotels }: TrackedSides): boolean {
  if (trackFlights && (snapshot.flight_offers ?? []).length === 0) return false;
  if (trackHotels && (snapshot.hotel_offers ?? []).length === 0) return false;
  return true;
}

/**
 * The check trip detail reads its flight and hotel offers from: the newest
 * snapshot that found every tracked side, if it is within
 * OFFER_SNAPSHOT_MAX_AGE_MS of the newest snapshot; otherwise the newest.
 *
 * Both offer lists come from one check so the picked pair's total is a price
 * that was quoted together. A check that missed a tracked side is skipped, the
 * same way the pair verdict (`lib/pair-verdict.ts`) doesn't price the pair from
 * it. Mirrors `apps/mobile/lib/offer-snapshot.ts`.
 */
export function offerSnapshot(
  history: PriceSnapshot[],
  tracked: TrackedSides,
): PriceSnapshot | undefined {
  const newestFirst = [...history].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const newest = newestFirst[0];
  if (!newest) return undefined;
  const oldestAllowed = Date.parse(newest.created_at) - OFFER_SNAPSHOT_MAX_AGE_MS;
  return (
    newestFirst.find(
      (s) => Date.parse(s.created_at) >= oldestAllowed && hasEveryTrackedSide(s, tracked),
    ) ?? newest
  );
}

/** The flight and hotel offers trip detail lists, picks from and totals. */
export function tripOffers(
  history: PriceSnapshot[],
  trip: TrackingFields | null | undefined,
): { flights: ApiFlightOffer[]; hotels: ApiHotelOffer[] } {
  const snapshot = offerSnapshot(history, trackedSides(trip));
  return {
    flights: (snapshot?.flight_offers ?? []) as ApiFlightOffer[],
    hotels: (snapshot?.hotel_offers ?? []) as ApiHotelOffer[],
  };
}
