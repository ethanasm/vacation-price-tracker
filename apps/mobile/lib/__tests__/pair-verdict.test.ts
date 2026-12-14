import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePairVerdict,
  formatLocalShortDate,
  formatShortDate,
  latestRouteInsights,
  pairLabels,
  pairTrend,
  routeLevelWord,
  type VerdictInput,
  verdictCopy,
} from '../pair-verdict';
import {
  flightStableKey,
  hotelStableKey,
  type FlightOffer,
  type HotelOffer,
  type PriceSnapshot,
} from '../aurora';
import type { components } from '../api/types';

type RouteInsights = components['schemas']['RouteInsights'];

const HOUR = 3600_000;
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
const HOTEL_KEY = hotelStableKey(hotelOffer(0));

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
    hotel_price: null,
    total_price: null,
    flight_offers: flight === null ? [] : [flightOffer(flight)],
    hotel_offers: hotel === null ? [] : [hotelOffer(hotel)],
    ...extra,
  } as PriceSnapshot;
}

/** One snapshot per day (days 1..n); pair price = flight 1000 + hotel remainder. */
const pairDays = (pairs: number[]): PriceSnapshot[] =>
  pairs.map((p, i) => snap(dayIso(i + 1), 1000, p - 1000));

const NOW = new Date('2026-07-20T12:00:00Z');
const both = (now: Date = NOW): VerdictInput => ({
  selectedFlightKey: FLIGHT_KEY,
  selectedHotelKey: HOTEL_KEY,
  trackFlights: true,
  trackHotels: true,
  now,
});

const cases: { name: string; pairs: number[]; expected: Record<string, unknown> }[] = [
  { name: 'learning under 5 days', pairs: [1400, 1380, 1349, 1390], expected: { state: 'learning', countedDays: 4 } },
  {
    name: 'near low',
    pairs: [1400, 1380, 1349, 1390, 1371],
    expected: { state: 'near_low', current: 1371, low: 1349, high: 1400, aboveLow: 22 },
  },
  { name: 'lowest', pairs: [1400, 1390, 1380, 1370, 1349], expected: { state: 'lowest', daysTracked: 5 } },
  { name: 'above', pairs: [1349, 1360, 1380, 1400, 1450], expected: { state: 'above', aboveLow: 101 } },
  { name: 'floor: within $25 of a $500 low', pairs: [500, 530, 540, 560, 524], expected: { state: 'near_low' } },
  { name: 'floor: beyond $25 of a $500 low', pairs: [500, 530, 540, 560, 526], expected: { state: 'above' } },
  {
    name: 'pct: exactly 3% above a $1000 low is near low',
    pairs: [1000, 1100, 1100, 1100, 1030],
    expected: { state: 'near_low', aboveLow: 30 },
  },
  {
    name: 'pct: just over 3% above a $1000 low is above',
    pairs: [1000, 1100, 1100, 1100, 1031],
    expected: { state: 'above', aboveLow: 31 },
  },
];

const dayCases: { name: string; createdAts: string[]; expected: Record<string, unknown> }[] = [
  {
    // Local clock parts: the viewer's days, whatever zone the tests run in.
    name: "buckets by the viewer's calendar day, not by 24h windows",
    createdAts: [new Date(2026, 11, 1, 23, 30).toISOString(), new Date(2026, 11, 2, 0, 30).toISOString()],
    expected: { countedDays: 2, firstDay: '2026-12-01', daysTracked: 2 },
  },
  {
    name: 'gapped history: daysTracked is calendar-inclusive',
    createdAts: ['2026-12-01T12:00:00Z', '2026-12-02T12:00:00Z', '2026-12-06T12:00:00Z'],
    expected: { countedDays: 3, daysTracked: 6 },
  },
];

function assertMatches(actual: object, expected: Record<string, unknown>) {
  for (const [k, v] of Object.entries(expected)) {
    assert.deepEqual((actual as Record<string, unknown>)[k], v, k);
  }
}

for (const { name, createdAts, expected } of dayCases) {
  test(`computePairVerdict states: ${name}`, () => {
    const history = createdAts.map((at) => snap(at, 200, 100));
    assertMatches(computePairVerdict(history, both()), expected);
  });
}

