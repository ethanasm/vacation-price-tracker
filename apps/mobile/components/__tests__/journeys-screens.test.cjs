/** New trip, Review prices and the trips list (`journeys_v2`), from the form to a tracked trip. */
/* eslint-disable no-undef */
globalThis.window ??= {};
require('./_setup-rn-mocks.cjs');

const Module = require('module');
const path = require('path');
const router = require('./_expo-router-stub.cjs');
const React = require('react');
/** What runs when a screen is come back to. */
const focused = new Set();
router.useFocusEffect = function useFocusEffect(run) {
  React.useEffect(() => {
    focused.add(run);
    const stop = run();
    return () => {
      focused.delete(run);
      stop?.();
    };
  }, [run]);
};
router.useRouter().replace = (href) => router.pushed.push(`replace ${href}`);
const api = {};
const STUBS = {
  'expo-router': router,
  'expo-status-bar': { StatusBar: () => null },
  '@/lib/auth': { useAuth: () => ({ user: { id: 'u1', email_notifications_enabled: true } }) },
  '@/components/use-features': { useFeatures: () => ({ ready: true, known: true, journeysV2: true, compareWeeks: true, multiCityTrips: true }) },
  '@/lib/notifications': {},
  '@/components/push-registration': {},
};
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return STUBS[request] ?? load.call(this, request, ...rest);
};
const fake = (file, exports) => {
  const at = path.resolve(__dirname, file);
  require.cache[at] = { id: at, filename: at, loaded: true, exports };
};
fake('../../lib/api/provider.tsx', { useApiClient: () => api });
const { createTripFormStore } = require('../../lib/trip-form-store.ts');
const kept = new Map();
const textStorage = {
  read: async (key) => kept.get(key) ?? null,
  write: async (key, value) => void kept.set(key, value),
  remove: async (key) => void kept.delete(key),
};
const formStore = createTripFormStore(textStorage);
const { createWayBackStore } = require('../../lib/way-back.ts');
const wayBackStore = createWayBackStore(textStorage);
const MAP = 'https://pinpoints.ethanasm.me/?fly=BOS';
fake('../journeys/form-store.ts', { formStore, wayBackStore });

