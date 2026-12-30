import type { ApiFlightOffer, ApiHotelOffer, PriceSnapshot } from "@/lib/api";
import { flightStableKey, hotelStableKey, parsePrice } from "@/lib/price-history";

/**
 * Which flight trip detail has picked, and which row (if any) of each side is
 * expanded. The hotel pick is saved on the trip (lib/hotel-pick.ts). Keys are the client's own `flightStableKey` /
 * `hotelStableKey`, not the server's `stable_key`.
 */
export interface OfferSelection {
  selectedFlightId: string | null;
  expandedFlightId: string | null;
  expandedHotelId: string | null;
}

export const EMPTY_SELECTION: OfferSelection = {
  selectedFlightId: null,
  expandedFlightId: null,
  expandedHotelId: null,
};

function priceOrInfinity(value: string | null | undefined): number {
  return parsePrice(value) ?? Number.POSITIVE_INFINITY;
}

function cheapest<T extends { price?: string | null }>(offers: T[]): T | undefined {
  if (offers.length === 0) return undefined;
  return offers.reduce((best, o) => (priceOrInfinity(o.price) < priceOrInfinity(best.price) ? o : best), offers[0]);
}

function snapshotOffers(snapshot: PriceSnapshot | undefined) {
  return {
    flights: (snapshot?.flight_offers ?? []) as ApiFlightOffer[],
    hotels: (snapshot?.hotel_offers ?? []) as ApiHotelOffer[],
  };
}

/** The cheapest flight's key in the snapshot trip detail reads its offers from. */
export function cheapestFlightKey(snapshot: PriceSnapshot | undefined): string | null {
  const flight = cheapest(snapshotOffers(snapshot).flights);
  return flight ? flightStableKey(flight) : null;
}

/**
 * The selection after trip detail reloads its offers (first load, an SSE
 * update, or removing an offer). A picked flight that is still listed stays
 * picked, otherwise the cheapest is. An expanded row stays open while it is
 * still listed.
 */
export function carrySelection(prev: OfferSelection, snapshot: PriceSnapshot | undefined): OfferSelection {
  const { flights, hotels } = snapshotOffers(snapshot);
  const flightKeys = new Set(flights.map(flightStableKey));
  const hotelKeys = new Set(hotels.map(hotelStableKey));
  const listed = (keys: Set<string>, key: string | null) => (key !== null && keys.has(key) ? key : null);
  return {
    selectedFlightId: listed(flightKeys, prev.selectedFlightId) ?? cheapestFlightKey(snapshot),
    expandedFlightId: listed(flightKeys, prev.expandedFlightId),
    expandedHotelId: listed(hotelKeys, prev.expandedHotelId),
  };
}
