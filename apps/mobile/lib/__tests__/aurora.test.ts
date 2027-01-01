import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIRLINE_NAMES, airlineLogoUrl } from '../airlines';
import {
  airlineChip,
  stopsBadge,
  layoverLabel,
  multiCarrierSubtitle,
  parsePrice,
  formatMoneyString,
  isRefreshStale,
  STALE_REFRESH_MS,
  hotelPerNight,
  initialSelection,
  selectReducer,
  computeTripTotal,
  buildChartSeries,
  PROVIDER_META,
  flightSummaryLine,
  connectionAirport,
  offerStopsBadge,
  returnSummaryLine,
  displayLegs,
  clockLabel,
  makeIdempotencyKey,
  isAwaitingInitialFetch,
  initialFetchPollBudgetMs,
  INITIAL_FETCH_POLL_MIN_MS,
  INITIAL_FETCH_WINDOW_MS,
  flightStableKey,
  hotelStableKey,
  flightDisplayLabel,
  segmentMetaLabel,
  durationLabel,
  fittedTicks,
  routeHistoryPoints,
  viewSeriesKeys,
  routeBand,
  mergeRouteHistory,
  availableChartViews,
  fittedDomain,
  type ChartPoint,
  type FlightSegment,
  type Selection,
  type FlightOffer,
  type HotelOffer,
} from '../aurora';

// --- Fixture matching the handoff + the three verified totals ---
const flights = [
  { id: 'f-as', airline_code: 'AS', airline_name: 'Alaska', price: '177.00', stops: 0,
    departure_time: '2025-08-22T07:05:00', arrival_time: '2025-08-22T09:00:00',
    itineraries: [{ direction: 'outbound', stops: 0, segments: [
      { carrier_code: 'AS', flight_number: '120', departure_airport: 'SFO', arrival_airport: 'RDM', departure_time: '2025-08-22T07:05:00', arrival_time: '2025-08-22T09:00:00' }] }] },
  { id: 'f-ua', airline_code: 'UA', airline_name: 'United', price: '142.00', stops: 1,
    itineraries: [{ direction: 'outbound', stops: 1, segments: [
      { carrier_code: 'UA', flight_number: '508', departure_airport: 'SFO', arrival_airport: 'DEN', departure_time: '2025-08-22T06:00:00', arrival_time: '2025-08-22T09:30:00', duration_minutes: 150 },
      { carrier_code: 'AS', flight_number: '2201', departure_airport: 'DEN', arrival_airport: 'RDM', departure_time: '2025-08-22T10:40:00', arrival_time: '2025-08-22T12:10:00' }] }] },
  { id: 'f-dl', airline_code: 'DL', airline_name: 'Delta', price: '142.00', stops: 0,
    itineraries: [{ direction: 'outbound', stops: 0, segments: [
      { carrier_code: 'DL', flight_number: '900', departure_airport: 'SFO', arrival_airport: 'RDM', departure_time: '2025-08-22T08:00:00', arrival_time: '2025-08-22T10:00:00' }] }] },
] as never[];

test('airlineChip uses the carrier code as the monogram', () => {
  assert.equal(airlineChip('as').label, 'AS');
  assert.equal(airlineChip('UA').label, 'UA');
  assert.equal(airlineChip('B6X').label, 'B6');
  assert.equal(airlineChip(null).label, '··');
});

test('stopsBadge renders NON-STOP green vs 1 STOP amber with via airport', () => {
  assert.deepEqual(stopsBadge(0), { tone: 'nonstop', label: 'NON-STOP' });
  assert.deepEqual(stopsBadge(1, 'DEN'), { tone: 'stop', label: '1 STOP · DEN' });
  assert.equal(stopsBadge(2, 'DEN').label, '2 STOPS · DEN');
});

test('layoverLabel + multiCarrierSubtitle compose the amber pill + subtitle', () => {
  assert.equal(layoverLabel(70, 'Denver', 'DEN'), '1h 10m layover in Denver (DEN)');
  assert.equal(multiCarrierSubtitle(['United', 'Alaska']), 'Operated by United & Alaska');
  assert.equal(multiCarrierSubtitle(['United']), null);
  assert.equal(multiCarrierSubtitle([]), null);
});

test('price parsing + formatting', () => {
  assert.equal(parsePrice('177.00'), 177);
  assert.equal(parsePrice(null), null);
  assert.equal(formatMoneyString('177.00'), '$177');
  assert.equal(formatMoneyString('1838'), '$1,838');
  assert.equal(hotelPerNight(612, 4), 153);
});

test('initialSelection pre-selects the cheapest flight', () => {
  const sel = initialSelection(flights);
  // Cheapest flight is a tie at 142 (UA, DL) — the first cheapest wins: UA.
  assert.equal(sel.selectedFlightId, 'f-ua');
  assert.equal(sel.expandedFlightId, null);
  assert.equal(sel.expandedHotelId, null);
});

test('selectReducer: selecting expands; re-tapping selected collapses but stays selected; one-expanded-at-a-time', () => {
  let s: Selection = { selectedFlightId: null, expandedFlightId: null, expandedHotelId: null };
  s = selectReducer(s, { kind: 'flight', id: 'f-as' });
  assert.equal(s.selectedFlightId, 'f-as');
  assert.equal(s.expandedFlightId, 'f-as');     // selecting also expands
  s = selectReducer(s, { kind: 'flight', id: 'f-ua' });
  assert.equal(s.selectedFlightId, 'f-ua');
  assert.equal(s.expandedFlightId, 'f-ua');     // only one expanded
  s = selectReducer(s, { kind: 'flight', id: 'f-ua' });
  assert.equal(s.selectedFlightId, 'f-ua');     // still selected
  assert.equal(s.expandedFlightId, null);       // re-tap collapses
  // hotels are independent of flights
  s = selectReducer(s, { kind: 'hotel', id: 'h-river' });
  assert.equal(s.expandedHotelId, 'h-river');
  assert.equal(selectReducer(s, { kind: 'hotel', id: 'h-river' }).expandedHotelId, null);
  assert.equal(s.selectedFlightId, 'f-ua');     // flight untouched
});

