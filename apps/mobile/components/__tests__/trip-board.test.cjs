/** The redesigned trip page (`trip_detail_v2`): the board, the itinerary, the lists and the sheets. */
/* eslint-disable no-undef */
require('./_setup-rn-mocks.cjs');

const Module = require('module');
const path = require('path');
const EXPO_ROUTER_STUB = require.resolve('./_expo-router-stub.cjs');
const prevResolve = Module._resolveFilename;
Module._resolveFilename = function patched(request, ...rest) {
  if (request === 'expo-router' || request === 'expo-status-bar') return EXPO_ROUTER_STUB;
  return prevResolve.call(this, request, ...rest);
};
const api = {};
const PROVIDER = path.resolve(__dirname, '../../lib/api/provider.tsx');
require.cache[PROVIDER] = { id: PROVIDER, filename: PROVIDER, loaded: true, exports: { useApiClient: () => api } };
const { createWayBackStore } = require('../../lib/way-back.ts');
const kept = new Map();
const wayBackStore = createWayBackStore({
  read: async (key) => kept.get(key) ?? null,
  write: async (key, value) => void kept.set(key, value),
  remove: async (key) => void kept.delete(key),
});
const FORM_STORE = path.resolve(__dirname, '../journeys/form-store.ts');
require.cache[FORM_STORE] = { id: FORM_STORE, filename: FORM_STORE, loaded: true, exports: { wayBackStore } };

