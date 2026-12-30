import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flightSummary, hotelSummary, minStars, roomsTooSmall } from '../trip-filters';

const FLIGHT = { cabin: 'economy', stopsMode: 'any', airlines: [], includeBasicFares: false, includeAgencyFares: false };
const HOTEL = { rooms: 1, adultsPerRoom: 2, minStarRating: 'any', roomTypes: [], views: [] };

test('a closed flight section says what it holds', () => {
  assert.equal(flightSummary(FLIGHT), 'Economy · any stops · basic fares left out');
  assert.equal(
    flightSummary({ cabin: 'premium_economy', stopsMode: '1-stop', airlines: ['UA', 'ZZ'], includeBasicFares: true, includeAgencyFares: true }),
    'Premium economy · 1 stop at most · United, ZZ · basic fares included · travel agencies included',
  );
  assert.match(flightSummary({ ...FLIGHT, airlines: ['UA', 'DL', 'AA', 'AS'] }), /United, Delta and 2 more/);
});

test('a closed hotel section says what it holds', () => {
  assert.equal(hotelSummary(HOTEL), '1 room for 2 adults · any rating');
  assert.equal(hotelSummary({ ...HOTEL, adultsPerRoom: 1 }), '1 room for 1 adult · any rating');
  assert.equal(
    hotelSummary({ rooms: 2, adultsPerRoom: 3, minStarRating: '4', roomTypes: ['King'], views: ['Ocean'] }),
    '2 rooms for 3 adults each · 4★ or higher · King · Ocean view',
  );
});

test('stars and rooms', () => {
  assert.equal(minStars('any'), null);
  assert.equal(minStars('4'), 4);
  assert.equal(roomsTooSmall(2, 2, 4), null);
  assert.match(roomsTooSmall(1, 2, 3) ?? '', /fit 2 of your 3 travelers/);
});