test('computeTripTotal adds the flight and the hotel stay total (total = flightPrice + hotel.price)', () => {
  const asF = (flights as FlightOffer[]).find((f) => f.id === 'f-as')!;
  const uaF = (flights as FlightOffer[]).find((f) => f.id === 'f-ua')!;
  const dlF = (flights as FlightOffer[]).find((f) => f.id === 'f-dl')!;
  // A hotel offer's price is the whole stay (every night, taxes included), the
  // same basis as the price history and the pair verdict: no nights multiplier.
  const river = { id: 'h-river', name: 'Riverhouse', price: '612' } as HotelOffer;
  const eviva = { id: 'h-eviva', name: 'Eviva', price: '538' } as HotelOffer;
  assert.equal(computeTripTotal(asF, river), 789); // 177 + 612
  assert.equal(computeTripTotal(uaF, river), 754); // 142 + 612
  assert.equal(computeTripTotal(dlF, eviva), 680); // 142 + 538
});

test('flightSummaryLine builds a departure→arrival + stop count label', () => {
  const nonstop = (flights as FlightOffer[])[0]; // f-as: SFO→RDM nonstop
  assert.equal(flightSummaryLine(nonstop), '7:05a SFO → 9:00a RDM · nonstop');
  const oneStop = (flights as FlightOffer[])[1]; // f-ua: 1 stop
  assert.ok(flightSummaryLine(oneStop).includes('1 stop'));
});

test('returnSummaryLine summarizes the return itinerary, or null for one-way', () => {
  // One-way offers (no itineraries[1]) return null.
  assert.equal(returnSummaryLine((flights as FlightOffer[])[0]), null);

  const roundTrip = {
    id: 'f-rt',
    airline_code: 'AS',
    airline_name: 'Alaska',
    price: '185.00',
    stops: 0,
    itineraries: [
      { direction: 'outbound', stops: 0, segments: [
        { carrier_code: 'AS', flight_number: '3361', departure_airport: 'SFO', arrival_airport: 'RDM', departure_time: '2025-08-22T16:28:00', arrival_time: '2025-08-22T18:07:00' }] },
      { direction: 'return', stops: 0, segments: [
        { carrier_code: 'AS', flight_number: '3360', departure_airport: 'RDM', arrival_airport: 'SFO', departure_time: '2025-08-26T18:47:00', arrival_time: '2025-08-26T20:33:00' }] },
    ],
  } as unknown as FlightOffer;
  assert.equal(returnSummaryLine(roundTrip), '6:47p RDM → 8:33p SFO · nonstop');

  // A connecting return leg reports its stop count from the itinerary, not the offer.
  const connectingReturn = {
    id: 'f-rt2',
    price: '200.00',
    stops: 0,
    itineraries: [
      { direction: 'outbound', stops: 0, segments: [
        { carrier_code: 'UA', flight_number: '1', departure_airport: 'SFO', arrival_airport: 'RDM', departure_time: '2025-08-22T08:00:00', arrival_time: '2025-08-22T10:00:00' }] },
      { direction: 'return', stops: 1, segments: [
        { carrier_code: 'UA', flight_number: '2', departure_airport: 'RDM', arrival_airport: 'DEN', departure_time: '2025-08-26T11:00:00', arrival_time: '2025-08-26T13:00:00' },
        { carrier_code: 'UA', flight_number: '3', departure_airport: 'DEN', arrival_airport: 'SFO', departure_time: '2025-08-26T14:00:00', arrival_time: '2025-08-26T16:00:00' }] },
    ],
  } as unknown as FlightOffer;
  assert.equal(returnSummaryLine(connectingReturn), '11:00a RDM → 4:00p SFO · 1 stop');
});

test('displayLegs labels legs by original position and skips empty ones', () => {
  // One-way: a single OUTBOUND leg, stops/duration carried through.
  const oneWay = displayLegs((flights as FlightOffer[])[1]); // f-ua: 1 stop, 2 segments
  assert.equal(oneWay.length, 1);
  assert.equal(oneWay[0].label, 'OUTBOUND');
  assert.equal(oneWay[0].stops, 1);
  assert.equal(oneWay[0].segments.length, 2);

  // Round trip: outbound then return, labeled positionally.
  const roundTrip = {
    id: 'f-rt',
    price: '185.00',
    stops: 0,
    itineraries: [
      { direction: 'outbound', stops: 0, total_duration_minutes: 99, segments: [
        { carrier_code: 'AS', flight_number: '3361', departure_airport: 'SFO', arrival_airport: 'RDM', departure_time: '2025-08-22T16:28:00', arrival_time: '2025-08-22T18:07:00' }] },
      { direction: 'return', stops: 0, segments: [
        { carrier_code: 'AS', flight_number: '3360', departure_airport: 'RDM', arrival_airport: 'SFO', departure_time: '2025-08-26T18:47:00', arrival_time: '2025-08-26T20:33:00' }] },
    ],
  } as unknown as FlightOffer;
  const rt = displayLegs(roundTrip);
  assert.deepEqual(rt.map((l) => l.label), ['OUTBOUND', 'RETURN']);
  assert.equal(rt[0].totalMinutes, 99);
  assert.equal(rt[1].totalMinutes, null);

  // An empty outbound leg is dropped WITHOUT relabeling the return as outbound.
  const emptyOutbound = {
    id: 'f-eo',
    price: '150.00',
    stops: 0,
    itineraries: [
      { direction: 'outbound', stops: 0, segments: [] },
      { direction: 'return', stops: 0, segments: [
        { carrier_code: 'AS', flight_number: '9', departure_airport: 'RDM', arrival_airport: 'SFO', departure_time: '2025-08-26T18:47:00', arrival_time: '2025-08-26T20:33:00' }] },
    ],
  } as unknown as FlightOffer;
  const eo = displayLegs(emptyOutbound);
  assert.equal(eo.length, 1);
  assert.equal(eo[0].label, 'RETURN');

  // No itineraries → no legs.
  assert.deepEqual(displayLegs({ id: 'x', price: '1', stops: 0 } as unknown as FlightOffer), []);
});

