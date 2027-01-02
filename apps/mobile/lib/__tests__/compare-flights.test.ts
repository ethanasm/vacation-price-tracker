import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  type ChartLine,
  chartLines,
  choiceLabel,
  comparedDays,
  type ComparedSet,
  type CompareOptions,
  difference,
  legNames,
  linesShape,
  optionRows,
  priceOn,
  rowDetails,
  rowFacts,
  showAllLabel,
  spokenDay,
  unbroken,
} from '../compare-flights';

const check = (day: number, hotel: string | null = null, hour = 13) => ({
  id: `c${day}-${hour}`,
  created_at: `2027-07-${String(day).padStart(2, '0')}T${hour}:00:00Z`,
  flight_price: '900',
  hotel_price: hotel,
});
const flight = (leg_id: string, label: string, leaves: string | null, lands: string | null, stops: number | null = 0) => ({
  leg_id,
  key: label,
  label,
  departure_time: leaves && `2027-09-18T${leaves}:00`,
  arrival_time: lands && `2027-09-18T${lands}:00`,
  stops,
  carriers: [label.slice(0, 2)],
});
const delta: ComparedSet = {
  id: 's1',
  slot: 0,
  flights: [flight('l1', 'DL1383', '07:00', '17:28', 1), flight('l2', 'DL2015', null, null, null)],
  prices: { 'c1-13': '800', 'c3-13': '820', 'c3-16': '810' },
};
const names = (code: string) => ({ UA: 'United', DL: 'Delta' })[code] ?? code;
const point = (day: number, value: number) => ({ day: `2027-07-${String(day).padStart(2, '0')}`, label: `Jul ${day}`, value });
const BOX = { width: 324, height: 168, right: 24 };
const daysOf = (lines: ChartLine[]) => linesShape(lines.map((line) => line.points), null, BOX).days;
const leg = (id: string, origin: string, destination: string, key: string | null) => ({
  id,
  position: 0,
  origin,
  destination,
  depart_date: '2027-09-18',
  picked_key: key,
  picked_label: key,
  board: {
    created_at: '2027-07-03T13:00:00Z',
    stale: false,
    options: [{ ...flight(id, 'UA1196', '08:05', '16:20'), price: '900', price_kind: 'from', stop_airports: [], segments: [] }],
  },
});
const LEGS = [leg('l1', 'SFO', 'MCO', 'UA1196'), leg('l2', 'MCO', 'SFO', 'UA2207')];
type Trip = Parameters<typeof chartLines>[0];
const trip = (over: object = {}) => ({ legs: LEGS, compared_flights: [delta], ...over }) as unknown as Trip;

describe('comparedDays', () => {
  it('draws the cheapest check of each day and keeps the last one apart', () => {
    const history = [check(1), check(2), check(3), check(3, null, 16)];
    assert.deepEqual(comparedDays(delta, history, false), { points: [point(1, 800), point(3, 810)], latest: 810 });
    assert.deepEqual(comparedDays({ prices: { 'c3-13': '700', 'c3-16': '750' } }, [...history].reverse(), false), {
      points: [point(3, 700)],
      latest: 750,
    });
    assert.deepEqual(comparedDays({}, history, false), { points: [], latest: null });
  });

  it('adds the hotel of each check, and leaves out a check without one', () => {
    assert.deepEqual(comparedDays(delta, [check(1, '100'), check(3)], true).points, [point(1, 900)]);
    // The tracked total stands on the flights alone then too.
    assert.deepEqual(comparedDays(delta, [check(1)], true).points, [point(1, 800)]);
  });
});

