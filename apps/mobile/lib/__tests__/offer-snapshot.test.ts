import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PriceSnapshot } from '../aurora';
import { OFFER_SNAPSHOT_MAX_AGE_MS, offerSnapshot, trackedSides, tripOffers } from '../offer-snapshot';

const BOTH = { trackFlights: true, trackHotels: true };
const NEWEST = '2026-07-02T12:00:00Z';
const OLDER = '2026-07-01T12:00:00Z';

function snap(id: string, createdAt: string, sides: { flights?: boolean; hotels?: boolean }): PriceSnapshot {
  return {
    id,
    created_at: createdAt,
    flight_offers: sides.flights ? [{ id: `${id}-f`, price: '100' }] : [],
    hotel_offers: sides.hotels ? [{ id: `${id}-h`, name: 'Hotel', price: '200' }] : [],
  } as unknown as PriceSnapshot;
}

describe('offerSnapshot', () => {
  it('is undefined with no history', () => {
    assert.equal(offerSnapshot([], BOTH), undefined);
  });

  it('reads the newest check when it found every tracked side', () => {
    const newest = snap('new', NEWEST, { flights: true, hotels: true });
    const older = snap('old', OLDER, { flights: true, hotels: true });
    assert.equal(offerSnapshot([newest, older], BOTH)?.id, 'new');
  });

  it('skips a newest check that missed the hotel and reads both sides from the older complete one', () => {
    const flightOnly = snap('new', NEWEST, { flights: true });
    const complete = snap('old', OLDER, { flights: true, hotels: true });
    assert.equal(offerSnapshot([flightOnly, complete], BOTH)?.id, 'old');
  });

  it('skips a newest check that missed the flight', () => {
    const hotelOnly = snap('new', NEWEST, { hotels: true });
    const complete = snap('old', OLDER, { flights: true, hotels: true });
    assert.equal(offerSnapshot([hotelOnly, complete], BOTH)?.id, 'old');
  });

  it('does not require offers for an untracked side', () => {
    const flightOnly = snap('new', NEWEST, { flights: true });
    const complete = snap('old', OLDER, { flights: true, hotels: true });
    assert.equal(offerSnapshot([flightOnly, complete], { trackFlights: true, trackHotels: false })?.id, 'new');
    const hotelOnly = snap('new', NEWEST, { hotels: true });
    assert.equal(offerSnapshot([hotelOnly, complete], { trackFlights: false, trackHotels: true })?.id, 'new');
  });

  it('falls back to the newest check when none found every tracked side', () => {
    const newest = snap('new', NEWEST, { flights: true });
    const older = snap('old', OLDER, { hotels: true });
    assert.equal(offerSnapshot([older, newest], BOTH)?.id, 'new');
  });

  it('reaches back to a complete check exactly at the age limit', () => {
    const newest = snap('new', NEWEST, { flights: true });
    const atLimit = snap('old', new Date(Date.parse(NEWEST) - OFFER_SNAPSHOT_MAX_AGE_MS).toISOString(), {
      flights: true,
      hotels: true,
    });
    assert.equal(offerSnapshot([newest, atLimit], BOTH)?.id, 'old');
  });

  it('falls back to the newest check when the only complete one is past the age limit', () => {
    const newest = snap('new', NEWEST, { flights: true });
    const tooOld = snap('old', new Date(Date.parse(NEWEST) - OFFER_SNAPSHOT_MAX_AGE_MS - 1000).toISOString(), {
      flights: true,
      hotels: true,
    });
    assert.equal(offerSnapshot([newest, tooOld], BOTH)?.id, 'new');
  });

  it('orders by created_at rather than array position', () => {
    const complete = snap('new', NEWEST, { flights: true, hotels: true });
    const older = snap('old', OLDER, { flights: true, hotels: true });
    assert.equal(offerSnapshot([older, complete], BOTH)?.id, 'new');
  });

  it('orders by time, not string, when only one timestamp has fractional seconds', () => {
    // As strings '…12:00:00.500Z' sorts before '…12:00:00Z'; as times it is later.
    const later = snap('later', '2026-07-02T12:00:00.500Z', { flights: true, hotels: true });
    const earlier = snap('earlier', '2026-07-02T12:00:00Z', { flights: true, hotels: true });
    assert.equal(offerSnapshot([earlier, later], BOTH)?.id, 'later');
  });

  it('treats null offer lists as missing', () => {
    const nulls = { id: 'new', created_at: NEWEST, flight_offers: null, hotel_offers: null } as unknown as PriceSnapshot;
    const complete = snap('old', OLDER, { flights: true, hotels: true });
    assert.equal(offerSnapshot([nulls, complete], BOTH)?.id, 'old');
  });
});

describe('trackedSides', () => {
  it('tracks flights unless turned off, and hotels only with hotel prefs', () => {
    assert.deepEqual(trackedSides({ hotel_prefs: { rooms: 1 } }), BOTH);
    assert.deepEqual(trackedSides({ track_flights: false, hotel_prefs: { rooms: 1 } }), {
      trackFlights: false,
      trackHotels: true,
    });
    assert.deepEqual(trackedSides({ hotel_prefs: null }), { trackFlights: true, trackHotels: false });
    assert.deepEqual(trackedSides({ hotel_prefs: { rooms: 1 }, track_hotels: false }), {
      trackFlights: true,
      trackHotels: false,
    });
  });

  it('counts a bought side as untracked even when its stored flag is stale', () => {
    const bought = (kind: 'flight' | 'hotel') => ({
      id: `p-${kind}`,
      kind,
      price: '1.00',
      purchased_on: '2026-12-09',
      label: 'x',
      created_at: '2026-12-10T12:00:00Z',
    });
    assert.deepEqual(
      trackedSides({ track_flights: true, track_hotels: true, hotel_prefs: { rooms: 1 }, purchases: [bought('flight')] }),
      { trackFlights: false, trackHotels: true },
    );
    assert.deepEqual(
      trackedSides({ track_flights: true, track_hotels: true, hotel_prefs: { rooms: 1 }, purchases: [bought('hotel')] }),
      { trackFlights: true, trackHotels: false },
    );
    assert.deepEqual(trackedSides({ hotel_prefs: { rooms: 1 }, purchases: [] }), BOTH);
  });

  it('treats a missing trip as flights only', () => {
    assert.deepEqual(trackedSides(null), { trackFlights: true, trackHotels: false });
    assert.deepEqual(trackedSides(undefined), { trackFlights: true, trackHotels: false });
  });
});

describe('tripOffers', () => {
  it('lists both sides from one offer check', () => {
    const flightOnly = snap('new', NEWEST, { flights: true });
    const complete = snap('old', OLDER, { flights: true, hotels: true });
    const offers = tripOffers([flightOnly, complete], { hotel_prefs: { rooms: 1 } });
    assert.deepEqual(offers.flights.map((f) => f.id), ['old-f']);
    assert.deepEqual(offers.hotels.map((h) => h.id), ['old-h']);
  });

  it('uses the newest check for a trip that tracks flights only', () => {
    const flightOnly = snap('new', NEWEST, { flights: true });
    const complete = snap('old', OLDER, { flights: true, hotels: true });
    const offers = tripOffers([flightOnly, complete], { hotel_prefs: null });
    assert.deepEqual(offers.flights.map((f) => f.id), ['new-f']);
    assert.deepEqual(offers.hotels, []);
  });

  it('is empty with no history', () => {
    assert.deepEqual(tripOffers([], null), { flights: [], hotels: [] });
  });
});