test('clockLabel handles noon, midnight, and empty input', () => {
  assert.equal(clockLabel('2025-08-22T00:00:00'), '12:00a');
  assert.equal(clockLabel('2025-08-22T12:00:00'), '12:00p');
  assert.equal(clockLabel(null), '');
  assert.equal(clockLabel(''), '');
});

test('multiCarrierSubtitle handles 3+ carriers', () => {
  assert.equal(
    multiCarrierSubtitle(['United', 'Alaska', 'Delta']),
    'Operated by United, Alaska & Delta',
  );
});

test('hotelPerNight edge: zero nights returns total', () => {
  assert.equal(hotelPerNight(600, 0), 600);
});

test('computeTripTotal handles null flight or hotel', () => {
  const hotel = { id: 'h-x', name: 'X', price: '100.00' } as HotelOffer;
  assert.equal(computeTripTotal(null, hotel), 100);
  assert.equal(computeTripTotal(null, null), 0);
});

test('buildChartSeries appends a Now point at the current total and labels it', () => {
  // Midday UTC: the same calendar day in the zones the tests run in.
  const history = [
    { created_at: '2025-08-01T12:00:00Z', flight_price: '200', hotel_price: '650' },
    { created_at: '2025-08-10T12:00:00Z', flight_price: '180', hotel_price: '620' },
  ] as never[];
  const { points, nowLabel } = buildChartSeries(history, 789, 612);
  assert.equal(points[points.length - 1].total, 789);
  assert.equal(points[points.length - 1].hotel, 612);
  assert.equal(nowLabel, 'Now $789');
  // point labels are parsed to "Aug 1" and "Aug 10"
  assert.equal(points[0].label, 'Aug 1');
  assert.equal(points[1].label, 'Aug 10');
});

test("buildChartSeries holds today's place while a pick is checked, unless today already has its price", () => {
  const history = [{ created_at: '2025-08-10T12:00:00Z', flight_price: '180', hotel_price: null }] as never[];
  const last = (today: string, checking: boolean) =>
    buildChartSeries(history, 180, null, { today, checking, nowSelectedFlight: 180 }).points.at(-1);
  assert.equal(last('2025-08-11', true)?.empty, true);
  assert.equal(last('2025-08-11', false)?.empty, undefined);
  assert.equal(last('2025-08-10', true)?.empty, undefined);
});

test("buildChartSeries keeps the last pick's price off the new flights' line and scale", () => {
  const history = [{ created_at: '2025-08-10T12:00:00Z', flight_price: '3369', hotel_price: null }] as never[];
  const build = (today: string) =>
    buildChartSeries(history, 3156, null, { today, checking: true, nowIsLastPicks: true, nowSelectedFlight: 3156, view: 'flight' });
  const waiting = build('2025-08-11');
  assert.equal(waiting.nowLabel, null);
  assert.deepEqual(waiting.points.map((p) => p.empty ?? false), [false, true]);
  const domain = fittedDomain(waiting.points, ['minFlight']);
  assert.ok(domain && domain[0] > 3156);
  // An earlier check today found these flights: that is the line's end.
  assert.deepEqual(build('2025-08-10').points.map((p) => p.day), ['2025-08-10']);
});

test("buildChartSeries buckets a check by the viewer's day, not the UTC day", () => {
  // Local clock parts, so this holds in any zone. Pinned to America/Los_Angeles
  // the late check is stored on the next UTC day (07:59Z Dec 14), the old bug.
  const history = [
    { created_at: new Date(2026, 11, 13, 23, 59).toISOString(), flight_price: '300', hotel_price: null },
    { created_at: new Date(2026, 11, 13, 0, 1).toISOString(), flight_price: '320', hotel_price: null },
  ] as never[];
  const { points } = buildChartSeries(history, 300, 0);
  assert.equal(points.length, 2); // one day + Now
  assert.equal(points[0].label, 'Dec 13');
  assert.equal(points[0].total, 300);
});

test('buildChartSeries deduplicates same-day snapshots, keeping the cheapest', () => {
  const history = [
    { created_at: '2025-08-01T09:00:00Z', flight_price: '200', hotel_price: '650' },
    { created_at: '2025-08-01T12:00:00Z', flight_price: '150', hotel_price: '600' }, // cheaper
  ] as never[];
  const { points } = buildChartSeries(history, 700, 500);
  // one historical point (Aug 1, cheapest total 750) + Now
  assert.equal(points.length, 2);
  assert.equal(points[0].total, 750);
});

test('buildChartSeries carries the plotted snapshot provider onto each day point', () => {
  const history = [
    { created_at: '2025-08-01T00:00:00Z', flight_price: '200', hotel_price: '650', provider: 'kiwi' },
    { created_at: '2025-08-10T00:00:00Z', flight_price: '180', hotel_price: '620', provider: 'fast_flights' },
    // Legacy snapshot predating the provider marker.
    { created_at: '2025-08-12T00:00:00Z', flight_price: '190', hotel_price: '630' },
  ] as never[];
  const { points } = buildChartSeries(history, 789, 612);
  assert.equal(points[0].provider, 'kiwi');
  assert.equal(points[1].provider, 'fast_flights');
  assert.equal(points[2].provider, null);
  // The synthetic Now point is not a snapshot — no provider marker.
  assert.equal(points[points.length - 1].provider, undefined);
});

test('buildChartSeries provider follows the day-cheapest snapshot', () => {
  const history = [
    { created_at: '2025-08-01T09:00:00Z', flight_price: '200', hotel_price: '650', provider: 'skiplagged' },
    { created_at: '2025-08-01T12:00:00Z', flight_price: '150', hotel_price: '600', provider: 'fast_flights' },
  ] as never[];
  const { points } = buildChartSeries(history, 700, 500);
  assert.equal(points[0].total, 750);
  assert.equal(points[0].provider, 'fast_flights');
});

