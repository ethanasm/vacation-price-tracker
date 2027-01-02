/** The Best Week Finder and Nearby Dates (`compare_weeks`), from the question to a tracked trip. */
/* eslint-disable no-undef */
globalThis.window ??= {};
require('./_setup-rn-mocks.cjs');

const Module = require('module');
const path = require('path');
const router = require('./_expo-router-stub.cjs');
router.Redirect = function Redirect({ href }) {
  router.pushed.push(`redirect ${href}`);
  return null;
};
router.StatusBar = function StatusBar() {
  return null;
};
const nav = router.useRouter();
nav.dismissTo = (href) => router.pushed.push(`back to ${href}`);
const api = {};
let features = { ready: true, compareWeeks: true };
const STUBS = {
  'expo-router': router,
  'expo-status-bar': router,
  '@/lib/auth': { useAuth: () => ({ user: { id: 'u1' }, isLoading: false }) },
  '@/components/use-features': { useFeatures: () => features },
};
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return STUBS[request] ?? load.call(this, request, ...rest);
};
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
const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { ApiError } = require('../../lib/api/errors.ts');
const { addDays } = require('../../lib/compare.ts');
const { todayIso } = require('../../lib/trip-form.ts');
const { CompareGate } = require('../compare/compare-screen.tsx');

// The window moves with the calendar, so it never falls out of what can be searched.
const FIRST = addDays(todayIso(), 60);
const day = (n) => addDays(FIRST, n);
const LEFT = { used: 0, left: 2, resets_at: '2027-04-01T12:00:00Z' };
const SEARCH = {
  origin: 'SFO',
  destination: 'MUC',
  first_day: FIRST,
  last_day: day(3),
  nights: 8,
  adults: 2,
  flight_prefs: { airlines: [], stops_mode: 'any', cabin: 'economy', include_basic_fares: false, include_agency_fares: false },
  hotel: { city: 'Munich', token: 't', name: 'Hof', rooms: 1, adults_per_room: 2 },
};
const week = (n, flights) => ({
  depart: day(n),
  back: day(n + 8),
  status: 'verified',
  reason: null,
  flights: String(flights),
  total: String(flights + 1850),
  fare: { seller: 'United', name: 'Economy', seat: 'free', sold_by_airline: true },
  legs: [],
  hotel: { token: 't', name: 'Hof', check_in: day(n + 1), check_out: day(n + 8), nights: 7, rooms: 1, seller: 'Booking.com', total: '1850' },
  checked_at: '2027-03-01T10:00:00Z',
});
const comparison = (over = {}, weeks = [week(1, 1300), week(2, 1390)]) => ({
  id: 'c1',
  status: 'done',
  search: SEARCH,
  result: {
    days: [0, 1, 2, 3].map((n) => ({ depart: day(n), back: day(n + 8), total: n === 3 ? null : String(3000 + n * 100), status: 'estimated' })),
    weeks,
    stopped: null,
  },
  trips: {},
  comparisons: LEFT,
  ...over,
});
const START = { trip_id: 't1', name: 'Munich', depart: day(0), back: day(8), search: SEARCH, tracked: { total: '3670', nights: 7, checked_at: new Date().toISOString() } };

const MAP = 'https://pinpoints.ethanasm.me/?fly=BOS';
let calls;
const size = RN.useWindowDimensions;
const shown = [];
beforeEach(() => {
  calls = [];
  features = { ready: true, compareWeeks: true };
  router.pushed.length = 0;
  api.comparisons = {
    newest: async () => comparison(),
    nearby: async () => START,
    get: async () => comparison(),
    cost: async (search) => {
      calls.push(['cost', search]);
      return { days: 4, repeat: null, blocked: null, comparisons: LEFT };
    },
    start: async (search) => {
      calls.push(['start', search]);
      return comparison({ id: 'c2' });
    },
    track: async (id, body) => {
      calls.push(['track', id, body]);
      return { trip_id: 'new' };
    },
  };
  api.listTrips = async () => [{ id: 'maui', name: 'Maui', depart_date: '2027-08-20', return_date: '2027-08-27' }];
  api.updateTripStatus = async (...args) => void calls.push(['status', ...args]);
});
afterEach(() => {
  RN.useWindowDimensions = size;
  for (const { tree, client } of shown.splice(0)) {
    TestRenderer.act(() => tree.unmount());
    client.clear();
  }
});

