import type { ApiFlightOffer, ApiHotelOffer, PriceSnapshot } from "@/lib/api";
import { flightStableKey, hotelStableKey, parsePrice } from "@/lib/price-history";

/**
 * Which flight and hotel trip detail has picked, and which row (if any) of
 * each side is expanded. Keys are the client's own `flightStableKey` /
 * `hotelStableKey`, not the server's `stable_key`.
 */
export interface OfferSelection {
  selectedFlightId: string | null;
  expandedFlightId: string | null;
  selectedHotelId: string | null;
  expandedHotelId: string | null;
}

export const EMPTY_SELECTION: OfferSelection = {
  selectedFlightId: null,
  expandedFlightId: null,
  selectedHotelId: null,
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

/** The cheapest flight and hotel keys in the snapshot trip detail reads its offers from. */
export function cheapestSelection(
  snapshot: PriceSnapshot | undefined,
): { flightId: string | null; hotelId: string | null } {
  const { flights, hotels } = snapshotOffers(snapshot);
  const flight = cheapest(flights);
  const hotel = cheapest(hotels);
  return {
    flightId: flight ? flightStableKey(flight) : null,
    hotelId: hotel ? hotelStableKey(hotel) : null,
  };
}

/**
 * The selection after trip detail reloads its offers (first load, an SSE
 * update, or removing an offer). Each side is carried over on its own: a pick
 * that is still listed stays picked, otherwise that side falls back to its
 * cheapest offer. So removing a hotel never resets the picked flight, and
 * removing the picked flight moves to the next cheapest. An expanded row stays
 * open while it is still listed.
 */
export function carrySelection(prev: OfferSelection, snapshot: PriceSnapshot | undefined): OfferSelection {
  const { flights, hotels } = snapshotOffers(snapshot);
  const flightKeys = new Set(flights.map(flightStableKey));
  const hotelKeys = new Set(hotels.map(hotelStableKey));
  const fallback = cheapestSelection(snapshot);
  const listed = (keys: Set<string>, key: string | null) => (key !== null && keys.has(key) ? key : null);
  return {
    selectedFlightId: listed(flightKeys, prev.selectedFlightId) ?? fallback.flightId,
    expandedFlightId: listed(flightKeys, prev.expandedFlightId),
    selectedHotelId: listed(hotelKeys, prev.selectedHotelId) ?? fallback.hotelId,
    expandedHotelId: listed(hotelKeys, prev.expandedHotelId),
  };
}