describe('chartLines', () => {
  const tracked = { points: [point(1, 900), point(2, 910), point(3, 905)], price: 905 };

  it('names the tracked flights and the compared ones, on the same 30 days', () => {
    const old = { ...point(1, 1000), day: '2027-05-01' };
    const [mine, other] = chartLines(trip(), { ...tracked, points: [old, ...tracked.points] }, [check(1), check(3)], false, names);
    assert.deepEqual([mine.id, mine.slot, mine.name, mine.airline, mine.latest], [null, -1, 'UA 1196 · UA 2207', 'United', 905]);
    assert.deepEqual(mine.points, tracked.points);
    assert.deepEqual([other.id, other.slot, other.name, other.airline, other.latest], ['s1', 0, 'DL 1383 · DL 2015', 'Delta', 820]);
  });

  it('says so when the line follows the cheapest flights of each day', () => {
    const [mine] = chartLines(trip({ legs: [LEGS[0], leg('l2', 'MCO', 'SFO', null)] }), tracked, [], false, names);
    assert.deepEqual([mine.name, mine.airline, mine.flights], ['Cheapest flights', null, []]);
    assert.equal(chartLines({} as Trip, { points: [], price: null }, [], false, names).length, 1);
  });
});

describe('linesShape', () => {
  it('puts every line on the same days, dashes the days without a price and marks a later start', () => {
    const { days, lines } = linesShape(
      [[point(1, 900), point(2, 910), point(3, 905)], [point(1, 800), point(3, 820)], [point(2, 950), point(3, 940)], []],
      null,
      BOX,
    );
    assert.deepEqual(
      days.map(({ day, x }) => [day, x]),
      [['2027-07-01', 8], ['2027-07-02', 150], ['2027-07-03', 292]],
    );
    const [mine, gappy, late, none] = lines;
    assert.deepEqual([mine.gap, mine.start, mine.solid.match(/M/g)?.length], ['', null, 1]);
    assert.equal(gappy.dots[1], null);
    assert.match(gappy.gap, /^M8 [\d.]+L292 [\d.]+$/);
    assert.ok(!gappy.solid.includes('L'));
    assert.deepEqual(late.start, late.dots[1]);
    assert.deepEqual([none.solid, none.start, none.end], ['', null, null]);
  });

  it('keeps the letters apart and on the chart', () => {
    const close = [900, 901, 902].map((value) => [point(1, value), point(2, value)]);
    for (const last of [500, 1500]) {
      const { lines } = linesShape([...close, [point(1, last), point(2, last)]], null, BOX);
      const places = lines.map((line) => line.badge).sort((a, b) => a - b);
      places.slice(1).forEach((place, i) => assert.ok(place - places[i] >= 18));
      assert.ok(places[0] >= 9 && places[3] <= 159);
    }
  });

  it('draws nothing without a price', () => {
    assert.deepEqual(linesShape([[]], 500, BOX).days, []);
  });
});