const wait = (ms) => TestRenderer.act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
/** The pause before the cost is asked for, then its answer: what one `act` sets shows after it. */
const costed = async () => {
  await wait(270);
  await wait(15);
};
async function show(tripId = null, [width, height, fontScale = 1] = [390, 844], scrollTo = () => {}) {
  RN.useWindowDimensions = () => ({ width, height, scale: 2, fontScale });
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 }, mutations: { gcTime: 0 } } });
  let tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(
      React.createElement(QueryClientProvider, { client }, React.createElement(ThemeProvider, null, React.createElement(CompareGate, { tripId }))),
      { createNodeMock: () => ({ measureInWindow: () => {}, measureLayout: () => {}, scrollTo }) },
    );
  });
  shown.push({ tree, client });
  await wait(15);
  const words = (node) => (typeof node === 'string' ? node : (node.children ?? []).map(words).join(' '));
  const host = (id) => tree.root.findAll((n) => typeof n.type === 'string' && n.props.testID === id);
  const all = () => words(tree.root).replace(/\s+/g, ' ');
  return {
    host,
    all,
    text: (id) => words(host(id)[0]).replace(/\s+/g, ' '),
    tap: async (id) => {
      await TestRenderer.act(async () => void host(id)[0].props.onPress());
      await wait(5);
    },
    press: async (label) => {
      const [button] = tree.root.findAll((n) => typeof n.type === 'string' && n.props.accessibilityLabel === label);
      await TestRenderer.act(async () => void button.props.onPress());
    },
    find: (test) => tree.root.find((n) => typeof n.type === 'string' && test(n)),
    layout: async (id, across) =>
      TestRenderer.act(async () => void host(id)[0].props.onLayout({ nativeEvent: { layout: { width: across } } })),
  };
}

it('opens on the best verified dates, and tracks them as a trip', async () => {
  const page = await show();
  assert.equal(page.host('week-price')[0].props.accessibilityLabel, '$3,150');
  assert.match(page.text('week-card'), /Verified/);
  assert.match(page.text('top-options'), /2 verified/);
  await wayBackStore.keep('c1', MAP);
  await page.tap('track-week');
  assert.equal(await wayBackStore.from('new'), MAP);
  const [[, id, body]] = calls;
  assert.equal(id, 'c1');
  assert.equal(body.depart, day(1));
  assert.match(body.name, /^Munich · /);
  assert.equal(body.notification_prefs.notify_without_threshold, true);
  assert.deepEqual(router.pushed, ['/trip/new']);
});

it('shows an estimate without letting it be tracked, and goes back to the best', async () => {
  const page = await show();
  await page.tap('unfold-calendar');
  await page.tap(`day-${day(0)}`);
  assert.match(page.text('week-card'), /Estimate.*Only verified dates can be tracked/);
  assert.equal(page.host('track-week').length, 0);
  await page.tap('back-to-best');
  assert.equal(page.host('track-week').length, 1);
});

it('shows the price details', async () => {
  const page = await show();
  await page.tap('open-details');
  assert.match(page.text('price-details'), /Direct from United, Economy · Seat selection included/);
  assert.match(page.text('price-details'), /Sold by Booking.com/);
});

it('asks first when there is nothing yet, and says what it uses before it starts', async () => {
  api.comparisons.newest = async () => null;
  await wayBackStore.keep('t1', MAP);
  const page = await show('t1');
  await costed();
  assert.match(page.text('compare-cost'), /4 departures · Uses 1 comparison 2 comparisons left/);
  assert.equal(calls.filter(([name]) => name === 'start').length, 0);
  await page.tap('start-comparison');
  assert.deepEqual(calls.at(-1), ['start', SEARCH]);
  assert.equal(await wayBackStore.from('c2'), MAP);
  assert.match(page.text('week-card'), /\$520 less than your tracked price/);
});

