/** The trip list when the server can't be reached, and before the saved sign-in has loaded. */
require('./_setup-rn-mocks.cjs');
const Module = require('module');
const React = require('react');
const RN = require('react-native');

const world = {};
const api = {
  listTrips: async () => {
    world.asked.push('trips');
    if (world.down) throw new Error('offline');
    return [{ id: 't1', name: 'Lisbon & Porto' }];
  },
  getFeatures: async () => {
    world.asked.push('features');
    if (world.down) throw new Error('offline');
    return { multi_city_trips: true };
  },
  getInsights: async () => ({ trips: [] }),
};
RN.Alert = { alert: (title) => world.alerts.push(title) };
RN.RefreshControl = function RefreshControl(props) {
  return React.createElement('refresh', props);
};
RN.FlatList = function FlatList({ data, renderItem, refreshControl }) {
  const rows = data.map((item) => React.createElement(React.Fragment, { key: item.id }, renderItem({ item })));
  return React.createElement('list', null, refreshControl, rows);
};
const nothing = () => null;
const STUBS = {
  'expo-router': { useRouter: () => ({ push() {} }) },
  '@/lib/api/provider': { useApiClient: () => api },
  '../lib/api/provider': { useApiClient: () => api },
  '@/lib/auth': { useAuth: () => world.auth },
  '@/components/aurora/settings-cog': { SettingsCog: nothing },
  '@/components/aurora/trip-card': { TripCard: (props) => React.createElement('trip', props) },
  '@/components/aurora/trip-action-sheet': { TripActionSheet: nothing },
  '@/components/aurora/insights-section': { InsightsSection: nothing, InsightsFootnote: nothing },
};
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return STUBS[request] ?? load.call(this, request, ...rest);
};

const { beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { FEATURES_KEY } = require('../../lib/features.ts');
const TripsScreen = require('../../app/(tabs)/index.tsx').default;

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
async function open() {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const el = () =>
    React.createElement(QueryClientProvider, { client }, React.createElement(ThemeProvider, null, React.createElement(TripsScreen)));
  let r;
  await TestRenderer.act(async () => {
    r = TestRenderer.create(el());
    await settle();
  });
  await TestRenderer.act(settle);
  return { r, client, el, close: () => TestRenderer.act(() => r.unmount()) };
}

const SIGNED_IN = { user: { id: 'u1' }, isLoading: false };
beforeEach(() => Object.assign(world, { down: false, asked: [], alerts: [], auth: SIGNED_IN }));

describe('Trip list without a server', () => {
  it('keeps the loaded trips when a refresh fails, and says so', async () => {
    const { r, close } = await open();
    assert.equal(r.root.findAllByType('trip').length, 1);
    world.down = true;
    await TestRenderer.act(async () => {
      r.root.findByType('refresh').props.onRefresh();
      await settle();
    });
    await TestRenderer.act(settle);
    assert.equal(r.root.findAllByType('trip').length, 1);
    assert.deepEqual(world.alerts, ['Refresh failed']);
    close();
  });

  it('keeps asking for the features after a failed read, and stops once it has them', async () => {
    world.down = true;
    const { client, close } = await open();
    const query = client.getQueryCache().find({ queryKey: FEATURES_KEY });
    const { state } = query;
    const { options } = query.observers[0];
    assert.equal(state.status, 'error');
    assert.ok(options.refetchInterval({ state }) > 0);
    assert.equal(options.refetchInterval({ state: { status: 'success' } }), false);
    close();
  });

  it('asks for nothing until the saved sign-in has loaded', async () => {
    world.auth = { user: null, isLoading: true };
    const { r, el, close } = await open();
    assert.deepEqual(world.asked, []);
    world.auth = SIGNED_IN;
    await TestRenderer.act(async () => {
      r.update(el());
      await settle();
    });
    assert.deepEqual([...world.asked].sort(), ['features', 'trips']);
    close();
  });
});
