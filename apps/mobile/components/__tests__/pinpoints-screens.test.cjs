/** A route from Pinpoints (`journeys_v2`), from its link to the New trip form. */
/* eslint-disable no-undef */
globalThis.window ??= {};
require('./_setup-rn-mocks.cjs');

const Module = require('module');
const path = require('path');
const router = require('./_expo-router-stub.cjs');
const React = require('react');
router.useFocusEffect = function useFocusEffect(run) {
  React.useEffect(run, [run]);
};
const go = (name) => (href) => router.pushed.push(`${name} ${href}`);
Object.assign(router.useRouter(), { replace: go('replace'), dismissTo: go('home') });
const opened = [];
const api = {};
let auth;
let params = {};
router.useLocalSearchParams = () => params;
const STUBS = {
  'expo-router': router,
  'expo-status-bar': { StatusBar: () => null },
  '@/lib/auth': { useAuth: () => auth },
  '@/lib/auth/deleted-note': { noteDeleted: () => undefined, wasDeleted: () => false },
  '@/components/use-features': { useFeatures: () => ({ ready: true, known: true, journeysV2: true, compareWeeks: false, multiCityTrips: true }) },
  '@/lib/notifications': {},
  '@/components/push-registration': {},
  '@/components/journeys/welcome': {
    WelcomeScreen: () => React.createElement('rn-text', null, 'Welcome'),
    Provider: ({ name, onPress }) => React.createElement('rn-pressable', { testID: `sign-in-${name}-button`, onPress: () => onPress(name) }),
  },
};
STUBS['./welcome'] = STUBS['@/components/journeys/welcome'];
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
const wayBackStore = require('../../lib/way-back.ts').createWayBackStore(textStorage);
fake('../journeys/form-store.ts', { formStore, textStorage, wayBackStore });
require('react-native').Linking = { openURL: async (url) => void opened.push(url) };

const { it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { ApiError } = require('../../lib/api/errors.ts');
const { emptyTrip } = require('../../lib/new-trip.ts');
const { todayIso } = require('../../lib/trip-form.ts');
const { routeStore, useOwnedRoute } = require('../journeys/route-store.ts');
const { TripsHome } = require('../journeys/trips-screen.tsx');
const { Toasts } = require('../journeys/toast.tsx');
const SignIn = require('../../app/(auth)/sign-in.tsx').default;
const NewTrip = require('../../app/trip/new.tsx').default;

const h = React.createElement;
const TODAY = todayIso();
const BACK = 'https://pinpoints.ethanasm.me/?fly=BOS';
const LINK = `vpt://trip/new?from=pinpoints_ios&origin=BOS&dest=DEN&alliance=STAR_ALLIANCE&nonstop=1&return_to=${encodeURIComponent(BACK)}`;
const MINE = { ...emptyTrip(TODAY), origin: 'SFO', destination: 'MUC', city: 'Munich' };
const arrival = (until) => ({ source: 'pinpoints_ios', until, back: BACK });
const waits = (over = {}) => {
  routeStore.note(LINK);
  routeStore.keep({ ...routeStore.waiting(), ...over });
};

let calls;
let draft;
const shown = [];
beforeEach(async () => {
  calls = [];
  draft = null;
  params = {};
  opened.length = 0;
  router.pushed.length = 0;
  routeStore.keep(null);
  await formStore.forget();
  auth = { user: { id: 'u1' }, journeysV2: true, appleAvailable: true, error: null, signIn: async (name) => void calls.push(['signIn', name]) };
  const note = (name, answer) => async (...args) => {
    calls.push([name, ...args]);
    return answer?.(...args);
  };
  Object.assign(api, {
    drafts: { current: async () => draft, create: note('create', () => ({ trip_id: 'd1' })), discard: note('discard') },
    comparisons: { newest: async () => null },
    listTrips: async () => [],
    getInsights: async () => ({ trips: [] }),
    getPlan: async () => ({ subscriptions_enabled: true, state: 'trial', trips_allowed: 1, until: null }),
    getMe: async () => ({ id: 'u1', locked: false }),
  });
});
afterEach(() => {
  for (const { tree, client } of shown.splice(0)) {
    TestRenderer.act(() => tree.unmount());
    client.clear();
  }
});

const pause = (ms = 25) => TestRenderer.act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
async function show(screen) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { gcTime: 0 } } });
  let tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(h(QueryClientProvider, { client }, h(ThemeProvider, null, screen, h(Toasts))), {
      createNodeMock: () => ({ measureInWindow: () => {}, measureLayout: () => {}, scrollTo: () => {}, focus: () => {} }),
    });
  });
  shown.push({ tree, client });
  const words = (node) => (typeof node === 'string' ? node : (node.children ?? []).map(words).join(' '));
  const host = (id) => tree.root.findAll((n) => typeof n.type === 'string' && n.props.testID === id)[0];
  const all = () => words(tree.root).replace(/\s+/g, ' ');
  /** Waits for what the screen says, not for a time: a busy machine is slow. */
  const until = async (what) => {
    const end = Date.now() + 3000;
    while (!what()) {
      assert.ok(Date.now() < end, `it never came: ${what}; the screen says ${all()}`);
      await pause(10);
    }
  };
  await pause();
  return {
    host,
    all,
    until,
    says: (text) => until(() => all().includes(text)),
    went: (to) => until(() => router.pushed.includes(to)),
    tap: async (id) => {
      await until(() => host(id) && !host(id).props.disabled);
      await TestRenderer.act(async () => void host(id).props.onPress());
      await pause();
    },
    type: (id, text) => TestRenderer.act(async () => void host(id).props.onChangeText(text)),
  };
}