test('PROVIDER_META names each known provider for the scrub popup', () => {
  assert.equal(PROVIDER_META.skiplagged.label, 'Skiplagged');
  assert.equal(PROVIDER_META.kiwi.label, 'Kiwi');
  assert.equal(PROVIDER_META.fast_flights.label, 'Fast Flights');
});

test('buildChartSeries skips snapshots without a created_at date', () => {
  const history = [
    { created_at: '', flight_price: '200', hotel_price: '650' }, // skipped
    { created_at: '2025-08-05T00:00:00Z', flight_price: '180', hotel_price: '620' },
  ] as never[];
  const { points } = buildChartSeries(history, 789, 612);
  // only 1 historical point + Now
  assert.equal(points.length, 2);
});

test('makeIdempotencyKey returns a non-empty string and two calls differ (default crypto branch)', () => {
  const a = makeIdempotencyKey();
  const b = makeIdempotencyKey();
  assert.equal(typeof a, 'string');
  assert.ok(a.length > 0);
  assert.notEqual(a, b);
});

test('makeIdempotencyKey uses the injected rand (fallback branch) and stays unique', () => {
  let n = 0;
  const rand = (): string => `r${(n += 1)}`;
  const a = makeIdempotencyKey(rand);
  const b = makeIdempotencyKey(rand);
  assert.equal(a, 'r1');
  assert.equal(b, 'r2');
  assert.notEqual(a, b);
  assert.ok(a.length > 0);
});

test('makeIdempotencyKey falls back to timestamp+random when crypto is absent', () => {
  // `crypto` is a getter-only global in Node, so swap its descriptor (save + restore).
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    // (1) crypto entirely absent -> timestamp fallback
    Object.defineProperty(globalThis, 'crypto', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    const a = makeIdempotencyKey();
    const b = makeIdempotencyKey();
    assert.equal(typeof a, 'string');
    assert.ok(a.length > 0);
    assert.notEqual(a, b);

    // (2) crypto present but randomUUID is not a function -> still timestamp fallback
    Object.defineProperty(globalThis, 'crypto', {
      value: {},
      configurable: true,
      writable: true,
    });
    const c = makeIdempotencyKey();
    assert.equal(typeof c, 'string');
    assert.ok(c.length > 0);
  } finally {
    if (saved) Object.defineProperty(globalThis, 'crypto', saved);
  }
});

// --- stable keys / display label (mirror the web app's helpers) ---

const roundTrip = {
  id: 'rt-1',
  airline_code: 'UA',
  price: '262.00',
  stops: 0,
  itineraries: [
    { direction: 'outbound', stops: 0, segments: [
      { carrier_code: 'UA', flight_number: 'UA670', departure_airport: 'SFO', arrival_airport: 'RDM', departure_time: '2026-08-22T16:45:00' }] },
    { direction: 'return', stops: 0, segments: [
      { carrier_code: 'UA', flight_number: 'UA702', departure_airport: 'RDM', arrival_airport: 'SFO', departure_time: '2026-08-26T06:00:00' }] },
  ],
} as unknown as FlightOffer;

test('flightStableKey builds a segment-based key across both legs', () => {
  assert.equal(
    flightStableKey(roundTrip),
    'UA-UA670|SFO-RDM|2026-08-22+UA-UA702|RDM-SFO|2026-08-26',
  );
});

test('flightStableKey falls back to flat fields, then to the id', () => {
  const flat = {
    id: 'flat-1', airline_code: 'AS', flight_number: 'AS3361',
    departure_time: '2026-08-22T16:28:00', itineraries: [],
  } as unknown as FlightOffer;
  assert.equal(flightStableKey(flat), 'AS-AS3361|2026-08-22');
  const bare = { id: 'bare-1', itineraries: [] } as unknown as FlightOffer;
  assert.equal(flightStableKey(bare), 'bare-1');
});

test('hotelStableKey normalizes the hotel name', () => {
  assert.equal(hotelStableKey({ id: 'h', name: '  The   Riverhouse ' } as HotelOffer), 'the riverhouse');
});

test('hotelStableKey tells two hotels of one name apart by the server key', () => {
  assert.equal(hotelStableKey({ id: 'h', name: 'Hyatt', stable_key: 'h2:1.5' } as HotelOffer), 'h2:1.5');
});

test('flightDisplayLabel joins flight numbers per leg, with fallbacks', () => {
  assert.equal(flightDisplayLabel(roundTrip), 'UA670 / UA702');
  const flat = { id: 'x', flight_number: 'AS3361', itineraries: [] } as unknown as FlightOffer;
  assert.equal(flightDisplayLabel(flat), 'AS3361');
  const bare = { id: 'x', itineraries: [] } as unknown as FlightOffer;
  assert.equal(flightDisplayLabel(bare), null);
});

// --- selected-offer series ---

function rtSnapshot(createdAt: string, minFlight: string, offers: { price: string }[]): never {
  return {
    created_at: createdAt,
    flight_price: minFlight,
    hotel_price: null,
    flight_offers: offers.map((o, i) => ({ ...roundTrip, id: `o-${i}`, price: o.price })),
  } as never;
}

test('buildChartSeries tracks the selected flight across days and matches all same-day snapshots', () => {
  const key = flightStableKey(roundTrip);
  const history = [
    rtSnapshot('2026-07-06T09:00:00Z', '185', [{ price: '263' }]),
    // Two snapshots on Jul 7: the cheapest-total one does NOT contain the
    // selected pairing; the other quotes it at 262 — the match must be found.
    { created_at: '2026-07-07T09:00:00Z', flight_price: '175', hotel_price: null, flight_offers: [] } as never,
    rtSnapshot('2026-07-07T19:30:00Z', '262', [{ price: '262' }]),
  ];
  const { points } = buildChartSeries(history, 262, 0, {
    selectedFlightKey: key,
    nowSelectedFlight: 262,
  });
  // Jul 6, Jul 7, Now
  assert.equal(points.length, 3);
  assert.deepEqual(points.map((p) => p.minFlight), [185, 175, 175]);
  assert.deepEqual(points.map((p) => p.selectedFlight), [263, 262, 262]);
});