it('is no longer the trip from Pinpoints once it goes somewhere else', async () => {
  await wayBackStore.keep('c1', MAP);
  for (const [id, destination] of [['same', 'MUC'], ['other', 'LIS']]) {
    api.comparisons.start = async () => comparison({ id, search: { ...SEARCH, destination } });
    const page = await show();
    await page.tap('edit-search');
    await costed();
    await page.tap('start-comparison');
    assert.equal(await wayBackStore.from(id), id === 'same' ? MAP : null);
  }
});

it('asks for both airports before it asks the server anything', async () => {
  api.comparisons.newest = async () => null;
  const page = await show();
  await costed();
  assert.match(page.text('compare-cost'), /Choose both airports/);
  assert.equal(page.host('start-comparison')[0].props.disabled, true);
  assert.deepEqual(calls, []);
});

it("says why it can't start, and that a repeat is free", async () => {
  api.comparisons.cost = async () => ({ days: 4, repeat: null, blocked: 'Too close to your daily limit.', comparisons: LEFT });
  const blocked = await show();
  await blocked.tap('edit-search');
  await costed();
  assert.match(blocked.text('compare-cost'), /Too close to your daily limit/);
  assert.equal(blocked.host('start-comparison')[0].props.disabled, true);
  api.comparisons.cost = async () => ({ days: 4, repeat: 'c1', blocked: null, comparisons: LEFT });
  const repeat = await show();
  await repeat.tap('edit-search');
  await costed();
  assert.match(repeat.text('compare-cost'), /Free repeat/);
  assert.match(repeat.text('start-comparison'), /View recent results/);
});

it('keeps the trip page’s own dates marked, and links back', async () => {
  const page = await show('t1');
  await page.tap('unfold-calendar');
  await page.tap(`day-${day(0)}`);
  assert.match(page.text('week-card'), /Original.*Your original dates stay tracked/);
  await page.tap('original-trip');
  assert.deepEqual(router.pushed, ['back to /trip/t1']);
});

it("leaves out a comparison that isn't of this trip", async () => {
  api.comparisons.newest = async () => comparison({ search: { ...SEARCH, adults: 1 } });
  const page = await show('t1');
  assert.equal(page.host('week-card').length, 0);
  assert.equal(page.host('compare-cost').length, 1);
});

it('offers to pause a trip when the plan is full, then tracks', async () => {
  const track = api.comparisons.track;
  api.comparisons.track = async () => {
    api.comparisons.track = track;
    throw new ApiError(409, 'Full', 'Your plan is full.', undefined, { pausingHelps: true });
  };
  const page = await show();
  await page.tap('track-week');
  await wait(10);
  assert.match(page.text('make-room'), /Your plan is full. Your prices and date comparison stay here/);
  await page.tap('pause-maui');
  await wait(600);
  assert.deepEqual(calls.map(([name]) => name), ['status', 'track']);
  assert.deepEqual(router.pushed, ['/trip/new']);
});

it('says so when tracking is refused for another reason', async () => {
  api.comparisons.track = async () => {
    throw new ApiError(409, 'No', 'These dates were already saved.');
  };
  const page = await show();
  await page.tap('track-week');
  assert.match(page.all(), /These dates were already saved/);
});