it('shows the route before signing in, and marks it reviewed by doing so', async () => {
  auth.user = null;
  waits();
  const screen = await show(h(SignIn));
  await screen.says('BOS → DEN');
  assert.match(screen.all(), /Star Alliance is a hint/);
  await screen.tap('pinpoints-origin');
  await screen.type('pinpoints-from', 'XXX');
  await screen.tap('pinpoints-save-origin');
  await screen.says('No airport found.');
  await screen.type('pinpoints-from', 'DEN');
  // Leaving the box closes its list, which stands where the problem goes.
  await TestRenderer.act(async () => void screen.host('pinpoints-from').props.onBlur());
  await pause(250);
  await screen.tap('pinpoints-save-origin');
  await screen.says('Choose another airport.');
  await screen.type('pinpoints-from', 'sfo');
  await screen.tap('pinpoints-save-origin');
  await screen.says('SFO → DEN');
  await screen.tap('sign-in-apple-button');
  assert.deepEqual(calls, [['signIn', 'apple']]);
  assert.equal(routeStore.waiting().stage, 'accepted');
});

it('waits for later, comes back, and can be dropped for the welcome screen', async () => {
  auth.user = null;
  waits();
  const screen = await show(h(SignIn));
  await screen.tap('pinpoints-later');
  await screen.says('Resume your trip');
  await screen.tap('pinpoints-resume');
  await screen.says('Your Pinpoints trip');
  await screen.tap('pinpoints-later');
  await screen.tap('pinpoints-discard');
  await screen.says('Welcome');
  await TestRenderer.act(async () => waits());
  await screen.tap('pinpoints-cancel');
  await screen.says('Welcome');
});

it('says that a sign-in failed, and that the half hour is over', async () => {
  auth = { ...auth, user: null, error: 'Google didn’t answer.' };
  waits();
  const failed = await show(h(SignIn));
  await failed.says('Google didn’t answer.');
  await TestRenderer.act(async () => waits({ until: 1 }));
  await failed.says('Start again from Pinpoints');
  await failed.tap('pinpoints-return');
  assert.deepEqual(opened, [BACK]);
  await failed.tap('pinpoints-onward');
  await failed.says('Welcome');
});