for (const { name, pairs, expected } of cases) {
  test(`computePairVerdict states: ${name}`, () => {
    assertMatches(computePairVerdict(pairDays(pairs), both()), expected);
  });
}

test('does not count a day where the hotel is missing', () => {
  const history = pairDays([1400, 1380, 1349, 1390, 1371]);
  history[2] = snap(dayIso(3), 1000, null);
  const v = computePairVerdict(history, both());
  assert.equal(v.countedDays, 4);
  assert.equal(v.state, 'learning');
});

test("counts days in the viewer's zone, not UTC", () => {
  // Local clock parts: one local day in any zone, two UTC days anywhere off UTC.
  const early = new Date(2026, 11, 13, 0, 1).toISOString();
  const late = new Date(2026, 11, 13, 23, 59).toISOString();
  const v = computePairVerdict([snap(late, 1000, 300), snap(early, 1000, 320)], both(new Date(2026, 11, 14, 8)));
  assert.equal(v.countedDays, 1);
  assert.equal(v.firstDay, '2026-12-13');
  assert.equal(v.daysTracked, 1);
});

test('uses the cheaper of two same-day snapshots and counts the day once', () => {
  const history = [snap(dayIso(1, 9), 200, 100), snap(dayIso(1, 18), 180, 100)];
  const v = computePairVerdict(history, both());
  assert.equal(v.countedDays, 1);
  assert.equal(v.current, 280);
});

test("judges the latest check, not the day's cheapest quote", () => {
  const history = [snap(dayIso(1, 8), 180, 100), snap(dayIso(1, 15), 200, 100)];
  const v = computePairVerdict(history, both());
  assert.equal(v.current, 300);
  assert.equal(v.low, 280);
  assert.equal(v.aboveLow, 20);
});

test('judges the newest check that priced the pair when the newest check lacks a tracked side', () => {
  const history = [snap(dayIso(1, 8), 180, 100), snap(dayIso(1, 15), 200, null)];
  const v = computePairVerdict(history, both());
  assert.equal(v.current, 280);
  assert.equal(v.low, 280);
});

test('does not mix a newer flight-only check into current', () => {
  // Trip detail reads both offers from the 08:00 check (offerSnapshot), so the
  // hero is $680; current must not add the 14:00 flight to the 08:00 hotel.
  const history = [snap(dayIso(1, 8), 142, 538), snap(dayIso(1, 14), 120, null)];
  const v = computePairVerdict(history, both());
  assert.equal(v.current, 680);
});

test('tracks flights alone and hotels alone', () => {
  const history = [snap(dayIso(1), 200, null), snap(dayIso(2), 190, null), snap(dayIso(3), null, 90)];
  const flightOnly = computePairVerdict(history, { ...both(), trackHotels: false });
  assert.equal(flightOnly.countedDays, 2);
  assert.equal(flightOnly.current, 190);
  const hotelOnly = computePairVerdict(history, { ...both(), trackFlights: false });
  assert.equal(hotelOnly.countedDays, 1);
  assert.equal(hotelOnly.current, 90);
});

test('is learning with no data when a tracked selection is missing', () => {
  const v = computePairVerdict(pairDays([1, 2, 3, 4, 5]), { ...both(), selectedHotelKey: null });
  assertMatches(v, { state: 'learning', countedDays: 0, current: null, firstDay: null });
});

test('is learning with no data and not stale for empty history', () => {
  const v = computePairVerdict([], both());
  assertMatches(v, { state: 'learning', countedDays: 0, lastCheckedAt: null, stale: false });
});

test('flags stale after 36h', () => {
  const history = pairDays([1400, 1380]);
  const newest = Date.parse(dayIso(2));
  assert.equal(computePairVerdict(history, both(new Date(newest + 37 * HOUR))).stale, true);
  const fresh = computePairVerdict(history, both(new Date(newest + 35 * HOUR)));
  assert.equal(fresh.stale, false);
  assert.equal(fresh.lastCheckedAt, dayIso(2));
});