describe('the row of a line', () => {
  const lines = chartLines(
    trip(),
    { points: [point(1, 900), point(2, 910), point(3, 905)], price: 907 },
    [check(1), check(3), check(3, null, 16)],
    false,
    names,
  );
  const days = daysOf(lines);

  it('compares whole dollars, as they are shown', () => {
    assert.deepEqual(difference(800, 993), { text: '$193 less', direction: 'down' });
    assert.deepEqual(difference(900.4, 900), { text: 'Same price', direction: 'flat' });
    assert.deepEqual(difference(953, 900), { text: '$53 more', direction: 'up' });
    assert.equal(difference(null, 900), null);
    assert.equal(difference(900, null), null);
  });

  it('shows the price of the last check until a day is pointed at', () => {
    const on = (day: string | null) => lines.map((line) => priceOn(line, days, day));
    assert.deepEqual(on(null), [907, 810]);
    assert.deepEqual(on('2027-07-01'), [900, 800]);
    assert.deepEqual(on('2027-07-02'), [910, null]);
    // Not found on the newest day.
    assert.equal(priceOn({ ...lines[1], points: [point(1, 800)] }, days, null), null);
  });

  it('says what is known of its history', () => {
    assert.deepEqual(lines.map((line) => rowFacts(line, days)), ['Tracked · United', 'Delta · 1 day missing']);
    const facts = (...points: ReturnType<typeof point>[]) => rowFacts({ ...lines[1], points }, days);
    assert.equal(facts(point(2, 800)), 'Delta · since Jul 2');
    assert.equal(facts(point(1, 800)), 'Delta · 2 days missing');
    assert.equal(facts(), 'Delta');
  });

  it('opens to the times of its flights and the lowest price', () => {
    assert.deepEqual(rowDetails(lines[1], legNames(LEGS)), ['Out 7:00 AM to 5:28 PM · 1 stop', 'Back DL 2015', 'Lowest $800 on Jul 1']);
    // A picked flight the list doesn't show now goes by its name.
    assert.deepEqual(rowDetails({ ...lines[0], points: [] }, legNames(LEGS)), ['Out 8:05 AM to 4:20 PM · Nonstop', 'Back UA 2207']);
    const overnight = { ...flight('l1', 'DL1', '22:00', '06:00'), arrival_time: '2027-09-19T06:00:00' };
    assert.deepEqual(rowDetails({ ...lines[1], flights: [overnight], points: [] }, ['Out']), ['Out 10:00 PM to 6:00 AM +1 day · Nonstop']);
  });

  it('keeps a flight on one line, and names the legs of other trips by their airports', () => {
    assert.equal(unbroken('UA 65 + UA 1488 · LH 1'), 'UA\u00a065 + UA\u00a01488 · LH\u00a01');
    assert.deepEqual(legNames([...LEGS, leg('l3', 'SFO', 'LAX', null)]), ['SFO → MCO', 'MCO → SFO', 'SFO → LAX']);
    assert.deepEqual(legNames([LEGS[0]]), ['SFO → MCO']);
  });

  it('reads a day out with every line', () => {
    assert.equal(spokenDay(lines, days[1]), 'Jul 2, tracked $910, A no price');
  });
});

describe('the flights to add', () => {
  const found: CompareOptions = {
    legs: [
      { leg_id: 'l1', flights: [flight('l1', 'DL1383', '07:00', '17:28')] },
      { leg_id: 'l2', flights: [flight('l2', 'DL2015', '12:20', '18:01'), flight('l2', 'DL640', null, null)] },
    ],
    options: [
      { keys: ['DL1383', 'DL2015'], price: '800', check_id: 'k1', priced_at: '2027-07-03T13:00:00Z', first_priced_at: '2027-07-01T13:00:00Z' },
      { keys: ['DL1383', 'DL640'], price: '790', check_id: 'k2', priced_at: '2027-07-03T13:00:00Z', first_priced_at: '2027-07-02T13:00:00Z' },
      { keys: ['DL1383', 'DL9'], price: '700', check_id: 'k3', priced_at: '2027-07-02T13:00:00Z', first_priced_at: '2027-07-01T13:00:00Z' },
    ],
  };
  const chart = { hotels: new Map([['k1', 100], ['k2', 100]]), firstDay: '2027-07-01', checkedDay: '2027-07-03' };

  it('lists each with the hotel, its times and how fresh it is', () => {
    assert.deepEqual(
      optionRows(found, LEGS, [delta], chart).map(({ name, times, price, note, on }) => [name, times, price, note, on?.id]),
      [
        ['DL 1383 · DL 2015', '7:00 AM out · 12:20 PM back', 900, null, 's1'],
        ['DL 1383 · DL 640', '7:00 AM out', 890, 'since Jul 2', undefined],
        ['DL 1383 · DL 9', '7:00 AM out', 700, 'on Jul 2, flights only', undefined],
      ],
    );
    const [multi] = optionRows(found, [LEGS[0], leg('l2', 'MCO', 'LAX', null)], [], { ...chart, hotels: null, firstDay: null });
    assert.deepEqual([multi.times, multi.price, multi.on], ['SFO 7:00 AM · MCO 12:20 PM', 800, null]);
  });

  it('names the choices', () => {
    assert.deepEqual(found.legs[1].flights.map(choiceLabel), ['DL 2015 · 12:20 PM', 'DL 640']);
    assert.equal(showAllLabel(found), 'Show all 3');
    assert.equal(showAllLabel({ ...found, more: true }), 'Show the 3 cheapest');
  });
});
