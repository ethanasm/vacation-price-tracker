import type { components } from './api/types';
import { parsePrice, type HotelOffer, type PriceSnapshot } from './aurora';

type TripDetail = components['schemas']['TripDetail'];
export type PickedHotel = components['schemas']['PickedHotel'];

// Mirrors apps/web/src/lib/hotel-pick.ts.

/** The hotel side of a trip: the saved pick, or the cheapest while nothing is picked. */

type Listed = Pick<PriceSnapshot, 'hotel_offers' | 'hotel_price' | 'flight_price' | 'total_price'>;

/** The cheapest of `hotels`, the first on a tie. */
export function cheapestHotel(hotels: HotelOffer[]): HotelOffer | null {
  let best: { hotel: HotelOffer; price: number } | null = null;
  for (const hotel of hotels) {
    const price = parsePrice(hotel.price);
    if (price !== null && (best === null || price < best.price)) best = { hotel, price };
  }
  return best?.hotel ?? null;
}

/**
 * The hotel the trip is priced by: the saved pick, null when it is not in
 * `hotels`, or the cheapest with no pick.
 */
export function trackedHotel(hotels: HotelOffer[], pick: PickedHotel | null | undefined): HotelOffer | null {
  if (!pick) return cheapestHotel(hotels);
  return hotels.find((hotel) => hotel.stable_key === pick.key) ?? null;
}

function repriced<T extends Listed>(snapshot: T, pick: PickedHotel | null): T {
  const hotels = (snapshot.hotel_offers ?? []) as HotelOffer[];
  // No hotels listed: another stay's check, whose own price stands.
  if (hotels.length === 0) return snapshot;
  const hotel = parsePrice(trackedHotel(hotels, pick)?.price);
  const flight = parsePrice(snapshot.flight_price);
  return {
    ...snapshot,
    hotel_price: hotel === null ? null : String(hotel),
    total_price: hotel === null ? null : String((flight ?? 0) + hotel),
  };
}

/**
 * Trip detail as it will read once `pick` is saved, so a tap shows at once.
 * The server prices each check the same way; its answer replaces this.
 */
export function withHotelPick<T extends { trip: TripDetail; price_history: PriceSnapshot[] }>(
  detail: T,
  pick: PickedHotel | null,
): T {
  return {
    ...detail,
    trip: { ...detail.trip, picked_hotel: pick },
    price_history: detail.price_history.map((snapshot) => repriced(snapshot, pick)),
  };
}

/** Why the trip has no total today, or null: the picked hotel is not in the newest check. */
export function missingHotelNote(hotels: HotelOffer[], pick: PickedHotel | null | undefined): string | null {
  if (!pick || trackedHotel(hotels, pick)) return null;
  return `${pick.name || 'Your hotel'} wasn't in the last check, so there's no total for it.`;
}

/** Whether checks can price the trip's hotel: a one-way trip with no check-out has no stay to ask for. */
export function hasHotelStay(trip: {
  return_date?: string | null;
  hotel_prefs?: { check_out?: string | null } | null;
}): boolean {
  return Boolean(trip.hotel_prefs?.check_out || trip.return_date);
}

/** Why there is no hotel price after the stay, city, rooms or filters changed, or null. Same words on both clients. */
export function hotelCheckNote(check: 'checking' | 'waiting' | null | undefined): string | null {
  if (check === 'checking') return 'Checking hotel prices for your changes.';
  if (check === 'waiting') return 'No hotel price for your changes yet. The next check will add it.';
  return null;
}

/** The hero's label: whether its price is what the user picked or the cheapest found. */
export function pairLead(picked: { flights: boolean | null; hotel: boolean | null }): string {
  const { flights, hotel } = picked;
  if (flights !== null && hotel !== null && flights !== hotel) {
    return flights ? 'Your flights, cheapest hotel' : 'Cheapest flights, your hotel';
  }
  const sides = flights === null ? 'hotel' : hotel === null ? 'flights' : 'flights and hotel';
  return `${(flights ?? hotel) ? 'Your pick' : 'Cheapest right now'}, ${sides}`;
}