it('goes on from the trips list once the account is known to be open', async () => {
  waits({ stage: 'accepted' });
  let locked = true;
  api.getMe = async () => ({ id: 'u1', locked });
  await show(h(TripsHome));
  await pause();
  assert.ok(!router.pushed.some((to) => to.includes('pinpoints')));
  locked = false;
  const list = await show(h(TripsHome));
  await list.went('/trip/new?pinpoints=1');
  params = { pinpoints: '1' };
  const form = await show(h(NewTrip));
  await form.went('replace /trip/new?continue=1');
  const saved = await formStore.savedForm('u1', TODAY);
  assert.deepEqual([saved.form.origin, saved.form.destination, saved.form.stops, saved.form.airlines], ['BOS', 'DEN', 'nonstop', []]);
  assert.equal(saved.arrival.back, BACK);
  assert.ok(!routeStore.waiting());
});

it('asks before it takes an unfinished trip’s place', async () => {
  draft = { trip_id: 'd1', name: 'Munich' };
  waits();
  params = { pinpoints: '1' };
  const answers = [new ApiError(500, 'No', 'Try later.'), new ApiError(404, 'Gone')];
  api.drafts.discard = async () => {
    calls.push(['discard']);
    throw answers.shift();
  };
  const screen = await show(h(NewTrip));
  await screen.tap('pinpoints-review');
  await screen.says('Starting from this route will discard your unsaved trip.');
  await screen.tap('pinpoints-replace');
  await screen.says('Try later.');
  assert.ok(routeStore.waiting());
  await screen.tap('pinpoints-replace');
  await screen.went('replace /trip/new?continue=1');
  assert.equal(calls.length, 2);
});

it('keeps the unfinished trip when asked to', async () => {
  params = { pinpoints: '1' };
  for (const [local, to] of [[true, '/trip/new?continue=1'], [false, '/trip/review']]) {
    await formStore.saveForm('u1', local ? { form: MINE, draftId: null } : null);
    draft = local ? null : { trip_id: 'd1', name: 'Munich' };
    await TestRenderer.act(async () => waits());
    const screen = await show(h(NewTrip));
    await screen.tap('pinpoints-review');
    await screen.tap('pinpoints-keep');
    await screen.went(`replace ${to}`);
    assert.ok(!routeStore.waiting());
  }
  assert.ok(!calls.some(([name]) => name === 'discard'));
});

it('leaves it in the trips list for later, and is over for another account', async () => {
  waits();
  params = { pinpoints: '1' };
  const screen = await show(h(NewTrip));
  await screen.tap('pinpoints-later');
  await screen.went('home /');
  const list = await show(h(TripsHome));
  await list.says('Continue your Pinpoints draft');
  await list.says('BOS → DEN');
  await list.tap('continue-route-row');
  await list.went('/trip/new?pinpoints=1');
  await TestRenderer.act(async () => waits({ owner: 'u2' }));
  const other = await show(h(NewTrip));
  await other.says('Start again from Pinpoints');
  await other.tap('pinpoints-onward');
  assert.ok(!routeStore.waiting());
});

it('stays up when the drafts can’t be read', async () => {
  waits({ stage: 'accepted' });
  params = { pinpoints: '1' };
  api.drafts.current = async () => {
    calls.push(['current']);
    throw new ApiError(503, 'No', 'Try later.');
  };
  const screen = await show(h(NewTrip));
  await screen.says('Try later.');
  await pause();
  assert.equal(calls.length, 1);
  await screen.tap('pinpoints-cancel');
  await screen.went('home /');
});

it('is priced as a Pinpoints draft that ends when the link does', async () => {
  const end = Date.now() + 60_000;
  await formStore.saveForm('u1', { form: MINE, draftId: null, arrival: arrival(end) });
  params = { continue: '1' };
  const list = await show(h(TripsHome));
  await list.says('Continue your Pinpoints draft');
  const screen = await show(h(NewTrip));
  await screen.tap('see-prices');
  await screen.went('home /trip/review');
  const [, sent] = calls.find(([name]) => name === 'create');
  assert.equal(sent.source, 'pinpoints_ios');
  assert.equal(sent.expires_at, new Date(end).toISOString());
  assert.ok(!('continues' in sent));
  // The draft is the trip it becomes, so that trip's page can lead back to the map.
  assert.equal(await wayBackStore.from('d1'), BACK);
});