const { it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const RN = require('react-native');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const router = require('./_expo-router-stub.cjs');
router.StatusBar = function StatusBar() {
  return null;
};
const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { TripBoard } = require('../trip-detail/trip-board.tsx');

const option = (number, price, departs, arrives, from, to, more = {}) => ({
  key: number,
  label: number.replace(/(\D+)/, '$1 '),
  price: String(price),
  price_kind: 'from',
  departure_time: departs,
  arrival_time: arrives,
  duration_minutes: 655,
  stops: 0,
  stop_airports: [],
  carriers: [number.slice(0, 2) === 'UA' ? 'United' : 'Lufthansa'],
  priced: null,
  fare_price: null,
  segments: [
    { carrier_code: number.slice(0, 2), flight_number: number, departure_airport: from, arrival_airport: to, departure_time: departs, arrival_time: arrives, duration_minutes: 655 },
  ],
  ...more,
});
const AT = '2027-07-15T13:00:00Z';
const leg = (id, position, origin, destination, date, key, label, options) => ({
  id,
  position,
  origin,
  destination,
  depart_date: date,
  ticket_id: 't1',
  picked_key: key,
  picked_label: label,
  board: { created_at: AT, stale: false, assumes_label: null, options },
});
const trip = (over = {}, ticket = {}) => ({
  id: 'trip1',
  name: 'Munich',
  origin_airport: 'SFO',
  destination_code: 'MUC',
  depart_date: '2027-09-18',
  return_date: '2027-09-26',
  status: 'active',
  track_flights: true,
  track_hotels: true,
  adults: 2,
  is_round_trip: true,
  last_refreshed: AT,
  purchases: [],
  alert: { threshold_type: 'trip_total', threshold_value: '3600' },
  notification_prefs: { threshold_type: 'trip_total', threshold_value: '3600', notify_without_threshold: false, email_enabled: true },
  flight_prefs: { airlines: [], stops_mode: 'any', max_stops: null, cabin: 'economy' },
  hotel_prefs: { rooms: 1, adults_per_room: 2, city: 'Munich', check_in: '2027-09-19', check_out: '2027-09-26' },
  picked_hotel: { key: 'hof', name: 'Bayerischer Hof' },
  legs: [
    leg('l1', 0, 'SFO', 'MUC', '2027-09-18', 'UA194', 'UA 194', [
      option('LH459', 1720, '2027-09-18T15:10:00', '2027-09-19T11:15:00', 'SFO', 'MUC'),
      option('UA194', 1820, '2027-09-18T16:35:00', '2027-09-19T12:30:00', 'SFO', 'MUC'),
    ]),
    leg('l2', 1, 'MUC', 'SFO', '2027-09-26', 'UA195', 'UA 195', [
      option('UA195', 1820, '2027-09-26T11:55:00', '2027-09-26T14:55:00', 'MUC', 'SFO'),
    ]),
  ],
  tickets: [
    { id: 't1', position: 0, kind: 'round_trip', leg_ids: ['l1', 'l2'], price: '1820', cheapest_price: '1640', basis: 'picked', provider: 'searchapi', priced_at: AT, status: 'ok', fare: null, ...ticket },
  ],
  ...over,
});
const hotel = (id, name, price, more = {}) => ({ id, stable_key: id, name, price: String(price), rating: 5, review_rating: 4.7, breakfast: 'included', address: 'Altstadt', ...more });
const hotels = [hotel('motel', 'Motel One', 1420, { rating: 4, review_rating: 4.1, breakfast: 'extra' }), hotel('hof', 'Bayerischer Hof', 1850)];
const check = (day, flight, stay) => ({
  id: day,
  created_at: `${day}T13:00:00Z`,
  flight_price: String(flight),
  hotel_price: String(stay),
  total_price: String(flight + stay),
  provider: 'searchapi',
  flight_offers: [],
  hotel_offers: [],
});
const history = [check('2027-07-15', 1820, 1850), check('2027-07-12', 1860, 1750), check('2027-07-01', 1500, 1650)];

let calls;
const note = (name) => (...args) => void calls.push([name, ...args]);
const props = (over = {}) => ({
  trip: trip(),
  sides: { trackFlights: true, trackHotels: true },
  prices: { total: 3670, flight: 1820, hotel: 1850 },
  old: false,
  checking: false,
  flightHistory: history,
  history,
  hotels,
  hotel: hotels[1],
  pickedHotel: { key: 'hof', name: 'Bayerischer Hof' },
  hotelNote: null,
  nights: 7,
  target: 3600,
  busyLegId: null,
  busy: { hotel: false, refresh: false, remove: false },
  splitNote: null,
  allBought: false,
  deadlines: true,
  purchase: null,
  forSale: {},
  removedNote: null,
  instead: null,
  canBook: () => true,
  dialogOpen: false,
  onPick: note('pick'),
  onGrouping: note('grouping'),
  onPickHotel: note('pickHotel'),
  onRemoveHotel: note('removeHotel'),
  onSaveAlert: async (prefs) => {
    calls.push(['alert', prefs]);
    return true;
  },
  onRefresh: note('refresh'),
  onBook: note('book'),
  onPurchase: note('purchase'),
  onReload: async () => null,
  ...over,
});

const size = RN.useWindowDimensions;
const shown = [];
beforeEach(() => {
  calls = [];
  router.pushed.length = 0;
  Object.assign(api, {
    updateTrip: async (...args) => void calls.push(['rename', ...args]),
    updateTripStatus: async (...args) => void calls.push(['status', ...args]),
    deleteTrip: async (...args) => void calls.push(['delete', ...args]),
  });
});
afterEach(() => {
  RN.useWindowDimensions = size;
  for (const { tree, client } of shown.splice(0)) {
    TestRenderer.act(() => tree.unmount());
    client.clear();
  }
});

const wait = (ms) => TestRenderer.act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
async function show(over = {}, [width, height] = [390, 844]) {
  RN.useWindowDimensions = () => ({ width, height, scale: 2, fontScale: 1 });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { gcTime: 0 } } });
  const page = (p) =>
    React.createElement(QueryClientProvider, { client }, React.createElement(ThemeProvider, null, React.createElement(TripBoard, p)));
  let tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(page(props(over)), {
      createNodeMock: () => ({ measureInWindow: () => {}, measureLayout: () => {}, scrollTo: () => {} }),
    });
  });
  shown.push({ tree, client });
  const host = (id) => tree.root.findAll((n) => typeof n.type === 'string' && n.props.testID === id);
  const words = (node) => (typeof node === 'string' ? node : (node.children ?? []).map(words).join(' '));
  const label = (name) =>
    tree.root.findAll((n) => n.type === 'rn-pressable' && typeof n.props.accessibilityLabel === 'string' && name.test(n.props.accessibilityLabel));
  const says = (name) => tree.root.findAll((n) => n.type === 'rn-pressable' && name.test(words(n)));
  const press = (node) => TestRenderer.act(async () => void node.props.onPress());
  return {
    host,
    label,
    press,
    says,
    update: (p) => TestRenderer.act(async () => tree.update(page(props(p)))),
    text: (id) => words(host(id)[0]).replace(/\s+/g, ' '),
    tap: (id) => press(host(id)[0]),
    type: (id, value) => TestRenderer.act(async () => host(id)[0].props.onChangeText(value)),
  };
}