test('is not stale at exactly 36h (rule is more than 36h)', () => {
  const history = pairDays([1400]);
  const newest = Date.parse(dayIso(1));
  assert.equal(computePairVerdict(history, both(new Date(newest + 36 * HOUR))).stale, false);
  assert.equal(computePairVerdict(history, both(new Date(newest + 36 * HOUR + 1))).stale, true);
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

for (const [level, code, word] of [
  ['low', 1, 'low'],
  ['typical', 3, 'typical'],
  ['typical', 4, 'typical'],
  [null, 4, null],
  [null, 1, null],
  ['high', 5, null],
  [undefined, undefined, null],
] as const) {
  test(`routeLevelWord: price_level ${level} (code ${code}) -> ${word}`, () => {
    assert.equal(
      routeLevelWord({ price_level: level, price_level_code: code } as RouteInsights),
      word,
    );
  });
}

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
  const flightOnly = { ...both(), selectedHotelKey: null, trackHotels: false };
  const history = [snap(dayIso(2), 975, null), snap(dayIso(1), 1000, null)];
  assert.deepEqual(pairTrend(history, flightOnly), { percent: '-2.5%', down: true });
});

test('verdictCopy keeps the pair copy when both sides are tracked', () => {
  const copy = verdictCopy({ trackFlights: true, trackHotels: true });
  assert.equal(copy.waiting, 'Waiting for the first full check of this pair.');
  assert.equal(copy.tracking(1), 'Tracking this pair for 1 day.');
  assert.equal(copy.tracking(3), 'Tracking this pair for 3 days.');
  assert.equal(copy.goodTime, 'A good time to book this pair.');
  assert.equal(copy.range, 'Pair range from your tracking');
  assert.equal(copy.label, 'Pair price verdict');
});

test('verdictCopy names the hotel when only the hotel is left (flights bought or never tracked)', () => {
  const copy = verdictCopy({ trackFlights: false, trackHotels: true });
  assert.equal(copy.waiting, 'Waiting for the first full check of this hotel.');
  assert.equal(copy.tracking(1), 'Tracking this hotel for 1 day.');
  assert.equal(copy.tracking(4), 'Tracking this hotel for 4 days.');
  assert.equal(copy.goodTime, 'A good time to book this hotel.');
  assert.equal(copy.range, 'Hotel range from your tracking');
  assert.equal(copy.label, 'Hotel price verdict');
});

test('verdictCopy names the flights when only flights are left', () => {
  const copy = verdictCopy({ trackFlights: true, trackHotels: false });
  assert.equal(copy.waiting, 'Waiting for the first full check of these flights.');
  assert.equal(copy.tracking(2), 'Tracking these flights for 2 days.');
  assert.equal(copy.goodTime, 'A good time to book these flights.');
  assert.equal(copy.range, 'Flight range from your tracking');
  assert.equal(copy.label, 'Flight price verdict');
});

test('verdictCopy falls back to the pair copy when nothing is tracked', () => {
  assert.equal(verdictCopy({ trackFlights: false, trackHotels: false }).goodTime, 'A good time to book this pair.');
});

const keyed = (n: number, key: string | null, flight: number, hotel = 500) =>
  snap(dayIso(n), null, hotel, { flight_price: String(flight), flight_basis_key: key } as Partial<PriceSnapshot>);

test('with a flight basis key the verdict reads flight_price of the current series only', () => {
  const history = [1, 2, 3, 4, 5].map((d) => keyed(d, 'k1', 600)).concat([6, 7].map((d) => keyed(d, 'k2', 900)));
  const verdict = computePairVerdict(history, {
    selectedFlightKey: FLIGHT_KEY,
    selectedHotelKey: HOTEL_KEY,
    trackFlights: true,
    trackHotels: true,
    now: new Date(dayIso(7, 13)),
    flightBasisKey: 'k2',
  });
  assert.equal(verdict.countedDays, 2);
  assert.equal(verdict.current, 1400);
  assert.equal(verdict.state, 'learning');
});

test('with a flight basis key the trend compares checks of the series only', () => {
  const input = { selectedFlightKey: null, selectedHotelKey: HOTEL_KEY, trackFlights: true, trackHotels: true, flightBasisKey: 'k2' };
  assert.deepEqual(pairTrend([keyed(5, 'k2', 1000), keyed(6, 'k2', 900)], input), { percent: '-6.7%', down: true });
  assert.equal(pairTrend([keyed(5, 'k1', 1000), keyed(6, 'k2', 900)], input), null);
});
