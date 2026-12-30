import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatLocalShortDate,
  formatShortDate,
  latestRouteInsights,
  pairLabels,
  pairTrend,
} from '../pair-verdict';
import {
  flightStableKey,
  type FlightOffer,
  type HotelOffer,
  type PriceSnapshot,
} from '../aurora';
import type { components } from '../api/types';

type RouteInsights = components['schemas']['RouteInsights'];

const FLIGHT = {
  carrier_code: 'UA',
  flight_number: '100',
  departure_airport: 'SFO',
  arrival_airport: 'LAX',
  departure_time: '2026-08-01T08:00:00Z',
};
const flightOffer = (price: number): FlightOffer =>
  ({ price: String(price), itineraries: [{ segments: [FLIGHT] }] }) as unknown as FlightOffer;
const hotelOffer = (price: number): HotelOffer =>
  ({ name: 'Hotel Test', price: String(price) }) as unknown as HotelOffer;

const FLIGHT_KEY = flightStableKey(flightOffer(0));

const dayIso = (n: number, hour = 12) =>
  `2026-07-${String(n).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00Z`;

function snap(
  created_at: string,
  flight: number | null,
  hotel: number | null,
  extra: Partial<PriceSnapshot> = {},
): PriceSnapshot {
  return {
    id: `snap-${created_at}-${flight}-${hotel}`,
    created_at,
    flight_price: null,
    hotel_price: hotel === null ? null : String(hotel),
    total_price: null,
    flight_offers: flight === null ? [] : [flightOffer(flight)],
    hotel_offers: hotel === null ? [] : [hotelOffer(hotel)],
    ...extra,
  } as PriceSnapshot;
}

const both = () => ({
  selectedFlightKey: FLIGHT_KEY,
  trackFlights: true,
  trackHotels: true,
});

const insights: RouteInsights = { price_level: 'low', price_level_code: 1, history: [] };

test('latestRouteInsights falls back to an older snapshot within 48h', () => {
  const history = [
    snap(dayIso(2), 1, 1, { route_insights: null }),
    snap(dayIso(1), 1, 1, { route_insights: insights }),
  ];
  assert.equal(latestRouteInsights(history, { trackFlights: true }), insights);
});

test('latestRouteInsights returns null when the insights are 49h older than the newest snapshot', () => {
  const history = [
    snap(dayIso(4, 13), 1, 1, { route_insights: null }),
    snap(dayIso(2, 12), 1, 1, { route_insights: insights }),
  ];
  assert.equal(latestRouteInsights(history, { trackFlights: true }), null);
});

test('latestRouteInsights still returns insights exactly 48h older than the newest snapshot', () => {
  const history = [
    snap(dayIso(4, 12), 1, 1, { route_insights: null }),
    snap(dayIso(2, 12), 1, 1, { route_insights: insights }),
  ];
  assert.equal(latestRouteInsights(history, { trackFlights: true }), insights);
});

test('latestRouteInsights returns null for empty history and when no snapshot has insights', () => {
  assert.equal(latestRouteInsights([], { trackFlights: true }), null);
  assert.equal(latestRouteInsights([snap(dayIso(1), 1, 1)], { trackFlights: true }), null);
});

test('latestRouteInsights is null once flights are not tracked (bought, or never tracked)', () => {
  const history = [snap(dayIso(1), 1, 1, { route_insights: insights })];
  assert.equal(latestRouteInsights(history, { trackFlights: false }), null);
});

const labels = { flightLabel: 'Delta 9:00', hotelLabel: 'Hotel Lumen' };

test('pairLabels names both sides on a flight + hotel trip', () => {
  assert.deepEqual(pairLabels({ trackFlights: true, trackHotels: true, ...labels }), labels);
});

test('pairLabels hides the hotel on a flight-only trip', () => {
  assert.deepEqual(pairLabels({ trackFlights: true, trackHotels: false, ...labels }), {
    flightLabel: 'Delta 9:00',
    hotelLabel: null,
  });
});

test('pairLabels hides the flight on a hotel-only trip', () => {
  assert.deepEqual(pairLabels({ trackFlights: false, trackHotels: true, ...labels }), {
    flightLabel: null,
    hotelLabel: 'Hotel Lumen',
  });
});