it('shows the tracked total, its change, the low and the alert', async () => {
  const page = await show();
  const board = page.text('price-board');
  assert.match(page.text('trip-total').replace(/ /g, ''), /\$3,670/);
  assert.match(board, /\$60 since Jul 12/);
  assert.match(board, /30-day low \$3,150 Jul 1 /);
  assert.match(board, /\$70 above \$3,600 target/);
});

for (const [flight, total, status] of [
  [1820.74, '$3,670.74', 'Just below $3,670.75 target'],
  [1820.75, '$3,670.75', 'At target'],
  [1820.76, '$3,670.76', 'Just above $3,670.75 target'],
  [1822, '$3,672', '$1 above $3,670.75 target'],
]) {
  it(`shows ${total} beside an alert at $3,670.75`, async () => {
    const page = await show(
      {
        trip: trip({ alert: { threshold_type: 'trip_total', threshold_value: '3670.75' } }, { price: String(flight) }),
        prices: { total: flight + 1850, flight, hotel: 1850 },
      },
      [320, 568],
    );
    assert.equal(page.text('trip-total').replace(/ /g, ''), total);
    assert.ok(page.text('price-board').includes(status));
    const spoken = page.host('price-board')[0].find((n) => n.type === 'rn-view' && /^Tracked price/.test(n.props.accessibilityLabel));
    assert.ok(spoken.props.accessibilityLabel.includes(`, ${total},`));
  });
}

for (const [type, value, status, side] of [
  ['flight_total', '1820.75', 'Flights just below $1,820.75 target', '$1,820.74'],
  ['hotel_total', '1850.5', 'Hotel just below $1,850.50 target', '$1,850.49'],
]) {
  it(`shows the side a ${type} alert watches to the cent, not the total`, async () => {
    const page = await show({
      trip: trip({ alert: { threshold_type: type, threshold_value: value } }, { price: '1820.74' }),
      prices: { total: 3671.23, flight: 1820.74, hotel: 1850.49 },
    });
    assert.equal(page.text('trip-total').replace(/ /g, ''), '$3,671');
    assert.ok(page.text('price-board').includes(status));
    assert.ok(page.text('itinerary').includes(side));
    assert.ok(!page.text('itinerary').includes(side === '$1,820.74' ? '$1,850.49' : '$1,820.74'));
    await page.tap('open-alert');
    assert.ok(page.text('alert-editor').includes(`Currently ${side}`));
  });
}

it('shows one tracked side to the cent on the board and its row', async () => {
  const page = await show({
    trip: trip({ track_hotels: false, alert: { threshold_type: 'flight_total', threshold_value: '1820.75' } }, { price: '1820.74' }),
    sides: { trackFlights: true, trackHotels: false },
    prices: { total: 1820.74, flight: 1820.74, hotel: null },
  });
  assert.equal(page.text('trip-total').replace(/ /g, ''), '$1,820.74');
  assert.ok(page.text('itinerary').includes('$1,820.74'));
});

it('keeps the cents of the last price while a new pick is checked, and announces no price for a new alert', async () => {
  const prices = { total: 3670.74, flight: 1820.74, hotel: 1850 };
  const near = trip({ alert: { threshold_type: 'trip_total', threshold_value: '3670.75' } }, { price: '1820.74' });
  const page = await show({ prices });
  RN.AccessibilityInfo.announcements.length = 0;
  await page.update({ prices, trip: near });
  assert.equal(page.text('trip-total').replace(/ /g, ''), '$3,670.74');
  assert.deepEqual(RN.AccessibilityInfo.announcements, []);
  await page.update({ prices, trip: near, old: true });
  assert.equal(page.text('trip-total').replace(/ /g, ''), '$3,670.74');
});

it('says why there is no total, and that a last price is being checked', async () => {
  const gone = await show({ trip: trip({}, { status: 'pick_not_found', price: null }), prices: { total: null, flight: null, hotel: 1850 } });
  assert.match(gone.text('price-board'), /No total Choose an available option for a total\./);
  const failed = await show({ trip: trip({}, { status: 'failed', price: null }), prices: { total: null, flight: null, hotel: 1850 } });
  assert.match(failed.text('price-board'), /returns when this fare can be checked/);
  const old = await show({ old: true });
  assert.match(old.text('price-board'), /Checking the ticket price/);
  const spoken = old.host('price-board')[0].find((n) => n.type === 'rn-view' && /^Tracked price/.test(n.props.accessibilityLabel));
  assert.match(spoken.props.accessibilityLabel, /Checking/);
  assert.doesNotMatch(spoken.props.accessibilityLabel, /3,670/);
});

