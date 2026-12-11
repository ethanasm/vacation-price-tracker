import {
  initialSelection,
  selectReducer,
  type FlightOffer,
  type HotelOffer,
  type SelectAction,
  type Selection,
} from './aurora';

/** Select a row, or carry the selection over a reloaded offer list. */
export type OfferSelectionAction =
  | SelectAction
  | { kind: 'offers'; flights: FlightOffer[]; hotels: HotelOffer[] };

/**
 * The selection after trip detail's offer list changes (a refetch, a refresh,
 * or removing an offer). Each side is carried over on its own: a pick that is
 * still listed stays picked, otherwise that side falls back to its cheapest
 * offer. So removing a hotel never resets the picked flight, and removing the
 * picked flight moves to the next cheapest. An expanded row stays open while
 * it is still listed. Mirrors `carrySelection` in
 * `apps/web/src/lib/offer-selection.ts`; mobile matches offers by `id`, the
 * key its selection already uses.
 *
 * Returns `prev` itself when nothing changed.
 */
export function carrySelection(prev: Selection, flights: FlightOffer[], hotels: HotelOffer[]): Selection {
  const flightIds = new Set(flights.map((f) => f.id));
  const hotelIds = new Set(hotels.map((h) => h.id));
  const fallback = initialSelection(flights, hotels);
  const listed = (ids: Set<string>, id: string | null) => (id !== null && ids.has(id) ? id : null);
  const next: Selection = {
    selectedFlightId: listed(flightIds, prev.selectedFlightId) ?? fallback.selectedFlightId,
    expandedFlightId: listed(flightIds, prev.expandedFlightId),
    selectedHotelId: listed(hotelIds, prev.selectedHotelId) ?? fallback.selectedHotelId,
    expandedHotelId: listed(hotelIds, prev.expandedHotelId),
  };
  const unchanged =
    next.selectedFlightId === prev.selectedFlightId &&
    next.expandedFlightId === prev.expandedFlightId &&
    next.selectedHotelId === prev.selectedHotelId &&
    next.expandedHotelId === prev.expandedHotelId;
  return unchanged ? prev : next;
}

/** Trip detail's selection reducer: `selectReducer` plus carrying over a new offer list. */
export function offerSelectionReducer(state: Selection, action: OfferSelectionAction): Selection {
  if (action.kind === 'offers') return carrySelection(state, action.flights, action.hotels);
  return selectReducer(state, action);
}

/** Identifies the listed offers, so trip detail can tell when the list changed. */
export function offerSetKey(flights: FlightOffer[], hotels: HotelOffer[]): string {
  return `${flights.map((f) => f.id).join(',')}|${hotels.map((h) => h.id).join(',')}`;
}