test('buildChartSeries carries the selected flight forward across a gap day', () => {
  const key = flightStableKey(roundTrip);
  const history = [
    rtSnapshot('2026-07-05T06:00:00Z', '200', [{ price: '250' }]),
    { created_at: '2026-07-06T06:00:00Z', flight_price: '190', hotel_price: null, flight_offers: [] } as never,
  ];
  const { points } = buildChartSeries(history, 250, 0, { selectedFlightKey: key });
  assert.deepEqual(points.map((p) => p.selectedFlight), [250, 250, 250]);
});

const priced = (at: string, flight: string | null, hotel: string | null) =>
  ({ created_at: `2025-08-${at}Z`, flight_price: flight, hotel_price: hotel }) as never;

test('buildChartSeries: a check that missed a side has no total', () => {
  const history = [priced('10T12:00:00', '13000', '2000'), priced('11T12:00:00', null, '2000')];
  const { points } = buildChartSeries(history, 15100, 2000, { bothSides: true, today: '2025-08-12' });
  assert.deepEqual(points.map((p) => [p.total, p.minFlight, p.hotel]), [
    [15000, 13000, 2000],
    [undefined, undefined, 2000],
    [15100, undefined, 2000],
  ]);
});

test('buildChartSeries: a check with both sides stands for the day over a cheaper half', () => {
  const whole = priced('10T12:00:00', '13000', '2000');
  const half = priced('10T13:00:00', null, '1900');
  for (const history of [[whole, half], [half, whole]]) {
    const { points } = buildChartSeries(history, 15000, 2000, { bothSides: true, today: '2025-08-12' });
    assert.equal(points[0].total, 15000);
  }
  // With no complete check at all, the side there is stands as the total.
  assert.equal(buildChartSeries([half], 1900, 1900, { bothSides: true, today: '2025-08-12' }).points[0].total, 1900);
});

test('buildChartSeries: a cheaper check earlier today keeps its own point', () => {
  const { points } = buildChartSeries([priced('10T12:00:00', '14000', null)], 15400, 0, { today: '2025-08-10' });
  assert.deepEqual(points.map((p) => [p.label, p.total]), [['Aug 10', 14000], ['Now', 15400]]);
});

test('buildChartSeries: no total now means no Now price and no badge', () => {
  const { points, nowLabel } = buildChartSeries([priced('10T12:00:00', '14000', null)], null, 0, { today: '2025-08-10' });
  assert.deepEqual(points.map((p) => p.total), [14000, undefined]);
  assert.equal(nowLabel, null);
});

test('buildChartSeries: a check made today is the Now point', () => {
  const history = [
    { created_at: '2025-08-01T12:00:00Z', flight_price: '200', hotel_price: '650' },
    { created_at: '2025-08-10T12:00:00Z', flight_price: '180', hotel_price: '620', provider: 'kiwi' },
  ] as never[];
  const { points } = buildChartSeries(history, 800, 620, { today: '2025-08-10' });
  assert.deepEqual(points.map((p) => p.label), ['Aug 1', 'Now']);
  assert.equal(points[1].nowDay, '2025-08-10');
  assert.equal(points[1].provider, 'kiwi');
});

test('buildChartSeries: without a selected key the price now continues the flight line', () => {
  const history = [{ created_at: '2025-08-01T12:00:00Z', flight_price: '200', hotel_price: null }] as never[];
  const { points } = buildChartSeries(history, 210, 0, { nowSelectedFlight: 210 });
  assert.deepEqual(points.map((p) => p.minFlight), [200, 210]);
  assert.equal(points[1].selectedFlight, undefined);
});

test('buildChartSeries drops degraded snapshots (no priced component)', () => {
  const history = [
    { created_at: '2026-07-06T06:00:00Z', flight_price: null, hotel_price: null } as never,
    { created_at: '2026-07-07T06:00:00Z', flight_price: '180', hotel_price: null } as never,
  ];
  const { points } = buildChartSeries(history, 180, 0);
  // degraded Jul 6 dropped: Jul 7 + Now
  assert.equal(points.length, 2);
  assert.equal(points[0].minFlight, 180);
});

test('buildChartSeries skips a snapshot whose created_at is not a time', () => {
  // No day can be read from it, so it is dropped like a missing created_at; no crash.
  const history = [
    { created_at: 'BADDATE', flight_price: '100', hotel_price: '400' },
  ] as never[];
  const { points } = buildChartSeries(history, 500, 400);
  assert.equal(points.length, 1); // only Now
});

test('isAwaitingInitialFetch: fresh active trip with no snapshots → true', () => {
  const now = Date.parse('2026-07-06T12:00:00Z');
  const trip = { status: 'active', created_at: '2026-07-06T11:55:00Z' };
  assert.equal(isAwaitingInitialFetch(trip, [], now), true);
});

test('isAwaitingInitialFetch: false when snapshots exist', () => {
  const now = Date.parse('2026-07-06T12:00:00Z');
  const trip = { status: 'active', created_at: '2026-07-06T11:55:00Z' };
  assert.equal(isAwaitingInitialFetch(trip, [{}], now), false);
});

test('isAwaitingInitialFetch: false once nothing is left to track', () => {
  const now = Date.parse('2026-07-06T12:00:00Z');
  const purchase = {
    id: 'p1',
    kind: 'flight' as const,
    price: '1.00',
    purchased_on: '2026-07-06',
    label: 'x',
    created_at: '2026-07-06T11:58:00Z',
  };
  const trip = {
    status: 'active',
    created_at: '2026-07-06T11:55:00Z',
    track_flights: false,
    track_hotels: false,
    purchases: [purchase],
  };
  assert.equal(isAwaitingInitialFetch(trip, [], now), false);
  assert.equal(isAwaitingInitialFetch({ ...trip, track_hotels: true }, [], now), true);
});