it('tells a VoiceOver reader the new total', async () => {
  const page = await show();
  RN.AccessibilityInfo.announcements.length = 0;
  await page.update({ prices: { total: 3570, flight: 1720, hotel: 1850 } });
  assert.deepEqual(RN.AccessibilityInfo.announcements, ['Trip price $3,570']);
});

it('picks another flight from the list, and holds "Track cheapest" while it is filtered', async () => {
  const page = await show();
  await page.press(page.label(/^Compare 2/)[0]);
  assert.match(page.text('compare-picker'), /SFO → MUC · Sat Sep 18/);
  await page.type('picker-search', 'zzz');
  assert.match(page.text('compare-picker'), /No flights match your filters/);
  assert.equal(page.host('track-cheapest')[0].props.accessibilityState.disabled, true);
  await page.tap('clear-all-filters');
  assert.equal(page.host('picker-search')[0].props.value, '');
  await page.type('picker-search', 'LH');
  assert.match(page.text('narrowed'), /1 of 2 shown/);
  await page.tap('option-LH459');
  assert.deepEqual(calls, [['pick', 'l1', 'LH459']]);
  assert.equal(page.host('compare-picker').length, 0);
});

it('sorts the list and goes back to the cheapest', async () => {
  const page = await show();
  await page.press(page.label(/^Compare 2/)[0]);
  await page.tap('picker-sort');
  const radios = page.host('compare-picker')[0].findAll((n) => n.type === 'rn-pressable' && n.props.accessibilityRole === 'radio');
  assert.ok(radios.length > 1);
  const second = radios[1].props.accessibilityLabel;
  await page.press(radios[1]);
  assert.match(page.host('picker-sort')[0].props.accessibilityLabel, new RegExp(second));
  await page.tap('track-cheapest');
  assert.deepEqual(calls, [['pick', 'l1', null]]);
});

it('closes the list on Back without changing the pick', async () => {
  const page = await show();
  await page.press(page.label(/^Compare 2/)[0]);
  await page.tap('picker-back');
  assert.equal(page.host('compare-picker').length, 0);
  assert.deepEqual(calls, []);
});

it('picks another hotel', async () => {
  const page = await show({}, [1194, 834]);
  await page.press(page.label(/^Compare 2/).at(-1));
  assert.match(page.text('compare-picker'), /Munich hotels · 7 nights/);
  await page.tap('option-motel');
  assert.equal(calls[0][0], 'pickHotel');
  assert.equal(calls[0][1].key, 'motel');
});

it('saves a typed price alert, and keeps it while prices change', async () => {
  const page = await show();
  await page.tap('open-alert');
  await page.type('alert-price', '3550');
  await page.update({ prices: { total: 3570, flight: 1720, hotel: 1850 } });
  assert.equal(page.host('alert-price')[0].props.value, '3550');
  await page.tap('alert-save');
  assert.equal(calls[0][0], 'alert');
  assert.equal(String(calls[0][1].threshold_value), '3550');
});

it('says why an alert price was refused, and saves the corrected one', async () => {
  const page = await show();
  await page.tap('open-alert');
  for (const [typed, line] of [
    ['0', /Enter a price above \$0/],
    ['100000000', /Enter a price up to \$99,999,999/],
    ['1,850,25', /Enter a price like 185\.25 or 185,25/],
  ]) {
    await page.type('alert-price', typed);
    await page.tap('alert-save');
    assert.match(page.text('alert-editor'), line);
  }
  assert.equal(calls.length, 0);
  await page.type('alert-price', '185,25');
  await page.tap('alert-save');
  assert.equal(Number(calls[0][1].threshold_value), 185.25);
});

const receipt = { sides: [], extra_costs: [{ id: 'e', label: 'Airport train', amount: '80' }], tracked_total: '3670', paid_total: '0', extra_costs_total: '80', estimated_total: '3750' };

it('lists added costs under the tracked price, and what it all comes to', async () => {
  const page = await show({ trip: trip({ receipt }) });
  assert.equal(page.text('budget').trim(), 'Airport train $80 Estimated total $3,750 Costs you added don’t change the tracked price or your alert.');
  const waiting = await show({ trip: trip({ receipt }), prices: { total: null, flight: null, hotel: 1850 } });
  assert.doesNotMatch(waiting.text('budget'), /Estimated total/);
  const saving = await show({ trip: trip({ receipt }), busy: { hotel: true, refresh: false, remove: false } });
  assert.doesNotMatch(saving.text('budget'), /Estimated total/);
  const plain = await show();
  assert.equal(plain.host('budget').length, 0);
});

