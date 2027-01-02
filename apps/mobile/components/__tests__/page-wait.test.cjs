/** No screen with two designs draws either before the server has said which, and a wait can be ended. */
/* eslint-disable no-undef */
globalThis.window ??= {};
require('./_setup-rn-mocks.cjs');

const Module = require('module');
const path = require('path');
const router = require('./_expo-router-stub.cjs');
router.Redirect = function Redirect() {
  return null;
};
let features;
let retries;
const STUBS = {
  'expo-router': router,
  'expo-status-bar': { StatusBar: () => null },
  '@/lib/auth': { useAuth: () => ({ user: { id: 'u1' }, isLoading: false, journeysV2: null }) },
  '@/components/use-features': { useFeatures: () => features },
  '@/lib/notifications': {},
  expo: { isRunningInExpoGo: () => true },
  '@/components/push-registration': { usePushRegistration: () => ({}) },
  '@/lib/store': { store: null },
};
// Native modules the screens import and don't touch before they know their design.
const native = (request) => /^(expo|@react-native)/.test(request);
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return STUBS[request] ?? (native(request) ? {} : load.call(this, request, ...rest));
};
const never = () => new Promise(() => {});
const asked = [];
const api = new Proxy({}, { get: (_, name) => (...args) => { asked.push([name, ...args]); return never(); } });
const PROVIDER = path.resolve(__dirname, '../../lib/api/provider.tsx');
require.cache[PROVIDER] = { id: PROVIDER, filename: PROVIDER, loaded: true, exports: { useApiClient: () => api } };

const { afterEach, beforeEach, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { ThemeProvider } = require('../../lib/theme/index.tsx');

const SCREENS = {
  trips: require('../../app/(tabs)/index.tsx').default,
  trip: require('../../app/trip/[id].tsx').default,
  'new trip': require('../../app/trip/new.tsx').default,
  'review prices': require('../../app/trip/review.tsx').default,
  settings: require('../../app/settings.tsx').default,
  plan: require('../../app/subscribe.tsx').default,
};
const SignIn = require('../../app/(auth)/sign-in.tsx').default;

let r;
const open = (Screen) =>
  TestRenderer.act(() => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    r = TestRenderer.create(
      React.createElement(QueryClientProvider, { client }, React.createElement(ThemeProvider, null, React.createElement(Screen))),
    );
  });
const host = (id) => r.root.findAll((n) => typeof n.type === 'string' && n.props.testID === id)[0];

beforeEach(() => {
  retries = 0;
  asked.length = 0;
  router.params = { id: 't1' };
  features = { ready: false, failed: false, journeysV2: false, tripDetailV2: false, retry: () => { retries += 1; } };
});
afterEach(() => TestRenderer.act(() => r.unmount()));

for (const [name, Screen] of Object.entries(SCREENS)) {
  it(`waits on the ${name} screen`, async () => {
    await open(Screen);
    assert.ok(host('page-wait'));
    assert.ok(!host('page-wait-retry'));
  });
}

it('waits on the sign-in screen', async () => {
  await open(SignIn);
  assert.ok(host('welcome-wait'));
});

it('reads the new list while it waits, once', async () => {
  await open(SCREENS.trips);
  assert.deepEqual(asked, [['listTrips', { limit: 50 }]]);
});

it('offers Try again when the server was asked in vain', async () => {
  features.failed = true;
  await open(SCREENS.plan);
  await TestRenderer.act(async () => host('page-wait-retry').props.onPress());
  assert.equal(retries, 1);
});

it('offers Try again when a request hangs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await open(SCREENS.plan);
  await TestRenderer.act(async () => t.mock.timers.tick(8_000));
  assert.ok(host('page-wait-retry'));
});
