import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PriceSnapshot } from '../aurora';
import type { LegOption, TripLegDetail, TripTicketOut } from '../leg-board';
import {
  airportChange,
  alertFollows,
  alertStatus,
  breakfastLine,
  chartShape,
  cheapestWaits,
  dateSpan,
  dayBefore,
  daySpan,
  flightChips,
  flightName,
  forTravelers,
  hotelChips,
  hotelFacts,
  isNarrowed,
  landsLater,
  legView,
  lowestOf,
  NO_NARROWING,
  narrowFlights,
  narrowHotels,
  centsShown,
  flapEms,
  quote,
  targetLabel,
  nearestDot,
  noPriceNote,
  priceMove,
  recentPoints,
  stopsLine,
  ticketTitle,
  toggleChip,
  typicalOf,
  dailyPrices,
  formatFlightTime,
  formatPrice,
  cabinName,
  columnLabel,
  legDay,
} from '../trip-board';

const point = (day: string, value: number) => ({ day, label: day, value });
const names: Record<string, string> = { UA: 'United', LH: 'Lufthansa', KL: 'KLM' };
const nameOf = (code: string) => names[code] ?? code;

const option = (over: Partial<LegOption> & { key: string }): LegOption => ({
  label: over.key,
  price: '1000',
  price_kind: 'from',
  departure_time: '2027-09-18T16:35:00',
  arrival_time: '2027-09-19T12:30:00',
  duration_minutes: 655,
  stops: 0,
  stop_airports: [],
  carriers: [over.key.slice(0, 2)],
  segments: [],
  ...over,
});

const ticket = (over: Partial<TripTicketOut> = {}): TripTicketOut => ({
  id: 't1',
  position: 0,
  kind: 'round_trip',
  leg_ids: ['l1', 'l2'],
  price: '1820',
  status: 'ok',
  ...over,
});

const leg = (over: Partial<TripLegDetail> = {}, options: LegOption[] = [option({ key: 'UA194' })]): TripLegDetail => ({
  id: 'l1',
  position: 0,
  origin: 'SFO',
  destination: 'MUC',
  depart_date: '2027-09-18',
  ticket_id: 't1',
  picked_key: 'UA194',
  picked_label: 'UA194',
  board: { created_at: '2027-07-15T13:00:00Z', stale: false, assumes_label: null, options },
  ...over,
});

describe('history', () => {
  it('keeps priced days within 30 days of the newest', () => {
    const rows = [
      { day: '2027-06-01', label: 'a', total: 10 },
      { day: '2027-06-20', label: 'b', total: undefined },
      { day: '2027-07-14', label: 'c', total: 30 },
    ];
    assert.deepEqual(recentPoints(rows, (row) => row.total).map((p) => p.label), ['c']);
    assert.deepEqual(recentPoints([], () => 1), []);
  });

  it('finds the lowest, the day before and the middle price, and gives no middle from a few days', () => {
    const points = [5, 3, 9, 7, 3].map((value, i) => point(`2027-07-0${i + 1}`, value));
    assert.equal(lowestOf(points)?.day, '2027-07-02');
    assert.equal(lowestOf([]), null);
    assert.equal(dayBefore(points)?.value, 7);
    assert.equal(dayBefore(points.slice(0, 1)), null);
    assert.equal(typicalOf(points), 5);
    assert.equal(typicalOf([...points, point('2027-07-06', 7)]), 6);
    assert.equal(typicalOf(points.slice(0, 4)), null);
  });

  it('says how a price moved', () => {
    assert.deepEqual(priceMove(3670, 3610), { direction: 'up', text: '↑ $60', spoken: 'Up $60' });
    assert.equal(priceMove(1820, 1860)?.text, '↓ $40');
    assert.equal(priceMove(5, 5)?.direction, 'flat');
    assert.equal(priceMove(null, 5), null);
    assert.equal(priceMove(5, undefined), null);
  });
});