it('names the cabin and has no dialog for the price or its history', async () => {
  const page = await show();
  assert.match(page.text('trip-board'), /2 adults · Economy/);
  await page.tap('open-more');
  assert.equal(page.says(/breakdown|price history/i).length, 0);
});

it('keeps the cents of the target on the chart', async () => {
  const page = await show({ target: 3600.25 });
  assert.match(page.text('price-history'), /Target \$3,600\.25/);
});

it('reads each day on the chart by adjusting it', async () => {
  const page = await show();
  const chart = () => page.host('price-history')[0].props;
  assert.equal(page.host('reading').length, 0);
  assert.match(chart().accessibilityValue.text, /\$3,670/);
  await TestRenderer.act(async () => chart().onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } }));
  assert.match(page.text('reading'), /\$3,610/);
  assert.match(chart().accessibilityValue.text, /\$3,610/);
});

it('reads the day under a finger, and gives way to scrolling', async () => {
  const page = await show();
  const chart = () => page.host('price-history')[0].props;
  const at = (locationX, pageY = 0) => ({ nativeEvent: { locationX, pageX: locationX, pageY } });
  const act = (run) => TestRenderer.act(async () => void run());
  await act(() => chart().onLayout({ nativeEvent: { layout: { width: 342 } } }));
  await act(() => chart().onResponderGrant(at(5)));
  assert.match(page.text('reading'), /Jul 1 \$3,150/);
  await act(() => chart().onResponderMove(at(335)));
  assert.match(page.text('reading'), /\$3,670/);
  await act(() => chart().onResponderRelease());
  assert.equal(page.host('reading').length, 1, 'stays a moment after the finger lifts');
  await act(() => chart().onResponderGrant(at(5)));
  await wait(2700);
  assert.match(page.text('reading'), /Jul 1/, 'a second touch stops the first one’s clock');
  await act(() => chart().onResponderRelease());
  await wait(2700);
  assert.equal(page.host('reading').length, 0);
  await act(() => chart().onResponderGrant(at(335)));
  assert.equal(chart().onResponderTerminationRequest(at(335, 3)), false);
  assert.equal(chart().onResponderTerminationRequest(at(335, 400)), true);
  await act(() => chart().onResponderTerminate());
  assert.equal(page.host('reading').length, 0);
});

it('pauses and deletes from the menu', async () => {
  const page = await show();
  await page.tap('open-more');
  await page.press(page.says(/^Pause tracking/)[0]);
  await wait(20);
  await page.tap('open-more');
  await page.press(page.says(/^Delete trip/)[0]);
  assert.deepEqual(calls.map(([name]) => name), ['status'], 'asks before deleting');
  await page.tap('delete-trip');
  await wait(20);
  assert.deepEqual(calls.map((call) => call.slice(0, 3)), [['status', 'trip1', 'paused'], ['delete', 'trip1']]);
});

it('refreshes from beside the time of the last check', async () => {
  const page = await show();
  assert.match(page.text('last-checked'), /^Checked Jul \d+ at/);
  await page.tap('refresh-prices');
  assert.deepEqual(calls, [['refresh']]);
  const busy = await show({ busy: { hotel: false, refresh: true, remove: false } });
  assert.equal(busy.host('refresh-prices')[0].props.accessibilityState.disabled, true);
  assert.match(busy.text('refresh-prices'), /Checking…/);
  const instead = React.createElement('rn-text', null, 'First check');
  assert.equal((await show({ instead })).host('refresh-prices').length, 0);
  assert.equal((await show({ instead, trip: trip({ status: 'paused' }) })).host('refresh-prices').length, 1);
});

it('opens what the menu leads to once the menu has gone', async () => {
  const page = await show();
  await page.tap('open-more');
  await page.press(page.says(/^Book flights/)[0]);
  assert.deepEqual(calls, []);
  await wait(520);
  assert.deepEqual(calls, [['book', 'flight']]);
});

const bought = { id: 'p1', kind: 'hotel', price: '1850.25', purchased_on: '2027-07-14', label: 'Bayerischer Hof' };