test('isAwaitingInitialFetch: false for paused trips', () => {
  const now = Date.parse('2026-07-06T12:00:00Z');
  const trip = { status: 'paused', created_at: '2026-07-06T11:55:00Z' };
  assert.equal(isAwaitingInitialFetch(trip, [], now), false);
});

test('isAwaitingInitialFetch: false once the recency window has passed', () => {
  const now = Date.parse('2026-07-06T12:00:00Z');
  const trip = { status: 'active', created_at: '2026-07-06T11:00:00Z' };
  assert.equal(isAwaitingInitialFetch(trip, [], now), false);
});

test('isAwaitingInitialFetch: false for missing trip or unparseable created_at', () => {
  const now = Date.parse('2026-07-06T12:00:00Z');
  assert.equal(isAwaitingInitialFetch(null, [], now), false);
  assert.equal(isAwaitingInitialFetch(undefined, [], now), false);
  assert.equal(isAwaitingInitialFetch({ status: 'active', created_at: 'garbage' }, [], now), false);
  assert.equal(isAwaitingInitialFetch({ status: 'active' }, [], now), false);
});

test('initialFetchPollBudgetMs: remainder of the recency window for a fresh trip', () => {
  const now = Date.parse('2026-07-06T12:05:00Z');
  const trip = { created_at: '2026-07-06T12:00:00Z' }; // 5 min in → 10 min left
  assert.equal(initialFetchPollBudgetMs(trip, now), 10 * 60_000);
});

test('initialFetchPollBudgetMs: clamps a short remainder up to the 1-minute floor', () => {
  const now = Date.parse('2026-07-06T12:14:30Z');
  const trip = { created_at: '2026-07-06T12:00:00Z' }; // 30s left in the window
  assert.equal(initialFetchPollBudgetMs(trip, now), INITIAL_FETCH_POLL_MIN_MS);
});

test('initialFetchPollBudgetMs: clamps a future created_at (clock skew) to the window', () => {
  const now = Date.parse('2026-07-06T12:00:00Z');
  const trip = { created_at: '2026-07-06T12:10:00Z' };
  assert.equal(initialFetchPollBudgetMs(trip, now), INITIAL_FETCH_WINDOW_MS);
});

test('initialFetchPollBudgetMs: floor for missing or unparseable created_at', () => {
  const now = Date.parse('2026-07-06T12:00:00Z');
  assert.equal(initialFetchPollBudgetMs(null, now), INITIAL_FETCH_POLL_MIN_MS);
  assert.equal(initialFetchPollBudgetMs(undefined, now), INITIAL_FETCH_POLL_MIN_MS);
  assert.equal(initialFetchPollBudgetMs({ created_at: 'garbage' }, now), INITIAL_FETCH_POLL_MIN_MS);
  assert.equal(initialFetchPollBudgetMs({}, now), INITIAL_FETCH_POLL_MIN_MS);
});

test('airlineLogoUrl asks Logo.dev by website, and skips airlines we do not know', () => {
  assert.match(airlineLogoUrl(' ua ') ?? '', /^https:\/\/img\.logo\.dev\/united\.com\?token=pk_.*&fallback=404&redirect=404$/);
  assert.deepEqual(Object.keys(AIRLINE_NAMES).filter((code) => !airlineLogoUrl(code)), ['NK', 'AK']);
  for (const code of ['ZZ', '', null, undefined]) assert.equal(airlineLogoUrl(code), null);
});

test('durationLabel formats hours + minutes and hides unknown durations', () => {
  assert.equal(durationLabel(99), '1h 39m');
  assert.equal(durationLabel(120), '2h');
  assert.equal(durationLabel(45), '45m');
  assert.equal(durationLabel(0), '');
  assert.equal(durationLabel(null), '');
  assert.equal(durationLabel(undefined), '');
});

test('segmentMetaLabel uses flight_number as-is — never carrier_code + flight_number', () => {
  const seg = {
    carrier_code: 'AS',
    flight_number: 'AS3361', // designator arrives carrier-prefixed from the API
    duration_minutes: 99,
  } as FlightSegment;
  assert.equal(segmentMetaLabel(seg), '1h 39m · AS3361'); // NOT "1h 39m · AS AS3361"
});

test('segmentMetaLabel falls back to the carrier code and drops empty parts', () => {
  assert.equal(
    segmentMetaLabel({ carrier_code: 'ua', flight_number: null, duration_minutes: 95 } as FlightSegment),
    '1h 35m · UA',
  );
  assert.equal(
    segmentMetaLabel({ carrier_code: 'AS', flight_number: 'AS3360' } as FlightSegment),
    'AS3360',
  );
  assert.equal(segmentMetaLabel({} as FlightSegment), '');
});

test('isRefreshStale: only a real refresh older than the threshold is stale', () => {
  const now = Date.parse('2025-01-21T12:30:00Z');
  assert.equal(isRefreshStale('2025-01-18T06:00:00Z', now), true);
  assert.equal(isRefreshStale('2025-01-21T06:00:00Z', now), false);
  assert.equal(isRefreshStale(new Date(now - STALE_REFRESH_MS).toISOString(), now), false);
  assert.equal(isRefreshStale(new Date(now - STALE_REFRESH_MS - 1).toISOString(), now), true);
  // Never refreshed (new trip) and unparseable values are not flagged.
  assert.equal(isRefreshStale(null, now), false);
  assert.equal(isRefreshStale(undefined, now), false);
  assert.equal(isRefreshStale('not-a-date', now), false);
});

// --- Chart views + Google route helpers (mirrors apps/web price-history tests) ---

type RouteInsights = import('../api/types').components['schemas']['RouteInsights'];

