import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FlightOffer, HotelOffer, Selection } from '../aurora';
import { carrySelection, offerSelectionReducer, offerSetKey } from '../offer-selection';

const flight = (id: string, price: string) => ({ id, price }) as unknown as FlightOffer;
const hotel = (id: string, price: string) => ({ id, name: id, price }) as unknown as HotelOffer;

const F_CHEAP = flight('f-cheap', '100');
const F_MID = flight('f-mid', '150');
const F_DEAR = flight('f-dear', '300');
const H_CHEAP = hotel('h-cheap', '400');
const H_DEAR = hotel('h-dear', '900');

const EMPTY: Selection = {
  selectedFlightId: null,
  expandedFlightId: null,
  selectedHotelId: null,
  expandedHotelId: null,
};

describe('carrySelection', () => {
  it('picks the cheapest of each side when nothing is picked yet', () => {
    assert.deepEqual(carrySelection(EMPTY, [F_DEAR, F_CHEAP], [H_DEAR, H_CHEAP]), {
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
    assert.deepEqual(carrySelection(prev, [F_CHEAP, F_DEAR], [H_CHEAP, H_DEAR]), prev);
  });

  it('moves a removed flight pick to the next cheapest and keeps the hotel pick', () => {
    const prev: Selection = {
      selectedFlightId: 'f-cheap',
      expandedFlightId: 'f-cheap',
      selectedHotelId: 'h-dear',
      expandedHotelId: null,
    };
    assert.deepEqual(carrySelection(prev, [F_DEAR, F_MID], [H_CHEAP, H_DEAR]), {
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
    assert.deepEqual(carrySelection(prev, [F_CHEAP, F_DEAR], [H_DEAR]), {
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
    assert.deepEqual(carrySelection(prev, [], [H_CHEAP]), {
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
    assert.equal(carrySelection(prev, [F_CHEAP, F_MID], [H_CHEAP]), prev);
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
    const s = offerSelectionReducer(prev, { kind: 'offers', flights: [F_MID, F_DEAR], hotels: [H_DEAR] });
    assert.equal(s.selectedFlightId, 'f-mid');
    assert.equal(s.expandedFlightId, null);
    assert.equal(s.selectedHotelId, 'h-dear');
  });
});

describe('offerSetKey', () => {
  it('changes when an offer disappears and is stable otherwise', () => {
    const before = offerSetKey([F_CHEAP, F_MID], [H_CHEAP]);
    assert.equal(offerSetKey([F_CHEAP, F_MID], [H_CHEAP]), before);
    assert.notEqual(offerSetKey([F_MID], [H_CHEAP]), before);
  });

  it('tells the flight side from the hotel side', () => {
    assert.notEqual(offerSetKey([flight('x', '1')], []), offerSetKey([], [hotel('x', '1')]));
  });
});