it('marks a side as bought from under it', async () => {
  const page = await show();
  await page.tap('purchase-flight');
  await page.tap('purchase-hotel');
  assert.deepEqual(calls, [['purchase', { step: 'mark', kind: 'flight' }], ['purchase', { step: 'mark', kind: 'hotel' }]]);
});

it('keeps the receipt, the budget and the alert that is left', async () => {
  const page = await show({
    trip: trip({
      purchases: [bought],
      alert: { threshold_type: 'flight_total', threshold_value: '1749.75' },
      reminder_channels: [],
      hotel_cancellation: {
        date: '2099-09-18', time: '18:00:00', time_zone: 'Europe/Berlin', repeated_time: null, cutoff_at: '2099-09-18T16:00:00Z',
        remind: true, revision: 'r1', reminders: [{ hours_before: 72, due_at: '2099-09-15T16:00:00Z', status: 'pending' }],
      },
    }),
    sides: { trackFlights: true, trackHotels: false },
    prices: { total: 1820, flight: 1820, hotel: null },
  });
  assert.match(page.text('price-board'), /Already paid \$1,850\.25 Trip budget \$3,600/);
  assert.match(page.text('price-board'), /Flights under \$1,749\.75/);
  assert.match(page.text('bought-hotel'), /Bayerischer Hof .*Bought Jul 14 · \$1,850\.25/);
  assert.match(page.text('deadline'), /Cancel free until Sep 18, 2099, 6:00 PM .*no reminder can reach you/);
  await page.tap('purchase-hotel');
  await page.tap('cancellation-deadline');
  assert.deepEqual(calls, [['purchase', { step: 'undo', kind: 'hotel' }], ['purchase', { step: 'deadline' }]]);
});

it('shows what everything came to once both are bought', async () => {
  const page = await show({
    trip: trip({ purchases: [bought, { ...bought, id: 'p2', kind: 'flight', price: '1820.50', label: 'UA194 / UA195' }], alert: null }),
    sides: { trackFlights: false, trackHotels: false },
    prices: { total: null, flight: null, hotel: null },
    allBought: true,
  });
  assert.match(page.text('paid-board'), /Trip slot released All bought · Price checks stopped/);
  assert.match(page.text('bought-flight'), /SFO MUC · Sep 18 MUC SFO · Sep 26 UA 194 \/ UA 195/);
  assert.equal(page.host('budget').length, 0);
});

it('leads a trip that began in Pinpoints back to its map, and no other', async () => {
  const back = 'https://pinpoints.ethanasm.me/?fly=BOS';
  const opened = [];
  RN.Linking = { openURL: async (url) => void opened.push(url) };
  assert.equal((await show()).host('return-to-pinpoints').length, 0);
  await wayBackStore.keep('trip1', back);
  const states = [{}, { instead: React.createElement('rn-text', null, 'First check') }, { allBought: true, sides: { trackFlights: false, trackHotels: false } }];
  for (const state of states) await (await show(state)).tap('return-to-pinpoints');
  assert.deepEqual(opened, [back, back, back]);
  await wayBackStore.forget();
});

it('puts Trips and Chat in a bar on a phone and in the band on an iPad', async () => {
  const phone = await show();
  assert.equal(phone.host('board-trips').length, 0);
  await phone.tap('board-tab-chat');
  assert.deepEqual(router.pushed, ['/trip/trip1/chat']);
  const pad = await show({}, [834, 1194]);
  assert.equal(pad.host('board-tab-chat').length, 0);
  assert.equal(pad.host('board-trips').length, 1);
});

it('shows a side that is not tracked nowhere', async () => {
  const page = await show({ sides: { trackFlights: true, trackHotels: false }, prices: { total: 1820, flight: 1820, hotel: null }, hotel: null, hotels: [], pickedHotel: null });
  assert.match(page.text('price-board'), /TRACKED · FLIGHTS \$/);
  assert.doesNotMatch(page.text('itinerary'), /Hotel/);
});

it('names the flight the price is for, not one listed from less', async () => {
  const free = trip();
  free.legs[0] = leg('l1', 0, 'SFO', 'MUC', '2027-09-18', null, null, [
    option('LH459', 1700, '2027-09-18T15:10:00', '2027-09-19T11:15:00', 'SFO', 'MUC'),
    option('UA194', 1820, '2027-09-18T16:35:00', '2027-09-19T12:30:00', 'SFO', 'MUC', { priced: true }),
  ]);
  const page = await show({ trip: free });
  await page.press(page.label(/^Compare 2/)[0]);
  assert.match(page.text('picker-saved'), /Tracking the cheapest: .*UA 194/);
});