const { it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { ApiError } = require('../../lib/api/errors.ts');
const { addDays } = require('../../lib/compare.ts');
const { emptyTrip } = require('../../lib/new-trip.ts');
const { todayIso } = require('../../lib/trip-form.ts');
const { NewTripScreen } = require('../journeys/new-trip-screen.tsx');
const { ReviewScreen } = require('../journeys/review-screen.tsx');
const { TripsHome } = require('../journeys/trips-screen.tsx');
const { Toasts } = require('../journeys/toast.tsx');

const TODAY = todayIso();
const GO = addDays(TODAY, 60);
const LANDS = addDays(GO, 1);
const BACK = addDays(GO, 8);
const NOW = new Date().toISOString();
const DRAFT = {
  trip_id: 'd1', name: 'Munich', source: 'vpt', origin_airport: 'SFO', destination_code: 'MUC', depart_date: GO, return_date: BACK,
  track_flights: true, track_hotels: true, created_at: NOW, expires_at: new Date(Date.now() + 86_400_000).toISOString(), check: 'done',
};
const option = (label, day, price, lands = day) => ({
  key: label, label, price, price_kind: 'from', departure_time: `${day}T09:15:00`, arrival_time: `${lands}T16:50:00`, duration_minutes: 655,
  stops: 0, stop_airports: [], carriers: [label.slice(0, 2)], segments: [],
});
const leg = (id, from, to, day, options) => ({
  id, position: id === 'l1' ? 0 : 1, origin: from, destination: to, depart_date: day, ticket_id: 'k1', picked_key: null, picked_label: null,
  board: { created_at: NOW, stale: false, assumes_label: null, options },
});
const hotel = (name, price) => ({ id: name, name, price, rating: 4, review_rating: 4.5, address: 'Altstadt', stable_key: `h2:${name}` });
const detail = (over = {}) => ({
  trip: {
    id: 'd1', name: 'd-1', origin_airport: 'SFO', destination_code: 'MUC', depart_date: GO, return_date: BACK, status: 'draft', is_round_trip: true, adults: 2,
    track_flights: true, track_hotels: true, current_flight_price: '1820', current_hotel_price: '1850', total_price: '3670', purchases: [], alert: null, picked_hotel: null,
    flight_prefs: { airlines: [], stops_mode: 'any', cabin: 'economy' }, hotel_prefs: { rooms: 1, adults_per_room: 2, city: 'Munich', check_in: LANDS, check_out: BACK },
    excluded_offers: [], receipt: null,
    tickets: [{ id: 'k1', position: 0, kind: 'round_trip', leg_ids: ['l1', 'l2'], price: '1820', provider: 'searchapi', priced_at: NOW, status: 'ok', fare: null }],
    legs: [leg('l1', 'SFO', 'MUC', GO, [option('UA194', GO, '1820', LANDS)]), leg('l2', 'MUC', 'SFO', BACK, [option('UA195', BACK, '1820')])],
    ...over,
  },
  price_history: [
    { id: 's1', created_at: NOW, flight_price: '1820', hotel_price: '1850', total_price: '3670', flight_basis_key: 'k', flight_offers: [], hotel_offers: [hotel('Hof', '1850'), hotel('Platzl Hotel', '1990')] },
  ],
});
const tracked = (over = {}) => ({
  id: 't1', name: 'Lisbon', origin_airport: 'SFO', destination_code: 'LIS', depart_date: GO, return_date: BACK, status: 'active', is_round_trip: true,
  track_flights: true, track_hotels: true, current_flight_price: '1000', current_hotel_price: '500', total_price: '1500', last_refreshed: NOW,
  purchases: [], receipt: null, alert: { threshold_type: 'trip_total', threshold_value: '0', notify_without_threshold: true }, legs: [], ...over,
});
const refuse = (status, title, extra = {}) => Object.assign(new ApiError(status, title, `${title}.`), extra);

let calls;
let draft;
let onTrack;
const shown = [];
beforeEach(() => {
  calls = [];
  draft = DRAFT;
  onTrack = (pause) => ({ trip_id: 'd1', name: 'Munich', created: true, paused: pause ? { id: pause, name: 'Lisbon' } : null });
  kept.clear();
  router.pushed.length = 0;
  const note = (name, answer) => async (...args) => {
    calls.push([name, ...args]);
    return answer?.(...args);
  };
  Object.assign(api, {
    drafts: {
      current: async () => draft,
      create: note('create', () => DRAFT),
      update: note('update', () => DRAFT),
      check: note('check', () => DRAFT),
      useCheapest: note('useCheapest', () => DRAFT),
      discard: note('discard'),
      track: note('track', (_, pause) => onTrack(pause)),
    },
    comparisons: { newest: async () => null, cost: async () => ({}) },
    getTrip: async () => detail(),
    pickHotel: note('pickHotel', (_, key) => detail({ picked_hotel: key && { key, name: key.slice(3) } })),
    pickFlight: note('pickFlight', () => detail()),
    listTrips: async () => [tracked()],
    updateTripStatus: note('status', () => false),
    getInsights: async () => ({ trips: [] }),
    getPlan: async () => ({ subscriptions_enabled: true, state: 'trial', trips_allowed: 1, until: null }),
    getMe: async () => ({ id: 'u1', email_notifications_enabled: true, push_notifications_enabled: false }),
  });
});
afterEach(() => {
  for (const { tree, client } of shown.splice(0)) {
    TestRenderer.act(() => tree.unmount());
    client.clear();
  }
});

const wait = (ms) => TestRenderer.act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
/** Long enough for a sheet to close and what follows it to run. */
const swap = () => wait(700);
async function show(screen) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { gcTime: 0 } } });
  let tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(
      React.createElement(QueryClientProvider, { client }, React.createElement(ThemeProvider, null, screen, React.createElement(Toasts))),
      { createNodeMock: () => ({ measureInWindow: () => {}, measureLayout: () => {}, scrollTo: () => {}, focus: () => {} }) },
    );
  });
  shown.push({ tree, client });
  await wait(15);
  const words = (node) => (typeof node === 'string' ? node : (node.children ?? []).map(words).join(' '));
  const host = (id) => tree.root.findAll((n) => typeof n.type === 'string' && n.props.testID === id);
  return {
    host,
    focus: () => TestRenderer.act(async () => focused.forEach((run) => run())),
    all: () => words(tree.root).replace(/\s+/g, ' '),
    tap: async (id) => {
      assert.ok(host(id)[0], `no ${id}`);
      await TestRenderer.act(async () => void host(id)[0].props.onPress());
      await wait(10);
    },
    type: async (id, text) => {
      await TestRenderer.act(async () => void host(id)[0].props.onChangeText(text));
      await wait(5);
    },
  };
}
const review = () => show(React.createElement(ReviewScreen));
const form = (mode = 'new') => show(React.createElement(NewTripScreen, { mode }));
const named = (name) => calls.filter(([each]) => each === name);