it('starts again when the route ended or was confirmed already', async () => {
  params = { continue: '1' };
  for (const error of [new ApiError(410, 'Gone'), new ApiError(409, 'Used', 'Used.', 'https://x/draft-confirmation-used')]) {
    await formStore.saveForm('u1', { form: MINE, draftId: null, arrival: arrival(Date.now() + 60_000) });
    api.drafts.create = async () => {
      throw error;
    };
    const screen = await show(h(NewTrip));
    await screen.tap('see-prices');
    await screen.says('Start again from Pinpoints');
    assert.ok(!(await formStore.savedForm('u1', TODAY)));
  }
});

it('is over when opened after the half hour, and out of a new trip’s way', async () => {
  const late = { form: MINE, draftId: null, arrival: arrival(1) };
  await formStore.saveForm('u1', late);
  params = { continue: '1' };
  const old = await show(h(NewTrip));
  await old.says('Start again from Pinpoints');
  await old.tap('pinpoints-onward');
  await old.went('home /');
  await formStore.saveForm('u1', late);
  params = {};
  const fresh = await show(h(NewTrip));
  await fresh.until(() => fresh.host('see-prices'));
  assert.doesNotMatch(fresh.all(), /Munich/);
});

it('is the first known account’s, with or without a plan', async () => {
  const Owner = ({ id }) => {
    useOwnedRoute(id);
    return null;
  };
  waits();
  await show(h(Owner, { id: null }));
  assert.equal(routeStore.waiting().owner, null);
  await show(h(Owner, { id: 'u1' }));
  await show(h(Owner, { id: 'u2' }));
  assert.equal(routeStore.waiting().owner, 'u1');
  await TestRenderer.act(async () => routeStore.forgetOwned());
  assert.ok(!routeStore.waiting());
});

it('discards nothing for a route that ended while the question was up', async () => {
  draft = { trip_id: 'd1', name: 'Munich' };
  await formStore.saveForm('u1', { form: MINE, draftId: null });
  waits({ until: Date.now() + 1500 });
  params = { pinpoints: '1' };
  const screen = await show(h(NewTrip));
  await screen.tap('pinpoints-review');
  await screen.says('Starting from this route will discard your unsaved trip.');
  const use = screen.host('pinpoints-replace').props.onPress;
  const real = Date.now;
  Date.now = () => real() + 5000;
  await TestRenderer.act(async () => void use());
  Date.now = real;
  await pause();
  assert.ok(!calls.some(([name]) => name === 'discard'));
  assert.equal((await formStore.savedForm('u1', TODAY)).form.destination, 'MUC');
  // And without a press, the screen says so by itself.
  await screen.says('Start again from Pinpoints');
});

it('doesn’t come back after a cancel while the drafts load', async () => {
  let answer;
  api.drafts.current = () => new Promise((resolve) => (answer = resolve));
  waits();
  params = { pinpoints: '1' };
  const screen = await show(h(NewTrip));
  await screen.tap('pinpoints-review');
  await screen.tap('pinpoints-cancel');
  await TestRenderer.act(async () => answer(null));
  await pause();
  assert.deepEqual(router.pushed, ['home /']);
  assert.ok(!(await formStore.savedForm('u1', TODAY)));
  assert.ok(!routeStore.waiting());
});

it('keeps a route with only a hotel in the trips list', async () => {
  routeStore.note('vpt://trip/new?from=pinpoints_ios&hotel_city=Denver');
  params = { pinpoints: '1' };
  const start = await show(h(NewTrip));
  assert.ok(!start.host('pinpoints-origin'));
  await start.tap('pinpoints-review');
  await start.went('replace /trip/new?continue=1');
  const list = await show(h(TripsHome));
  await list.says('Continue your Pinpoints draft');
  await list.says('Denver');
  params = { continue: '1' };
  const form = await show(h(NewTrip));
  await form.tap('kind-hotel');
  await pause();
  const saved = await formStore.savedForm('u1', TODAY);
  assert.equal(saved.form.city, 'Denver');
  assert.ok(saved.arrival);
});