it('says nothing is watched once the trip is over', async () => {
  const page = await show({ trip: trip({ status: 'expired' }) });
  assert.match(page.text('price-board'), /ENDED · FLIGHTS \+ HOTEL/);
  assert.match(page.text('price-board'), /Alert ended/);
  assert.match(page.text('trip-board'), /dates have passed/);
  assert.equal(page.host('refresh-prices').length, 0);
});

it('keeps a row open when the iPad turns', async () => {
  const page = await show({}, [834, 1194]);
  await page.press(page.host('row-l1')[0]);
  assert.equal(page.host('details-l1').length, 1);
  RN.useWindowDimensions = () => ({ width: 1194, height: 834, scale: 2, fontScale: 1 });
  await page.update({});
  assert.equal(page.host('details-l1').length, 1);
});

it('sends a VoiceOver reader back to the menu button after booking', async () => {
  const sent = [];
  const { sendAccessibilityEvent } = RN.AccessibilityInfo;
  RN.AccessibilityInfo.sendAccessibilityEvent = (_node, event) => sent.push(event);
  const page = await show({ dialogOpen: true });
  await page.update({ dialogOpen: false });
  await wait(520);
  assert.deepEqual(sent, ['focus']);
  RN.AccessibilityInfo.sendAccessibilityEvent = sendAccessibilityEvent;
});

it('turns the iPhone clock light over the dark band, and back when the page goes', async () => {
  const scheme = RN.useColorScheme;
  RN.useColorScheme = () => 'dark';
  await show();
  assert.equal(router.options.statusBarStyle, 'light');
  RN.useColorScheme = scheme;
  const [{ tree }] = shown;
  TestRenderer.act(() => tree.unmount());
  assert.equal(router.options.statusBarStyle, 'dark');
  shown.length = 0;
});

it('opens the nearby dates when they are offered, and says nothing of them otherwise', async () => {
  assert.equal((await show()).host('compare-nearby').length, 0);
  for (const size of [[390, 844], [1194, 834]]) {
    const page = await show({ nearby: true }, size);
    await page.tap('compare-nearby');
  }
  assert.deepEqual(router.pushed, ['/trip/trip1/nearby', '/trip/trip1/nearby']);
});

const comparedFlight = (leg_id, key) => ({
  leg_id,
  key,
  label: key,
  departure_time: '2027-09-18T07:00:00',
  arrival_time: '2027-09-18T17:30:00',
  stops: 1,
  carriers: ['KL'],
});
const comparedSet = (id, slot, prices, back = 'KL607') => ({
  id,
  slot,
  flights: [comparedFlight('l1', 'KL606'), comparedFlight('l2', back)],
  prices,
});
const comparable = (over = {}) => ({
  saving: null,
  load: async (chosen) => {
    calls.push(['load', chosen]);
    return {
      legs: [
        { leg_id: 'l1', flights: [comparedFlight('l1', 'KL606')] },
        { leg_id: 'l2', flights: ['KL607', 'KL609'].map((key) => comparedFlight('l2', key)) },
      ],
      options: chosen.l1
        ? []
        : ['KL607', 'KL609', 'KL1', 'KL2', 'KL3', 'KL4'].map((back, i) => ({ keys: ['KL606', back], price: String(1640 + i), check_id: '2027-07-15', priced_at: AT, first_priced_at: AT })),
      more: false,
    };
  },
  onAdd: async (keys) => calls.push(['add', keys]) > 0,
  onRemove: async (id) => calls.push(['remove', id]) > 0,
  onTrack: async (id) => calls.push(['track', id]) > 0,
  ...over,
});
const one = comparedSet('s1', 0, { '2027-07-15': '1640', '2027-07-12': '1700' });
const adds = (page) => page.host('add-flights')[0];

it('offers no comparison where flights are not priced as tickets', async () => {
  const page = await show({ compare: null });
  assert.equal(page.host('compare-add').length, 0);
});