describe('history by day', () => {
  it('groups checks by day and leaves out a total that misses a side', () => {
    const check = (day: string, flight: string | null, hotel: string | null) =>
      ({ id: day, created_at: `${day}T18:00:00Z`, flight_price: flight, hotel_price: hotel }) as PriceSnapshot;
    const days = dailyPrices([check('2027-07-02', '200', '100'), check('2027-07-01', null, '90')], true);
    assert.deepEqual(
      days.map(({ label, total, minFlight, minHotel }) => [label, total, minFlight, minHotel]),
      [
        ['Jul 1', undefined, undefined, 90],
        ['Jul 2', 300, 200, 100],
      ],
    );
  });

  it('writes prices and times of day', () => {
    assert.equal(formatPrice('1820.4'), '$1,820');
    assert.equal(formatPrice(null), '—');
    assert.equal(formatFlightTime('2027-09-18T16:35:00'), '4:35 PM');
    assert.equal(formatFlightTime('2027-09-18T00:05:00'), '12:05 AM');
    assert.equal(formatFlightTime('soon'), 'soon');
  });
});

describe('chartShape', () => {
  const box = { width: 100, height: 50 };

  it('puts the target’s label at the end the price line leaves free', () => {
    const box = { width: 342, height: 123 };
    const falling = chartShape([{ day: '2027-07-01', label: '', value: 100 }, { day: '2027-07-02', label: '', value: 97 }, { day: '2027-07-03', label: '', value: 92 }, { day: '2027-07-04', label: '', value: 80 }, { day: '2027-07-05', label: '', value: 60 }], 95, box);
    const rising = chartShape([{ day: '2027-07-01', label: '', value: 60 }, { day: '2027-07-02', label: '', value: 80 }, { day: '2027-07-03', label: '', value: 92 }, { day: '2027-07-04', label: '', value: 97 }, { day: '2027-07-05', label: '', value: 100 }], 95, box);
    const label = (shape: typeof falling) => targetLabel(shape, box);
    assert.equal(label(falling)?.anchor, 'end');
    assert.equal(label(rising)?.anchor, 'start');
    for (const shape of [falling, rising]) {
      const y = label(shape)?.y ?? 0;
      assert.equal(y > 12 && y < box.height, true);
    }
    const flat = [100, 100].map((value, i) => ({ day: `2027-07-0${i + 1}`, label: '', value }));
    for (const target of [95, 99.9, 100, 105]) {
      const shape = chartShape(flat, target, box);
      const spot = label(shape);
      assert.equal(Math.abs(shape.dots[0].y - ((spot?.y ?? 0) - 5)) > 7, true);
      assert.equal((spot?.y ?? 0) > 12 && (spot?.y ?? 0) < box.height, true);
    }
    assert.equal(targetLabel(chartShape([{ day: '2027-07-01', label: '', value: 60 }, { day: '2027-07-02', label: '', value: 80 }], null, box), box), null);
  });

  it('spaces days by their distance and draws a target near the line', () => {
    const shape = chartShape([point('2027-07-01', 100), point('2027-07-02', 110), point('2027-07-11', 120)], 125, box);
    assert.deepEqual(shape.dots.map((dot) => dot.x), [8, 16.4, 92]);
    assert.ok(shape.dots[0].y > shape.dots[2].y);
    assert.ok(Number(shape.targetY) < shape.dots[2].y);
    assert.equal(shape.area.endsWith('V50 H8 Z'), true);
  });

  it('leaves out a target far from the prices, and handles one day or none', () => {
    assert.partialDeepStrictEqual(chartShape([point('2027-07-01', 100)], 5, box), { targetY: null, dots: [{ x: 92 }] });
    assert.equal(chartShape([], 5, box).line, '');
  });

  it('finds the dot nearest a pointer', () => {
    assert.equal(nearestDot([{ x: 0 }, { x: 10 }, { x: 30 }], 18), 1);
  });
});