const viewFlight = {
  id: 'vf',
  price: '300',
  itineraries: [{ segments: [
    { carrier_code: 'UA', flight_number: 'UA1', departure_airport: 'SFO', arrival_airport: 'LAX', departure_time: '2025-08-01T08:00:00Z' }] }],
} as unknown as FlightOffer;
const viewHotel = { id: 'vh', name: 'Hotel Test', price: '120' } as unknown as HotelOffer;
const viewHistory = [
  { created_at: '2025-08-01T10:00:00Z', flight_price: '300', hotel_price: '120', flight_offers: [viewFlight], hotel_offers: [viewHotel] },
  { created_at: '2025-08-02T10:00:00Z', flight_price: '280', hotel_price: '130', flight_offers: [], hotel_offers: [] },
] as never[];
const viewOpts = {
  selectedFlightKey: flightStableKey(viewFlight),
  nowSelectedFlight: 290,
};

test('buildChartSeries defaults to the total view and pins the full point shape', () => {
  const { points, nowLabel, view } = buildChartSeries(viewHistory, 415, 125, { ...viewOpts, today: '2025-08-03' });
  assert.equal(view, 'total');
  assert.equal(nowLabel, 'Now $415');
  assert.deepEqual(points, [
    {
      day: '2025-08-01',
      label: 'Aug 1',
      total: 420,
      hotel: 120,
      minFlight: 300,
      selectedFlight: 300,
      provider: null,
    },
    {
      day: '2025-08-02',
      label: 'Aug 2',
      total: 410,
      hotel: 130,
      minFlight: 280,
      selectedFlight: 300,
      provider: null,
    },
    {
      label: 'Now',
      nowDay: '2025-08-03',
      total: 415,
      hotel: 125,
      minFlight: 280,
      selectedFlight: 290,
    },
  ]);
});

for (const view of ['flight', 'hotel'] as const) {
  test(`buildChartSeries ${view} view keeps every point field identical to the total view`, () => {
    const total = buildChartSeries(viewHistory, 415, 125, viewOpts);
    const other = buildChartSeries(viewHistory, 415, 125, { ...viewOpts, view });
    assert.equal(other.view, view);
    assert.deepEqual(other.points, total.points);
  });
}

test('buildChartSeries nowLabel follows the view: selected live price', () => {
  assert.equal(buildChartSeries(viewHistory, 415, 125, { ...viewOpts, view: 'flight' }).nowLabel, 'Now $290');
  assert.equal(buildChartSeries(viewHistory, 415, 125, { ...viewOpts, view: 'hotel' }).nowLabel, 'Now $125');
  assert.equal(buildChartSeries(viewHistory, 415, 125, { ...viewOpts, view: 'total' }).nowLabel, 'Now $415');
});

test('buildChartSeries nowLabel falls back to the cheapest leg without a live selection', () => {
  const noSel = { view: 'flight' as const };
  assert.equal(buildChartSeries(viewHistory, 415, 125, noSel).nowLabel, 'Now $280');
  assert.equal(buildChartSeries(viewHistory, 415, 125, { view: 'hotel' }).nowLabel, 'Now $125');
});

test('buildChartSeries Now point has no hotel price while the picked hotel has none', () => {
  const { points, nowLabel } = buildChartSeries(viewHistory, null, null, { ...viewOpts, view: 'hotel' });
  assert.equal(points[points.length - 1].hotel, undefined);
  assert.equal(nowLabel, null);
});

test('viewSeriesKeys lists the series each view plots', () => {
  const both = { trackFlights: true, trackHotels: true };
  assert.deepEqual(viewSeriesKeys('total', both), ['total', 'selectedFlight', 'minFlight', 'hotel']);
  assert.deepEqual(viewSeriesKeys('flight', both), ['selectedFlight', 'minFlight']);
  assert.deepEqual(viewSeriesKeys('hotel', both), ['hotel']);
});

test('viewSeriesKeys drops an untracked leg', () => {
  assert.deepEqual(viewSeriesKeys('flight', { trackFlights: true, trackHotels: false }), ['selectedFlight', 'minFlight']);
  assert.deepEqual(viewSeriesKeys('hotel', { trackFlights: false, trackHotels: true }), ['hotel']);
  assert.deepEqual(viewSeriesKeys('flight', { trackFlights: false, trackHotels: true }), []);
  assert.deepEqual(viewSeriesKeys('hotel', { trackFlights: true, trackHotels: false }), []);
  assert.deepEqual(viewSeriesKeys('total', { trackFlights: true, trackHotels: false }), ['total', 'selectedFlight', 'minFlight']);
});

test('buildChartSeries tags tracked day points with their day, not the Now point', () => {
  const { points } = buildChartSeries(viewHistory, 415, 125);
  assert.equal(points[0].day, '2025-08-01');
  assert.equal(points[2].day, undefined);
});

const googleInsights = {
  history: [
    ['2026-01-01', 300],
    ['2026-01-03', 280],
    ['2026-01-05', 260],
  ],
} as unknown as RouteInsights;

test('routeHistoryPoints keeps only points strictly before the first tracked day', () => {
  assert.deepEqual(routeHistoryPoints(googleInsights, '2026-01-03'), [{ day: '2026-01-01', routeHistory: 300 }]);
});

test('routeHistoryPoints keeps everything when nothing is tracked yet', () => {
  assert.equal(routeHistoryPoints(googleInsights, null).length, 3);
});

test('routeHistoryPoints returns [] for null insights or empty history', () => {
  assert.deepEqual(routeHistoryPoints(null, '2026-01-03'), []);
  assert.deepEqual(routeHistoryPoints({ history: [] } as unknown as RouteInsights, '2026-01-03'), []);
  assert.deepEqual(routeHistoryPoints({} as RouteInsights, null), []);
});

test('routeHistoryPoints sorts by day', () => {
  const unsorted = { history: [['2026-01-05', 1], ['2026-01-01', 2]] } as unknown as RouteInsights;
  assert.deepEqual(routeHistoryPoints(unsorted, null).map((p) => p.day), ['2026-01-01', '2026-01-05']);
});