it('lists the flights that can be added, and narrows them by flight', async () => {
  const page = await show({ compare: comparable() });
  assert.equal(page.host('compared-flights').length, 0);
  await page.tap('compare-add');
  const options = () => adds(page).findAll((n) => n.type === 'rn-pressable' && n.props.accessibilityRole === 'togglebutton');
  assert.equal(options().length, 5);
  assert.match(options()[0].props.accessibilityLabel, /^KL 606 · KL 607, 7:00 AM out · 7:00 AM back, \$3,490, since Jul 15$/);
  await page.tap('compare-all');
  assert.equal(options().length, 6);
  await page.press(options()[0]);
  await page.tap('filter-1');
  await page.tap('choice-KL609');
  await page.tap('filter-0');
  await page.tap('choice-KL606');
  assert.match(page.text('add-flights'), /No price found for these together/);
  await page.press(page.says(/^Show all flights$/)[0]);
  assert.equal(options().length, 5);
  assert.deepEqual(calls, [
    ['load', {}],
    ['add', ['KL606', 'KL607']],
    ['load', { l2: 'KL609' }],
    ['load', { l2: 'KL609', l1: 'KL606' }],
    ['load', {}],
  ]);
  await page.tap('compare-done');
  assert.equal(page.host('add-flights').length, 0);
});

it('draws a compared set and reads every price of a day', async () => {
  const page = await show({ trip: trip({ compared_flights: [one] }), compare: comparable() });
  const rows = page.text('compared-flights');
  assert.match(rows, /Prices on Jul 15 UA 194 · UA 195 Tracked · .*\$3,670 A KL 606 · KL 607 .*\$3,490 \$180 less/);
  assert.match(page.text('price-board'), /Tracked low \$3,150/);
  const chart = page.host('price-history')[0];
  assert.equal(chart.props.accessibilityValue.text, 'Jul 15, tracked $3,670, A $3,490');
  const step = (actionName) =>
    TestRenderer.act(async () => page.host('price-history')[0].props.onAccessibilityAction({ nativeEvent: { actionName } }));
  await step('decrement');
  assert.match(page.text('compared-flights'), /Prices on Jul 12 .*\$3,610 .*\$3,450 \$160 less/);
  await step('decrement');
  assert.match(page.text('compared-flights'), /Prices on Jul 1 .*\$3,150 .*No price/);
});

it('opens a row, tracks its flights instead, and removes it', async () => {
  const page = await show({ trip: trip({ compared_flights: [one] }), compare: comparable() });
  await page.tap('line-A');
  assert.match(page.text('compared-flights'), /Out 7:00 AM to 5:30 PM · 1 stop .*Lowest \$3,450 on Jul 12 Track these instead/);
  await page.tap('track-these');
  assert.equal(page.host('track-these').length, 0);
  await page.tap('remove-A');
  assert.deepEqual(calls, [['track', 's1'], ['remove', 's1']]);
});

it('holds at three, and changes nothing while one is being saved', async () => {
  const three = [one, comparedSet('s2', 1, {}, 'KL609'), comparedSet('s3', 2, {}, 'KL1')];
  const page = await show({ trip: trip({ compared_flights: three }), compare: comparable() });
  assert.match(page.text('price-board'), /Remove one to add another/);
  const two = await show({ trip: trip({ compared_flights: three.slice(0, 2) }), compare: comparable() });
  await two.tap('compare-add');
  await two.update({ trip: trip({ compared_flights: three }), compare: comparable() });
  assert.match(two.text('add-flights'), /Three at most/);
  calls = [];
  await two.tap('option-KL606|KL2');
  assert.deepEqual(calls.filter(([name]) => name === 'add'), []);
  await two.tap('option-KL606|KL609');
  await two.update({ trip: trip({ compared_flights: three }), compare: comparable({ saving: 's1' }) });
  await two.tap('remove-A');
  assert.deepEqual(calls.filter(([name]) => name === 'remove'), [['remove', 's2']]);
});

it('keeps the compared lines while new flights are priced, without a price for them', async () => {
  const page = await show({ old: true, trip: trip({ compared_flights: [one] }), compare: comparable() });
  assert.match(page.text('compared-flights'), /UA 194 · UA 195 .*No price A KL 606/);
  assert.equal(page.host('compare-add').length, 0);
});

it('says when the flights cannot be read, and tries again', async () => {
  let fail = true;
  const load = async () => {
    if (fail) throw new Error('down');
    return { legs: [], options: [] };
  };
  const page = await show({ compare: comparable({ load }) });
  await page.tap('compare-add');
  assert.match(page.text('add-flights'), /Couldn’t load the flights/);
  fail = false;
  await page.press(page.says(/^Try again$/)[0]);
  assert.match(page.text('add-flights'), /No other prices yet/);
});