it('says what went wrong when it cannot load, and tries again', async () => {
  const newest = api.comparisons.newest;
  api.comparisons.newest = async () => {
    throw new Error('offline');
  };
  const page = await show();
  assert.match(page.all(), /Couldn't reach Vacation Price Tracker/);
  api.comparisons.newest = newest;
  await page.tap('reload');
  await wait(15);
  assert.equal(page.host('week-card').length, 1);
});

it('keeps asking while it runs', async () => {
  const running = comparison({ status: 'running' }, [{ ...week(1, 1300), status: 'checking', total: null }]);
  api.comparisons.newest = async () => running;
  const page = await show();
  assert.match(page.text('top-options'), /Checking options/);
  await wait(3100);
  assert.match(page.text('top-options'), /2 verified/);
});

it('puts the calendar beside the card on a wide screen, open', async () => {
  const page = await show(null, [1194, 834]);
  assert.equal(page.host('unfold-calendar').length, 0);
  assert.equal(page.host(`day-${day(1)}`).length, 1);
  const large = await show(null, [390, 844, 2.5]);
  assert.equal(large.host('week-card').length, 1);
});

it('goes home while the feature is off', async () => {
  features = { ready: true, compareWeeks: false };
  const page = await show();
  assert.equal(page.host('compare-screen').length, 0);
  assert.ok(router.pushed.includes('redirect /'));
});

it('opens a free repeat without starting anything, and reads the cost out', async () => {
  const said = [];
  const announce = RN.AccessibilityInfo.announceForAccessibility;
  RN.AccessibilityInfo.announceForAccessibility = (words) => said.push(words);
  const cost = api.comparisons.cost;
  api.comparisons.cost = async (search) => ({ ...(await cost(search)), repeat: 'c1' });
  api.comparisons.get = async (id) => {
    calls.push(['get', id]);
    return comparison();
  };
  const page = await show();
  await page.tap('edit-search');
  await costed();
  assert.ok(said.some((words) => /^4 departures · /.test(words)), said.join('|'));
  await page.tap('start-comparison');
  assert.deepEqual(calls.filter(([name]) => name !== 'cost'), [['get', 'c1']]);
  assert.ok(said.includes('Recent results. No comparison used.'));
  RN.AccessibilityInfo.announceForAccessibility = announce;
});

it('asks again about a search that is refused for now', async () => {
  const cost = api.comparisons.cost;
  api.comparisons.cost = async (search) => ({ ...(await cost(search)), blocked: "You're already comparing dates." });
  const page = await show();
  await page.tap('edit-search');
  await costed();
  assert.match(page.text('compare-cost'), /already comparing dates.*Check again/);
  api.comparisons.cost = cost;
  await page.tap('retry-cost');
  await wait(15);
  assert.match(page.text('compare-cost'), /Uses 1 comparison/);
});

it('says the month it turned to, and shows a picked Saturday whole on a narrow phone', async () => {
  const said = [];
  const moved = [];
  const announce = RN.AccessibilityInfo.announceForAccessibility;
  RN.AccessibilityInfo.announceForAccessibility = (words) => said.push(words);
  const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
  const saturday = [40, 41, 42, 43, 44, 45, 46].map(day).find((date) => weekday(date) === 6);
  const base = comparison();
  const late = { depart: saturday, back: addDays(saturday, 8), total: '3000', status: 'estimated' };
  api.comparisons.newest = async () => ({ ...base, result: { ...base.result, days: [...base.result.days, late] } });
  const page = await show(null, [320, 568], (to) => moved.push(to.x));
  await page.tap('unfold-calendar');
  await page.layout('calendar-body', 288);
  while (page.host(`day-${saturday}`).length === 0) await page.press('Next month');
  assert.match(said.at(-1), /^[A-Z][a-z]+ \d{4}$/);
  await page.tap(`day-${saturday}`);
  assert.equal(moved.at(-1), 44);
  const title = page.find((n) => n.props.accessibilityRole === 'header' && n.props.accessibilityLiveRegion === 'polite');
  assert.equal(title.props.children, said.at(-1));
  // Scrolled there, the Saturday needs no move. Folded and opened again, the days start from the left.
  page.host('calendar-days')[0].props.onScroll({ nativeEvent: { contentOffset: { x: 60 } } });
  await page.layout('calendar-body', 280);
  assert.equal(moved.at(-1), 60);
  await page.tap('unfold-calendar');
  await page.tap('unfold-calendar');
  await page.layout('calendar-body', 288);
  assert.equal(moved.at(-1), 44);
  RN.AccessibilityInfo.announceForAccessibility = announce;
});