describe('alert', () => {
  const prices = { total: 3670, flight: 1820, hotel: 1850 };
  const at = (threshold_type: 'trip_total' | 'flight_total' | 'hotel_total', value: string | null) => ({
    threshold_type,
    threshold_value: value,
  });

  for (const [alert, now, tracking, line] of [
    [null, prices, 'on', 'Set a price alert'],
    [at('trip_total', '3600'), prices, 'on', '$70 above $3,600 target'],
    [at('trip_total', '3700'), prices, 'on', '$30 below $3,700 target'],
    [at('trip_total', '3670'), prices, 'on', 'At target'],
    [at('trip_total', '3670'), prices, 'paused', 'Alert paused'],
    [at('trip_total', '3670'), prices, 'over', 'Alert ended'],
    [at('trip_total', null), prices, 'on', 'Alert on any drop'],
    [at('trip_total', '3600'), { ...prices, total: null }, 'on', 'Edit alert'],
    [at('trip_total', '185.25'), prices, 'on', '$3,485 above $185.25 target'],
    [at('trip_total', '3669.75'), prices, 'on', 'Just above $3,669.75 target'],
    [at('trip_total', '3670.25'), prices, 'on', 'Just below $3,670.25 target'],
    [at('trip_total', '3670.75'), prices, 'on', 'Just below $3,670.75 target'],
    [at('trip_total', '3671'), prices, 'on', '$1 below $3,671 target'],
    [at('flight_total', '1820'), prices, 'on', 'Flights at target'],
    [at('hotel_total', '1800'), prices, 'on', 'Hotel $50 above $1,800 target'],
  ] as const) {
    it(`reads ${JSON.stringify(alert)} as '${line}'`, () => {
      assert.equal(alertStatus(alert, now, tracking), line);
    });
  }

  it('asks for cents only within a dollar of a live alert', () => {
    const both = { trackFlights: true, trackHotels: true };
    const flightsOnly = { trackFlights: true, trackHotels: false };
    const shown = (...[alert, now, tracking, sides = both]: [Parameters<typeof centsShown>[0], typeof prices | { total: null; flight: number; hotel: number }, 'on' | 'paused', typeof both?]) =>
      Object.entries(centsShown(alert, now, tracking, sides)).flatMap(([side, cents]) => (cents ? [side] : [])).join();
    assert.equal(shown(at('trip_total', '3670.01'), prices, 'on'), 'total');
    assert.equal(shown(at('flight_total', '1820.99'), prices, 'on'), 'flight');
    assert.equal(shown(at('hotel_total', '1849.5'), prices, 'on'), 'hotel');
    assert.equal(shown(at('trip_total', '3671'), prices, 'on'), '');
    assert.equal(shown(at('trip_total', '3670.01'), prices, 'paused'), '');
    assert.equal(shown(at('trip_total', '3670.01'), { ...prices, total: null }, 'on'), '');
    assert.equal(shown(null, prices, 'on'), '');
    // One side left: its price and the total are the same number.
    assert.equal(shown(at('flight_total', '1820.5'), prices, 'on', flightsOnly), 'total,flight');
    assert.equal(shown(at('trip_total', '3670.5'), prices, 'on', flightsOnly), 'total,flight');
    assert.deepEqual([quote('3670.74', true), quote('3670.74', false), quote(3670, true), quote(null, true)], ['$3,670.74', '$3,671', '$3,670', '—']);
    assert.ok(flapEms('$3,670.74') > flapEms('$3,670'));
  });

  it('says what the alert follows, and waits rather than naming a missing price', () => {
    assert.equal(alertFollows(at('trip_total', '3600'), prices, 'on'), 'Your alert follows this price.');
    assert.equal(alertFollows(at('trip_total', '3600'), { ...prices, total: null }, 'on'), 'Your alert is waiting for a complete price.');
    assert.ok(alertFollows(at('flight_total', '1'), prices, 'on')?.includes("flights'"));
    assert.ok(alertFollows(at('hotel_total', '1'), prices, 'on')?.includes("hotel's"));
    assert.equal(alertFollows(at('hotel_total', '1'), prices, 'paused'), 'Your alert is paused.');
    assert.equal(alertFollows(null, prices, 'on'), 'No alert is set.');
    assert.deepEqual((['on', 'paused', 'over'] as const).map(noPriceNote), ['Waiting for a price', 'No price yet', 'No price']);
  });
});