it('checks a new trip, and keeps the form on the phone until then', async () => {
  draft = null;
  const page = await form();
  await page.tap('see-prices');
  assert.match(page.all(), /Choose both airports/);
  assert.equal(named('create').length, 0);
  await page.type('trip-origin', 'sfo');
  await page.type('trip-destination', 'MUC');
  assert.equal((await formStore.savedForm('u1', TODAY)).form.origin, 'SFO');
  await page.tap('see-prices');
  const [[, body]] = named('create');
  assert.partialDeepStrictEqual(body, { source: 'vpt', name: 'Munich', hotel_prefs: { city: 'Munich' } });
  assert.deepEqual(router.pushed, ['dismissTo /trip/review']);
  assert.equal(await formStore.savedForm('u1', TODAY), null);
});

it('keeps the form through a check that could not start', async () => {
  draft = null;
  await formStore.saveForm('u1', { form: { ...emptyTrip(TODAY), origin: 'SFO', destination: 'MUC', city: 'Munich' }, draftId: null });
  const page = await form('continue');
  api.drafts.create = async () => {
    throw refuse(503, 'Busy');
  };
  await page.tap('see-prices');
  assert.match(page.all(), /Prices unavailable/);
  assert.deepEqual(router.pushed, []);
  assert.equal((await formStore.savedForm('u1', TODAY)).form.destination, 'MUC');
});

it('saves an edited draft in place', async () => {
  const page = await form('draft');
  await page.tap('see-prices');
  assert.equal(named('update')[0][1], 'd1');
  assert.equal(named('create').length, 0);
});

const blocked = (page) => page.host('track-trip')[0].props.accessibilityState.disabled;
const LOST = [{ leg_id: 'l1', label: 'LH459' }, { leg_id: null, label: 'Platzl Hotel' }];