test('pairLabels falls back to generic names when nothing is selected', () => {
  assert.deepEqual(pairLabels({ trackFlights: true, trackHotels: true }), {
    flightLabel: 'Your flight',
    hotelLabel: 'Your hotel',
  });
  assert.deepEqual(pairLabels({ trackFlights: false, trackHotels: true }), {
    flightLabel: null,
    hotelLabel: 'Your hotel',
  });
});

test("formatLocalShortDate shows a moment in the viewer's day", () => {
  assert.equal(formatLocalShortDate('2026-12-14T01:20:00Z', 'America/Los_Angeles'), 'Dec 13');
  assert.equal(formatLocalShortDate(new Date(2026, 11, 13, 23, 59).toISOString()), 'Dec 13');
  assert.equal(formatLocalShortDate('not-a-date'), '—');
  assert.equal(formatLocalShortDate(null), '—');
});

test('formatShortDate formats dates and timestamps, and rejects junk', () => {
  assert.equal(formatShortDate('2026-01-15'), 'Jan 15');
  assert.equal(formatShortDate('2026-12-09T08:30:00Z'), 'Dec 9');
  assert.equal(formatShortDate('nope'), '—');
  assert.equal(formatShortDate('2026-13-01'), '—');
  assert.equal(formatShortDate('2026-02-45'), '—');
  assert.equal(formatShortDate('2026-02-30'), '—');
  assert.equal(formatShortDate('2028-02-29'), 'Feb 29');
});

// pairTrend: newest-first like the API; the pick is flight 1000 + 'Hotel Test'.
const otherHotel = { name: 'Cheaper Inn', price: '100' } as unknown as HotelOffer;

test('pairTrend compares the pick in the newest check with the check before', () => {
  const down = [snap(dayIso(2), 1000, 560), snap(dayIso(1), 1000, 600)];
  assert.deepEqual(pairTrend(down, both()), { percent: '-2.5%', down: true });
  const up = [snap(dayIso(2), 1000, 640), snap(dayIso(1), 1000, 600)];
  assert.deepEqual(pairTrend(up, both()), { percent: '+2.5%', down: false });
});

test('pairTrend reads the two newest checks whatever order the history arrives in', () => {
  const oldestFirst = [snap(dayIso(1), 1000, 600), snap(dayIso(2), 1000, 560)];
  assert.deepEqual(pairTrend(oldestFirst, both()), { percent: '-2.5%', down: true });
});

test('pairTrend follows the pick, not the cheapest pair', () => {
  const history = [
    snap(dayIso(2), 1000, 600, { hotel_offers: [hotelOffer(600), otherHotel] }),
    snap(dayIso(1), 1000, 600),
  ];
  assert.equal(pairTrend(history, both()), null);
});

test('pairTrend shows nothing when a tracked side of the pick is missing from either check', () => {
  assert.equal(pairTrend([snap(dayIso(2), 1000, null), snap(dayIso(1), 1000, 600)], both()), null);
  assert.equal(pairTrend([snap(dayIso(2), 1000, 600), snap(dayIso(1), null, 600)], both()), null);
});

test('pairTrend shows nothing with fewer than two checks or a change that rounds to 0.0%', () => {
  assert.equal(pairTrend([snap(dayIso(1), 1000, 600)], both()), null);
  assert.equal(pairTrend([snap(dayIso(2), 1000, 600.4), snap(dayIso(1), 1000, 600)], both()), null);
});

test('pairTrend prices only the tracked side of a flight-only trip', () => {
  const flightOnly = { ...both(), trackHotels: false };
  const history = [snap(dayIso(2), 975, null), snap(dayIso(1), 1000, null)];
  assert.deepEqual(pairTrend(history, flightOnly), { percent: '-2.5%', down: true });
});

const keyed = (n: number, key: string | null, flight: number, hotel = 500) =>
  snap(dayIso(n), null, hotel, { flight_price: String(flight), flight_basis_key: key } as Partial<PriceSnapshot>);

test('with a flight basis key the trend compares checks of the series only', () => {
  const input = { selectedFlightKey: null, trackFlights: true, trackHotels: true, flightBasisKey: 'k2' };
  assert.deepEqual(pairTrend([keyed(5, 'k2', 1000), keyed(6, 'k2', 900)], input), { percent: '-6.7%', down: true });
  assert.equal(pairTrend([keyed(5, 'k1', 1000), keyed(6, 'k2', 900)], input), null);
});