describe('words', () => {
  it('spaces flight numbers', () => {
    assert.equal(flightName('BA949 + BA285'), 'BA 949 + BA 285');
    assert.equal(flightName('UA 194'), 'UA 194');
    assert.equal(flightName('B6134'), 'B6 134');
  });

  it('shortens date ranges', () => {
    assert.equal(dateSpan('2027-09-18', '2027-09-26'), 'Sep 18–26, 2027');
    assert.equal(dateSpan('2027-09-28', '2027-10-04'), 'Sep 28 – Oct 4, 2027');
    assert.equal(dateSpan('2027-12-28', '2028-01-04'), 'Dec 28, 2027 – Jan 4, 2028');
    assert.equal(dateSpan('2027-09-18', null), 'Sep 18, 2027');
    assert.equal(daySpan('2027-09-18', '2027-09-26'), 'Sep 18–26');
  });

  it('counts travelers, stops and days', () => {
    assert.deepEqual([1, 2, 3].map(forTravelers), [
      'Total for 1 traveler',
      'Total for both travelers',
      'Total for all 3 travelers',
    ]);
    assert.equal(stopsLine({ stops: 0, stop_airports: [] }), 'Nonstop');
    assert.equal(stopsLine({ stops: 1, stop_airports: ['AMS'] }), '1 stop in AMS');
    assert.equal(stopsLine({ stops: 2 } as LegOption), '2 stops');
    assert.equal(landsLater(option({ key: 'UA194' })), '+1 day');
    assert.equal(landsLater(option({ key: 'X', arrival_time: '2027-09-20T12:30:00' })), '+2 days');
    assert.equal(landsLater(option({ key: 'X', arrival_time: '2027-09-18T20:30:00' })), null);
  });

  it('names tickets', () => {
    assert.equal(ticketTitle(ticket(), 0, 1), 'Round-trip flights');
    assert.equal(ticketTitle(ticket({ kind: 'multi_city' }), 0, 1), '2 flights, one ticket');
    assert.equal(ticketTitle(ticket({ kind: 'one_way', leg_ids: ['l1'] }), 0, 1), 'Flight');
    assert.equal(ticketTitle(ticket({ kind: 'one_way', leg_ids: ['l1'] }), 0, 2), 'Ticket 1 · One way');
    assert.equal(ticketTitle(ticket({ kind: 'multi_city' }), 1, 2), 'Ticket 2 · 2 flights');
  });

  it('notices a change of airport', () => {
    const segment = (from: string, to: string) => ({ departure_airport: from, arrival_airport: to });
    assert.equal(airportChange({ segments: [segment('LHR', 'CDG'), segment('ORY', 'FCO')] }), 'CDG → ORY');
    assert.equal(airportChange({ segments: [segment('LHR', 'CDG'), segment('CDG', 'FCO')] }), null);
    assert.equal(airportChange(undefined), null);
  });
});

describe('legView', () => {
  it('says when nothing on sale fits the fare settings', () => {
    const view = legView({ ...leg(), picked_key: null, picked_label: null }, ticket({ status: 'no_fare', price: null }), nameOf);
    assert.partialDeepStrictEqual(view, { option: null, problem: 'No price for your fare settings today' });
  });

  it('describes the saved flight and offers to compare', () => {
    const view = legView(leg(), ticket(), nameOf);
    assert.equal(view.facts, 'United UA 194 · Nonstop · 10h 55m');
    assert.partialDeepStrictEqual(view, { action: 'Compare', actionCount: 1, problem: null, from: 'SFO', to: 'MUC' });
    assert.equal(view.times?.later, '+1 day');
  });

  it('names the flight that is gone and asks for that leg, without a count', () => {
    const gone = leg({ id: 'l2', picked_key: 'BA949', picked_label: 'BA949 + BA285' });
    const view = legView(gone, ticket({ status: 'pick_not_found', price: null }), nameOf);
    assert.equal(view.problem, 'BA 949 + BA 285 unavailable');
    assert.partialDeepStrictEqual(view, { action: 'Choose return', actionCount: null, option: null, times: null });
    const first = legView({ ...gone, id: 'l1' }, ticket({ status: 'pick_not_found', price: null }), nameOf);
    assert.equal(first.action, 'Choose departure');
  });

  it('waits while prices are on their way, and says so when there are none', () => {
    assert.equal(legView(leg({ picked_key: null }, []), undefined, nameOf).waiting, 'Not priced yet');
    const pricing = legView(leg({}, []), ticket({ status: 'pricing' }), nameOf);
    assert.partialDeepStrictEqual(pricing, { waiting: "Checking this flight's price…", action: null });
    const none = legView(leg({ picked_key: null, picked_label: null }, []), ticket({ status: 'ok', price: null }), nameOf);
    assert.equal(none.problem, 'No price today');
  });

  it('marks the cheapest when nothing is picked', () => {
    assert.ok(legView(leg({ picked_key: null, picked_label: null }), ticket(), nameOf).facts?.includes('Cheapest'));
  });
});

