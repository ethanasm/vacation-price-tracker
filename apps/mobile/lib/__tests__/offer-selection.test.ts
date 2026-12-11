import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FlightOffer, HotelOffer, Selection } from '../aurora';
import { carrySelection, offerSelectionReducer, offerSetKey, type OfferList } from '../offer-selection';

/** A one-segment flight; `num` names the itinerary (its client stable key). */
const flight = (id: string, price: string, num = id) =>
  ({
    id,
    price,
    itineraries: [
      {
        segments: [
          {
            carrier_code: 'UA',
            flight_number: `UA${num}`,
            departure_airport: 'SFO',
            arrival_airport: 'RDM',
            departure_time: '2026-08-22T08:00:00',
          },
        ],
      },
    ],
  }) as unknown as FlightOffer;
/** A hotel; `name` is its client stable key. */
const hotel = (id: string, price: string, name = id) => ({ id, name, price }) as unknown as HotelOffer;
const list = (flights: FlightOffer[], hotels: HotelOffer[]): OfferList => ({ flights, hotels });

const F_CHEAP = flight('f-cheap', '100');
const F_MID = flight('f-mid', '150');
const F_DEAR = flight('f-dear', '300');
const H_CHEAP = hotel('h-cheap', '400');
const H_DEAR = hotel('h-dear', '900');
const ALL = list([F_CHEAP, F_MID, F_DEAR], [H_CHEAP, H_DEAR]);

const EMPTY: Selection = {
  selectedFlightId: null,
  expandedFlightId: null,
  selectedHotelId: null,
  expandedHotelId: null,
};

describe('carrySelection', () => {
  it('picks the cheapest of each side when nothing is picked yet', () => {
    assert.deepEqual(carrySelection(EMPTY, list([], []), list([F_DEAR, F_CHEAP], [H_DEAR, H_CHEAP])), {
      selectedFlightId: 'f-cheap',
      expandedFlightId: null,
      selectedHotelId: 'h-cheap',
      expandedHotelId: null,
    });
  });

  it('keeps each pick and expanded row while it is still listed', () => {
    const prev: Selection = {
      selectedFlightId: 'f-dear',
      expandedFlightId: 'f-dear',
      selectedHotelId: 'h-dear',
      expandedHotelId: 'h-dear',
    };
    assert.deepEqual(carrySelection(prev, ALL, list([F_CHEAP, F_DEAR], [H_CHEAP, H_DEAR])), prev);
  });

  it('moves a removed flight pick to the next cheapest and keeps the hotel pick', () => {
    const prev: Selection = {
      selectedFlightId: 'f-cheap',
      expandedFlightId: 'f-cheap',
      selectedHotelId: 'h-dear',
      expandedHotelId: null,
    };
    assert.deepEqual(carrySelection(prev, ALL, list([F_DEAR, F_MID], [H_CHEAP, H_DEAR])), {
      selectedFlightId: 'f-mid',
      expandedFlightId: null,
      selectedHotelId: 'h-dear',
      expandedHotelId: null,
    });
  });

  it('removing a hotel never resets the picked flight', () => {
    const prev: Selection = {
      selectedFlightId: 'f-dear',
      expandedFlightId: null,
      selectedHotelId: 'h-cheap',
      expandedHotelId: 'h-cheap',
    };
    assert.deepEqual(carrySelection(prev, ALL, list([F_CHEAP, F_DEAR], [H_DEAR])), {
      selectedFlightId: 'f-dear',
      expandedFlightId: null,
      selectedHotelId: 'h-dear',
      expandedHotelId: null,
    });
  });

  it('clears a side that has no offers left', () => {
    const prev: Selection = {
      selectedFlightId: 'f-cheap',
      expandedFlightId: 'f-cheap',
      selectedHotelId: 'h-cheap',
      expandedHotelId: null,
    };
    assert.deepEqual(carrySelection(prev, ALL, list([], [H_CHEAP])), {
      selectedFlightId: null,
      expandedFlightId: null,
      selectedHotelId: 'h-cheap',
      expandedHotelId: null,
    });
  });

  it('returns the same object when nothing changed, so a re-render is free', () => {
    const prev: Selection = {
      selectedFlightId: 'f-mid',
      expandedFlightId: null,
      selectedHotelId: 'h-cheap',
      expandedHotelId: 'h-cheap',
    };
    assert.equal(carrySelection(prev, ALL, list([F_CHEAP, F_MID], [H_CHEAP])), prev);
  });

  // fast-flights offers are numbered by list position, so "1" can name a
  // different itinerary in the next check.
  it('follows the picked itinerary when its id now names a different one', () => {
    const before = list([flight('0', '100', '670'), flight('1', '200', '702')], [hotel('0', '400', 'Inn'), hotel('1', '500', 'Spa')]);
    const after = list(
      [flight('0', '90', '999'), flight('1', '120', '670'), flight('2', '210', '702')],
      [hotel('0', '450', 'Spa'), hotel('1', '380', 'Lodge')],
    );
    const prev: Selection = { selectedFlightId: '1', expandedFlightId: '1', selectedHotelId: '1', expandedHotelId: null };
    assert.deepEqual(carrySelection(prev, before, after), {
      selectedFlightId: '2', // UA702 moved from "1" to "2"
      expandedFlightId: '2',
      selectedHotelId: '0', // Spa moved from "1" to "0"
      expandedHotelId: null,
    });
  });

  it('falls back to the cheapest when the picked itinerary is gone, even though its id is reused', () => {
    const before = list([flight('0', '100', '670'), flight('1', '200', '702')], [hotel('0', '400', 'Inn')]);
    const after = list([flight('0', '180', '801'), flight('1', '250', '802')], [hotel('0', '400', 'Inn')]);
    const prev: Selection = { selectedFlightId: '1', expandedFlightId: '1', selectedHotelId: '0', expandedHotelId: null };
    assert.deepEqual(carrySelection(prev, before, after), {
      selectedFlightId: '0', // the cheapest (UA801); "1" is now UA802, not the picked UA702
      expandedFlightId: null, // UA702 is no longer listed
      selectedHotelId: '0',
      expandedHotelId: null,
    });
  });

  it('keeps the pick when the same itinerary comes back under a new id', () => {
    const before = list([flight('k-1', '100', '670'), flight('k-2', '200', '702')], [hotel('a', '400', 'Inn')]);
    const after = list([flight('k-9', '90', '670'), flight('k-8', '210', '702')], [hotel('b', '380', 'Inn')]);
    const prev: Selection = { selectedFlightId: 'k-2', expandedFlightId: null, selectedHotelId: 'a', expandedHotelId: 'a' };
    assert.deepEqual(carrySelection(prev, before, after), {
      selectedFlightId: 'k-8',
      expandedFlightId: null,
      selectedHotelId: 'b',
      expandedHotelId: 'b',
    });
  });

  it('prefers the same id among offers that share a stable key', () => {
    const twinA = flight('a', '100', '670');
    const twinB = flight('b', '120', '670');
    const prev: Selection = { selectedFlightId: 'b', expandedFlightId: null, selectedHotelId: null, expandedHotelId: null };
    const s = carrySelection(prev, list([twinA, twinB, F_DEAR], []), list([twinA, twinB], []));
    assert.equal(s.selectedFlightId, 'b');
  });
});

