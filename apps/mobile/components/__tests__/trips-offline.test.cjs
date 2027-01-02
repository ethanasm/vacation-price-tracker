/** The trip list when the server can't be reached, and before the saved sign-in has loaded. */
// React Query never repeats a read where there is no window.
globalThis.window ??= {};
require('./_setup-rn-mocks.cjs');
const Module = require('module');
const React = require('react');
const RN = require('react-native');

const world = {};
const api = {
  listTrips: async () => {
    world.asked.push('trips');
    if (world.down) throw world.failure;
    return world.trips;
  },
  getFeatures: async () => {
    world.asked.push('features');
    if (world.down) throw new Error('offline');
    return { multi_city_trips: true };
  },
  getInsights: async () => ({ trips: [] }),
};
RN.Alert = { alert: (title, body) => world.alerts.push(`${title}. ${body}`) };
RN.RefreshControl = function RefreshControl(props) {
  return React.createElement('refresh', props);
};
RN.FlatList = function FlatList({ data, renderItem, refreshControl }) {
  const rows = data.map((item) => React.createElement(React.Fragment, { key: item.id }, renderItem({ item })));
  return React.createElement('list', null, refreshControl, rows);
};
const nothing = () => null;
const STUBS = {
  'expo-router': {
    useRouter: () => ({ push() {} }),
    useFocusEffect: (effect) => React.useEffect(() => {
      world.blur = effect();
      return world.blur;
    }, [effect]),
  },
  '@/lib/api/provider': { useApiClient: () => api },
  '../lib/api/provider': { useApiClient: () => api },
  '@/lib/auth': { useAuth: () => world.auth },
  '@/components/aurora/settings-cog': { SettingsCog: nothing },
  '@/components/aurora/trip-card': { TripCard: (props) => React.createElement('trip', props) },
  '@/components/aurora/trip-action-sheet': { TripActionSheet: nothing },
  '@/components/journeys/trips-screen': { TripsHome: nothing },
  '@/components/journeys/page-wait': { PageWait: () => React.createElement('wait') },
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
const { NetworkError } = require('../../lib/api/errors.ts');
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
  // The switches, then the old list's own read.
  await TestRenderer.act(settle);
  await TestRenderer.act(settle);
  return { r, client, el, close: () => TestRenderer.act(() => r.unmount()) };
}

const SIGNED_IN = { user: { id: 'u1' }, isLoading: false };
beforeEach(() => Object.assign(world, { failure: new NetworkError('offline'), trips: [{ id: 't1', name: 'Lisbon & Porto' }], down: false, asked: [], alerts: [], auth: SIGNED_IN }));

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
    assert.deepEqual(world.alerts, ['Refresh failed. Check your connection and try again.']);
    close();
  });

  it('does not blame the connection when the server answered with an error', async () => {
    const { r, close } = await open();
    world.down = true;
    world.failure = new Error('500');
    await TestRenderer.act(async () => {
      r.root.findByType('refresh').props.onRefresh();
      await settle();
    });
    assert.deepEqual(world.alerts, ['Refresh failed. Please try again in a moment.']);
    close();
  });

  it('does not alert over another screen', async () => {
    const { r, close } = await open();
    world.down = true;
    await TestRenderer.act(async () => {
      r.root.findByType('refresh').props.onRefresh();
      world.blur();
      await settle();
    });
    assert.deepEqual(world.alerts, []);
    close();
  });

  it('offers Try again, not "No trips yet", when an empty list fails to reload', async () => {
    world.trips = [];
    const { r, client, close } = await open();
    const shows = (text) => JSON.stringify(r.toJSON()).includes(text);
    assert.ok(shows('No trips yet'));
    world.down = true;
    await TestRenderer.act(async () => {
      await client.refetchQueries({ queryKey: ['trips'] });
    });
    await TestRenderer.act(settle);
    assert.ok(!shows('No trips yet'));
    assert.ok(shows('Try again'));
    close();
  });

  it('asks for the features again after a failed read, until it has them', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    world.down = true;
    const { r, client, close } = await open();
    const waits = () => r.root.findAllByType('wait').length === 1;
    const asksAfterWaiting = async () => {
      await TestRenderer.act(async () => {
        t.mock.timers.tick(15_000);
        await settle();
      });
      await TestRenderer.act(settle);
      return world.asked.filter((what) => what === 'features').length;
    };
    assert.equal(client.getQueryState(FEATURES_KEY).status, 'error');
    assert.equal(await asksAfterWaiting(), 2);
    // Neither design is drawn until it is known which one.
    assert.ok(waits());
    world.down = false;
    // The list that opens with the answer reads it once more.
    const asked = await asksAfterWaiting();
    assert.ok(asked >= 3);
    assert.ok(!waits());
    assert.deepEqual(client.getQueryData(FEATURES_KEY), { multi_city_trips: true });
    assert.equal(await asksAfterWaiting(), asked);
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
    assert.deepEqual([...new Set(world.asked)].sort(), ['features', 'trips']);
    close();
  });
});
