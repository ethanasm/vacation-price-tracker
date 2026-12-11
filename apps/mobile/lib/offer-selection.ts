import {
  flightStableKey,
  hotelStableKey,
  initialSelection,
  selectReducer,
  type FlightOffer,
  type HotelOffer,
  type SelectAction,
  type Selection,
} from './aurora';

/** The flight and hotel offers trip detail lists at one moment. */
export interface OfferList {
  flights: FlightOffer[];
  hotels: HotelOffer[];
}

/** Select a row, or carry the selection from one offer list over to the next. */
export type OfferSelectionAction = SelectAction | { kind: 'offers'; before: OfferList; after: OfferList };

/**
 * The id in `after` of the offer `id` named in `before`, matched on the
 * client stable key, not the id: fast-flights numbers its offers by list
 * position, so an id can name a different itinerary in the next check, and
 * Kiwi re-issues ids on every search. Among offers sharing the key, the same
 * id wins. Null when the offer is not listed any more.
 */
function carryId<T extends { id: string }>(
  id: string | null,
  before: readonly T[],
  after: readonly T[],
  stableKey: (offer: T) => string,
): string | null {
  if (id === null) return null;
  const was = before.find((o) => o.id === id);
  if (!was) return null;
  const key = stableKey(was);
  const matches = after.filter((o) => stableKey(o) === key);
  return (matches.find((o) => o.id === id) ?? matches[0])?.id ?? null;
}

/**
 * The selection after trip detail's offer list changes from `before` to
 * `after` (a refetch, a refresh, or removing an offer). Each side is carried
 * over on its own: a picked itinerary or hotel that is still listed stays
 * picked, wherever it now sits; otherwise that side falls back to its
 * cheapest offer. So removing a hotel never resets the picked flight, and
 * removing the picked flight moves to the next cheapest. An expanded row stays
 * open while it is still listed. Mirrors `carrySelection` in
 * `apps/web/src/lib/offer-selection.ts`, which also matches on the client
 * stable keys (`flightStableKey` / `hotelStableKey`).
 *
 * Returns `prev` itself when nothing changed.
 */
export function carrySelection(prev: Selection, before: OfferList, after: OfferList): Selection {
  const fallback = initialSelection(after.flights, after.hotels);
  const flightId = (id: string | null) => carryId(id, before.flights, after.flights, flightStableKey);
  const hotelId = (id: string | null) => carryId(id, before.hotels, after.hotels, hotelStableKey);
  const next: Selection = {
    selectedFlightId: flightId(prev.selectedFlightId) ?? fallback.selectedFlightId,
    expandedFlightId: flightId(prev.expandedFlightId),
    selectedHotelId: hotelId(prev.selectedHotelId) ?? fallback.selectedHotelId,
    expandedHotelId: hotelId(prev.expandedHotelId),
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
  if (action.kind === 'offers') return carrySelection(state, action.before, action.after);
  return selectReducer(state, action);
}

/**
 * Identifies the listed offers by id and stable key, so trip detail can tell
 * when the list changed, including the same ids now naming other offers.
 */
export function offerSetKey({ flights, hotels }: OfferList): string {
  return JSON.stringify([
    flights.map((f) => [f.id, flightStableKey(f)]),
    hotels.map((h) => [h.id, hotelStableKey(h)]),
  ]);
}