describe('offerSelectionReducer', () => {
  it('selects like selectReducer', () => {
    const s = offerSelectionReducer(EMPTY, { kind: 'flight', id: 'f-mid' });
    assert.equal(s.selectedFlightId, 'f-mid');
    assert.equal(s.expandedFlightId, 'f-mid');
    const h = offerSelectionReducer(s, { kind: 'hotel', id: 'h-dear' });
    assert.equal(h.selectedHotelId, 'h-dear');
    assert.equal(h.selectedFlightId, 'f-mid');
  });

  it('carries the selection over a new offer list', () => {
    const prev: Selection = {
      selectedFlightId: 'f-cheap',
      expandedFlightId: 'f-cheap',
      selectedHotelId: 'h-dear',
      expandedHotelId: null,
    };
    const s = offerSelectionReducer(prev, { kind: 'offers', before: ALL, after: list([F_MID, F_DEAR], [H_DEAR]) });
    assert.equal(s.selectedFlightId, 'f-mid');
    assert.equal(s.expandedFlightId, null);
    assert.equal(s.selectedHotelId, 'h-dear');
  });
});

describe('offerSetKey', () => {
  it('changes when an offer disappears and is stable otherwise', () => {
    const before = offerSetKey(list([F_CHEAP, F_MID], [H_CHEAP]));
    assert.equal(offerSetKey(list([F_CHEAP, F_MID], [H_CHEAP])), before);
    assert.notEqual(offerSetKey(list([F_MID], [H_CHEAP])), before);
  });

  it('changes when the same ids now name different itineraries', () => {
    const before = offerSetKey(list([flight('0', '100', '670'), flight('1', '200', '702')], [hotel('0', '400', 'Inn')]));
    assert.notEqual(
      offerSetKey(list([flight('0', '100', '702'), flight('1', '200', '670')], [hotel('0', '400', 'Inn')])),
      before,
    );
    assert.notEqual(
      offerSetKey(list([flight('0', '100', '670'), flight('1', '200', '702')], [hotel('0', '400', 'Spa')])),
      before,
    );
  });

  it('tells the flight side from the hotel side', () => {
    assert.notEqual(offerSetKey(list([flight('x', '1')], [])), offerSetKey(list([], [hotel('x', '1')])));
  });
});
