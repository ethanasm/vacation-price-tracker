/** The Settings push toggle: what it shows, and what turning it on does. */
require('./_setup-rn-mocks.cjs');
const Module = require('module');
const React = require('react');
const RN = require('react-native');

const world = {};
const api = {
  updatePreferences: async (prefs) => {
    world.calls.push(prefs);
    return { ...prefs };
  },
};
RN.Alert = { alert: (title) => world.alerts.push(title) };
RN.AppState = { addEventListener: () => ({ remove() {} }) };
const STUBS = {
  'expo-linking': { openSettings: async () => undefined },
  '@/lib/api/provider': { useApiClient: () => api },
  '@/lib/notifications': {
    hasNotificationPermissionAsync: async () => world.allowed,
    ensureNotificationPermissionAsync: async () => (world.allowed = world.answer),
  },
  './push-registration': {
    usePushRegistration: () => ({
      registerDevice: async () => {
        world.calls.push('register');
        return world.registers;
      },
    }),
  },
  './aurora/toggle-row': { ToggleRow: (props) => React.createElement('toggle', props) },
};
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return STUBS[request] ?? load.call(this, request, ...rest);
};

const { beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { PushToggleRow } = require('../push-toggle-row.tsx');

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
async function toggle(enabled) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 }, mutations: { gcTime: 0 } } });
  let r;
  await TestRenderer.act(async () => {
    r = TestRenderer.create(
      React.createElement(QueryClientProvider, { client }, React.createElement(PushToggleRow, { enabled })),
    );
    await settle();
  });
  // React Query's own notification lands after the first act() has flushed.
  await TestRenderer.act(settle);
  const row = () => r.root.findByType('toggle').props;
  return {
    row,
    set: (next) =>
      TestRenderer.act(async () => {
        row().onValueChange(next);
        await settle();
      }),
  };
}

beforeEach(() => Object.assign(world, { allowed: false, answer: true, registers: true, calls: [], alerts: [] }));

describe('PushToggleRow', () => {
  it('reads on only when the account setting and the phone both allow it', async () => {
    assert.equal((await toggle(true)).row().value, false);
    world.allowed = true;
    assert.equal((await toggle(true)).row().value, true);
    assert.equal((await toggle(false)).row().value, false);
  });

  it('turning on asks, saves the setting and registers the phone', async () => {
    const t = await toggle(true);
    await t.set(true);
    assert.deepEqual(world.calls, [{ push_notifications_enabled: true }, 'register']);
    assert.deepEqual(world.alerts, []);
    assert.equal(t.row().value, true);
  });

  it('a refused permission changes nothing and says where to fix it', async () => {
    world.answer = false;
    const t = await toggle(true);
    await t.set(true);
    assert.deepEqual(world.calls, []);
    assert.deepEqual(world.alerts, ['Notifications are off']);
    assert.equal(t.row().value, false);
  });

  it('says so when the phone could not be registered', async () => {
    world.registers = false;
    await (await toggle(true)).set(true);
    assert.deepEqual(world.alerts, ['This device isn’t set up for alerts yet']);
  });

  it('turning off saves the setting without asking for anything', async () => {
    world.allowed = true;
    await (await toggle(true)).set(false);
    assert.deepEqual(world.calls, [{ push_notifications_enabled: false }]);
  });
});