test('routeBand returns the band only when both ends are present', () => {
  assert.deepEqual(routeBand({ typical_low: 200, typical_high: 400 } as RouteInsights), { low: 200, high: 400 });
  assert.equal(routeBand({ typical_low: 200 } as RouteInsights), null);
  assert.equal(routeBand({ typical_high: 400 } as RouteInsights), null);
  assert.equal(routeBand(null), null);
});

test('mergeRouteHistory puts Google days before tracked days with the axis label format, Now stays last', () => {
  const { points } = buildChartSeries(
    [{ created_at: '2026-01-05T10:00:00Z', flight_price: '250', hotel_price: '100' }] as never[],
    350,
    100,
  );
  const merged = mergeRouteHistory(points, [{ day: '2026-01-02', routeHistory: 300 }]);
  assert.deepEqual(merged.map((r) => r.label), ['Jan 2', 'Jan 5', 'Now']);
  assert.equal(merged[0].routeHistory, 300);
  assert.equal(merged[0].day, '2026-01-02');
  assert.equal(merged[1].label, points[0].label);
});

test('mergeRouteHistory orders dated rows by day even when Google days come later', () => {
  const rows: ChartPoint[] = [
    { day: '2026-01-05', label: 'Jan 5', total: 1, hotel: 0, minFlight: 1 },
    { label: 'Now', total: 1, hotel: 0, minFlight: 1 },
  ];
  const merged = mergeRouteHistory(rows, [{ day: '2026-01-07', routeHistory: 9 }]);
  assert.deepEqual(merged.map((r) => r.label), ['Jan 5', 'Jan 7', 'Now']);
});

test('availableChartViews offers all views only when both legs are tracked', () => {
  assert.deepEqual(availableChartViews({ trackFlights: true, trackHotels: true }), ['total', 'flight', 'hotel']);
  assert.deepEqual(availableChartViews({ trackFlights: true, trackHotels: false }), ['flight']);
  assert.deepEqual(availableChartViews({ trackFlights: false, trackHotels: true }), ['hotel']);
});

test('fittedDomain fits to the data and band instead of starting at zero', () => {
  const rows: ChartPoint[] = [
    { day: '2026-01-01', label: 'Jan 1', total: 400, hotel: 0, minFlight: 400 },
    { day: '2026-01-02', label: 'Jan 2', total: 420, hotel: 0, minFlight: 420 },
  ];
  const [lo, hi] = fittedDomain(rows, ['minFlight'], { low: 380, high: 500 }) ?? [0, 0];
  assert.ok(lo > 300);
  assert.ok(lo <= 380);
  assert.ok(hi >= 500);
});

test('fittedDomain returns undefined with nothing to fit and ignores non-positive values', () => {
  assert.equal(fittedDomain([], ['minFlight']), undefined);
  const zero: ChartPoint[] = [{ label: 'Now', total: 0, hotel: 0, minFlight: 0 }];
  assert.equal(fittedDomain(zero, ['minFlight', 'selectedFlight']), undefined);
});

test('fittedTicks anchors clean steps inside the fitted domain', () => {
  assert.deepEqual(fittedTicks([412, 588]), [450, 500, 550]);
  assert.deepEqual(fittedTicks([0, 300]), [0, 100, 200, 300]);
});

test('fittedTicks degrades to the lower bound for a degenerate domain', () => {
  assert.deepEqual(fittedTicks([200, 200]), [200]);
});

test('a nonstop outbound with a connecting return: summary says nonstop, via is the return connection', () => {
  const seg = (from: string, to: string) =>
    ({ carrier_code: 'AS', flight_number: 'AS1', departure_airport: from, arrival_airport: to,
       departure_time: '2026-12-20T07:00:00', arrival_time: '2026-12-20T10:38:00' });
  // The API's `stops` is the worst leg, so 2 here though outbound is nonstop.
  const offer = {
    id: 'as-koa', price: '4895', stops: 2, round_trip_total: false,
    itineraries: [
      { direction: 'outbound', stops: 0, segments: [seg('SFO', 'KOA')] },
      { direction: 'return', stops: 2, segments: [seg('KOA', 'HNL'), seg('HNL', 'LIH'), seg('LIH', 'SFO')] },
    ],
  } as unknown as FlightOffer;
  assert.ok(flightSummaryLine(offer).endsWith('· nonstop'));
  assert.equal(connectionAirport(displayLegs(offer)), 'HNL');
  assert.equal(connectionAirport(displayLegs((flights as FlightOffer[])[0])), null);
  assert.deepEqual(offerStopsBadge(offer), { tone: 'stop', label: '2 STOPS · HNL' });

  // The via airport belongs to the leg with the most stops; outbound wins a tie.
  const outVia = { direction: 'outbound', stops: 1, segments: [seg('SFO', 'SEA'), seg('SEA', 'KOA')] };
  const tie = { ...offer, stops: 1, itineraries: [outVia, { direction: 'return', stops: 1, segments: [seg('KOA', 'HNL'), seg('HNL', 'SFO')] }] } as unknown as FlightOffer;
  assert.equal(offerStopsBadge(tie).label, '1 STOP · SEA');
  const worseBack = { ...offer, itineraries: [outVia, offer.itineraries![1]] } as unknown as FlightOffer;
  assert.equal(offerStopsBadge(worseBack).label, '2 STOPS · HNL');

  // Nonstop both ways, and a round-trip price whose return isn't itemized.
  const direct = { ...offer, stops: 0, itineraries: [offer.itineraries![0]] } as unknown as FlightOffer;
  assert.deepEqual(offerStopsBadge(direct), { tone: 'nonstop', label: 'NON-STOP' });
  assert.deepEqual(offerStopsBadge({ ...direct, round_trip_total: true }), { tone: 'nonstop', label: 'NON-STOP OUT' });
});