it('names what an edit let go until each has its answer', async () => {
  draft = { ...DRAFT, dropped_picks: LOST };
  const page = await review();
  assert.match(page.all(), /LH459 and Platzl Hotel don't fit your changes/);
  assert.equal(blocked(page), true);
  await page.tap('accept-dropped');
  assert.deepEqual(named('useCheapest'), [['useCheapest', 'd1']]);
  assert.equal(page.host('accept-dropped').length, 0);
  assert.equal(blocked(page), false);
});

it('waits for the draft as the edit left it before it can be tracked', async () => {
  const page = await review();
  assert.equal(blocked(page), false);
  let answer;
  api.drafts.current = () => new Promise((resolve) => (answer = resolve));
  const older = page.focus();
  await older;
  const stale = answer;
  assert.equal(blocked(page), true);
  await page.focus();
  await TestRenderer.act(async () => answer({ ...DRAFT, dropped_picks: LOST }));
  await wait(10);
  // The slower, older answer changes nothing.
  await TestRenderer.act(async () => stale(DRAFT));
  await wait(10);
  assert.equal(page.host('accept-dropped').length, 1);
  assert.equal(blocked(page), true);
});

it('tracks the trip', async () => {
  const page = await review();
  await page.tap('track-trip');
  assert.deepEqual(named('track'), [['track', 'd1', undefined]]);
  assert.deepEqual(router.pushed, ['replace /trip/d1']);
  assert.match(page.all(), /Tracking Munich/);
});

const FULL = refuse(400, 'Full', { pausingHelps: true });
const fullUntilPaused = (then) => (pause) => {
  if (!pause) throw FULL;
  return then(pause);
};

it('pauses the other trip only in the save that tracks this one', async () => {
  const success = onTrack;
  let attempt = 0;
  onTrack = fullUntilPaused((pause) => {
    attempt += 1;
    if (attempt === 1) throw refuse(400, 'No');
    if (attempt === 2) throw new TypeError('Network request failed');
    return success(pause);
  });
  const page = await review();
  await page.tap('track-trip');
  assert.match(page.all(), /Your trial includes one active trip/);
  await page.tap('pause-t1');
  assert.match(page.all(), /Lisbon is still tracked/);
  await page.tap('pause-t1');
  assert.match(page.all(), /We don't know if Lisbon was paused/);
  assert.deepEqual(router.pushed, []);
  await page.tap('pause-t1');
  await swap();
  assert.equal(named('status').length, 0);
  assert.deepEqual(named('track').map(([, , pause]) => pause), [undefined, 't1', 't1', 't1']);
  assert.deepEqual(router.pushed, ['replace /trip/d1']);
  assert.match(page.all(), /Tracking Munich\. Lisbon is paused\./);
});

it('pauses nothing when the review ended while deciding, and starts again with the same trip', async () => {
  onTrack = fullUntilPaused(() => {
    throw refuse(410, 'Ended');
  });
  const page = await review();
  await page.tap('track-trip');
  await page.tap('pause-t1');
  await swap();
  assert.equal(page.host('review-ended').length, 1);
  assert.match(page.all(), /Lisbon is still tracked/);
  assert.equal(named('status').length, 0);
  await page.tap('check-again');
  assert.deepEqual(router.pushed, ['replace /trip/new?continue=1']);
  assert.equal((await formStore.savedForm('u1', TODAY)).form.destination, 'MUC');
  draft = null;
  await wayBackStore.keep('d1', MAP);
  api.drafts.create = async (...args) => {
    calls.push(['create', ...args]);
    return { trip_id: 'd2' };
  };
  await (await form('continue')).tap('see-prices');
  assert.equal(named('create')[0][1].continues, 'd1');
  assert.equal(await wayBackStore.from('d2'), MAP);
});

for (const outcome of [true, false])
it(`resumes a paused trip in another one's place in one save, and says whether that one was paused: ${outcome}`, async () => {
  draft = null;
  api.listTrips = async () => [tracked(), tracked({ id: 't2', name: 'Maui', status: 'paused' })];
  api.updateTripStatus = async (...args) => {
    calls.push(['status', ...args]);
    if (!args[2]) throw FULL;
    return outcome;
  };
  const page = await show(React.createElement(TripsHome));
  assert.match(page.all(), /1 of 1 active/);
  await page.tap('trip-menu-t2');
  await page.tap('menu-track');
  await swap();
  await page.tap('pause-t1');
  await swap();
  assert.deepEqual(named('status'), [
    ['status', 't2', 'active', undefined],
    ['status', 't2', 'active', 't1'],
  ]);
  assert.match(page.all(), /Tracking Maui/);
  assert.equal(/Lisbon is paused/.test(page.all()), outcome);
});

it('hands the way back to a comparison of its dates', async () => {
  draft = null;
  await wayBackStore.keep('ended', MAP);
  const sent = { ...emptyTrip(TODAY), origin: 'SFO', destination: 'MUC', city: 'Munich', flexible: true };
  await formStore.saveForm('u1', { form: { ...sent, first: addDays(TODAY, 60), last: addDays(TODAY, 70) }, draftId: 'ended' });
  const LEFT = { used: 0, left: 2, resets_at: '2027-04-01T12:00:00Z' };
  api.comparisons = { ...api.comparisons, cost: async () => ({ days: 4, repeat: null, blocked: null, comparisons: LEFT }), start: async () => ({ id: 'c9' }) };
  const page = await form('continue');
  // The pause before the cost is asked for, then its answer.
  for (const ms of [290, 20]) await TestRenderer.act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
  await page.tap('start-comparison');
  assert.deepEqual(router.pushed, ['replace /trip/compare']);
  assert.equal(await wayBackStore.from('c9'), MAP);
});

it('shows one highlight behind a whole trip while it is pressed', async () => {
  draft = null;
  const open = tracked();
  api.listTrips = async () => [open];
  const page = await show(React.createElement(TripsHome));
  const hold = (name) => TestRenderer.act(async () => void page.host(`trip-row-${open.id}`)[0].props[name]());
  assert.equal(page.host('press-tint').length, 0);
  await hold('onPressIn');
  assert.equal(page.host('press-tint').length, 1);
  assert.equal(page.host('trip-entry')[0].findAll((n) => n.type === 'rn-view' && n.props.testID === 'press-tint').length, 1);
  await hold('onPressOut');
  assert.equal(page.host('press-tint').length, 0);
});

const billOf = async (over) => {
  draft = null;
  api.listTrips = async () => [tracked(over)];
  const page = await show(React.createElement(TripsHome));
  await page.tap('trip-menu-t1');
  await page.tap('menu-bill');
  await swap();
  return page.all().split('Price breakdown').pop();
};

for (const [where, side, target, status, shown] of [
  ['near its trip alert', 'trip', '3166.75', 'active', ['$1,324.74', '$1,842.50', '$3,167.24']],
  ['near its flight alert', 'flight', '1324.75', 'active', ['$1,324.74', '$1,842.50', '$3,167.24']],
  ['near its hotel alert', 'hotel', '1842.49', 'active', ['$1,324.74', '$1,842.50', '$3,167.24']],
  ['far from its alert', 'trip', '3000', 'active', ['$1,325', '$1,843', '$3,167']],
  ['near its alert while paused', 'trip', '3166.75', 'paused', ['$1,325', '$1,843', '$3,167']],
]) {
  it(`breaks a price ${where} down as the trip page does`, async () => {
    const alert = { threshold_type: `${side}_total`, threshold_value: target, notify_without_threshold: false };
    const bill = await billOf({ current_flight_price: '1324.74', current_hotel_price: '1842.50', total_price: '3167.24', alert, status });
    assert.deepEqual(bill.split('Your alert')[0].match(/\$[\d,]+(\.\d\d)?/g)?.slice(0, 3), shown);
  });
}

it('gives no total while a tracked price is missing', async () => {
  const bill = await billOf({ current_flight_price: null, total_price: '500' });
  assert.match(bill, /No total/);
  assert.equal(bill.match(/\$500/g).length, 1);
});

it('starts empty, and offers another try when the list cannot be read', async () => {
  draft = null;
  api.listTrips = async () => [];
  assert.match((await show(React.createElement(TripsHome))).all(), /Your first trip starts here/);
  api.listTrips = async () => {
    throw refuse(500, 'Down');
  };
  const page = await show(React.createElement(TripsHome));
  api.listTrips = async () => [tracked()];
  await page.tap('retry-load');
  assert.match(page.all(), /Lisbon/);
});