describe('hotels', () => {
  const hotel = (name: string, price: string, over = {}) => ({ id: name, name, price, rating: 4, ...over });
  const list = [
    hotel('Hof', '1850', { review_rating: 4.7, breakfast: 'included', address: 'Altstadt' }),
    hotel('Motel', '1420', { review_rating: 4.4, breakfast: 'extra', rating: 3 }),
    hotel('Inn', '1500'),
  ] as never[];

  it('describes a hotel', () => {
    assert.equal(hotelFacts(list[0]), '★ 4.7 · Altstadt');
    assert.equal(hotelFacts(list[2]), '4-star hotel');
    assert.equal(hotelFacts({ rating: null, address: null } as never), '');
    assert.deepEqual(list.map(breakfastLine), ['Breakfast included', 'Breakfast costs extra', 'Breakfast not listed']);
  });

  it('offers only filters that would narrow the list', () => {
    assert.deepEqual(hotelChips(list).map((chip) => chip.id), ['breakfast', 'rated', 'stars']);
    assert.deepEqual(hotelChips([list[0]]), []);
  });

  it('filters and sorts', () => {
    const shown = (query: string, chips: string[], sort: 'price' | 'rating') =>
      narrowHotels(list, { query, chips }, sort).map((h) => h.name);
    assert.deepEqual(shown('', [], 'price'), ['Motel', 'Inn', 'Hof']);
    assert.deepEqual(shown('', [], 'rating'), ['Hof', 'Motel', 'Inn']);
    assert.deepEqual(shown('alt', [], 'price'), ['Hof']);
    assert.deepEqual(shown('', ['rated', 'breakfast'], 'price'), ['Hof']);
    assert.deepEqual(shown('', ['stars'], 'price'), ['Inn', 'Hof']);
  });
});

describe('flights', () => {
  const list = [
    option({ key: 'UA194', price: '1820' }),
    option({ key: 'KL606', price: '1640', stops: 1, stop_airports: ['AMS'], departure_time: '2027-09-18T13:50:00', duration_minutes: 775 }),
    option({ key: 'LH459', price: '1720', departure_time: null, duration_minutes: null }),
  ];
  const shown = (query: string, chips: string[], sort: 'price' | 'departure' | 'duration' = 'price') =>
    narrowFlights(list, { query, chips }, sort, (o) => Number(o.price), nameOf).map((o) => o.key);

  it('filters by words, nonstop and airline, and sorts', () => {
    assert.deepEqual(shown('', []), ['KL606', 'LH459', 'UA194']);
    assert.deepEqual(shown('ams', []), ['KL606']);
    assert.deepEqual(shown('lh 459', []), ['LH459']);
    assert.deepEqual(shown('', ['nonstop']), ['LH459', 'UA194']);
    assert.deepEqual(shown('', ['airline:United']), ['UA194']);
    assert.deepEqual(shown('', [], 'departure'), ['KL606', 'UA194', 'LH459']);
    assert.deepEqual(shown('', [], 'duration'), ['UA194', 'KL606', 'LH459']);
  });

  it("offers nonstop and airlines only when they'd leave something out", () => {
    assert.deepEqual(flightChips(list, nameOf).map((chip) => chip.label), ['Nonstop only', 'United', 'KLM', 'Lufthansa']);
    assert.deepEqual(flightChips([list[0]], nameOf), []);
  });

  it('tracks what narrows a list', () => {
    assert.equal(isNarrowed(NO_NARROWING), false);
    assert.equal(isNarrowed({ query: ' ', chips: ['a'] }), true);
    assert.deepEqual(toggleChip(toggleChip([], 'a'), 'a'), []);
    assert.ok(cheapestWaits(20, 'flights')?.includes('all 20 flights'));
  });
});

describe('list headings', () => {
  const ticket = (kind: TripTicketOut['kind']) => ({ kind, leg_ids: ['l1', 'l2'] }) as unknown as TripTicketOut;
  const leg = (id: string, assumes: string | null = null) =>
    ({ id, board: { assumes_label: assumes } }) as unknown as TripLegDetail;

  it('says what a listed price is for', () => {
    assert.equal(columnLabel(leg('l1'), ticket('one_way')), 'One way');
    assert.equal(columnLabel(leg('l1'), ticket('multi_city')), 'Shared ticket');
    assert.equal(columnLabel(leg('l1', 'UA 1'), ticket('round_trip')), 'Round trip');
    assert.equal(columnLabel(leg('l2', 'UA 194'), ticket('round_trip')), 'With UA 194');
    assert.equal(columnLabel(leg('l2'), ticket('round_trip')), 'Round trip');
  });

  it('names a day and a cabin', () => {
    assert.equal(legDay('2027-09-18'), 'Sat Sep 18');
    assert.equal(cabinName('premium_economy'), 'Premium economy');
    assert.equal(cabinName(null), 'Economy');
    assert.equal(cabinName('unknown'), '');
  });
});
