/**
 * The push wiring: which tap opens which trip and when, and that sign-in,
 * foregrounding, token rotation and sign-out reach the server. Everything the
 * component imports from outside is replaced through Module._load, so the test
 * drives the session, the last tapped notification and the OS events directly.
 */
require('./_setup-rn-mocks.cjs');
const Module = require('module');
const React = require('react');
const RN = require('react-native');

const world = {};
function reset() {
  Object.assign(world, {
    auth: { user: { id: 'u1' }, isLoading: false },
    segments: ['(tabs)'],
    response: null,
    cleared: 0,
    pushed: [],
    calls: [],
    onAppState: null,
    onRotate: null,
    allowed: true,
  });
}
reset();

const signOut = async () => void world.calls.push('end session');
const api = {
  registerDeviceToken: async (b) => void world.calls.push(`POST ${b.expo_push_token}`),
  unregisterDeviceToken: async (b) => void world.calls.push(`DELETE ${b.expo_push_token}`),
};
const router = { push: (href) => world.pushed.push(href) };
const subscription = (key) => ({ remove: () => (world[key] = null) });

RN.AppState = {
  addEventListener: (_event, fn) => {
    world.onAppState = fn;
    return subscription('onAppState');
  },
};

const STUBS = {
  expo: { isRunningInExpoGo: () => false },
  'expo-notifications': {
    getPermissionsAsync: async () => ({ status: world.allowed ? 'granted' : 'undetermined' }),
    requestPermissionsAsync: () => assert.fail('registration must never prompt'),
    getExpoPushTokenAsync: async ({ devicePushToken }) => ({ data: devicePushToken ? 'rotated' : 'tok' }),
    addPushTokenListener: (fn) => {
      world.onRotate = fn;
      return subscription('onRotate');
    },
    setAutoServerRegistrationEnabledAsync: async (on) => void world.calls.push(`auto-register ${on}`),
    unregisterForNotificationsAsync: async () => void world.calls.push('push off'),
    useLastNotificationResponse: () => world.response,
    clearLastNotificationResponse: () => void (world.cleared += 1),
  },
  'expo-constants': { default: { expoConfig: { extra: { eas: { projectId: 'p' } } } } },
  'expo-router': { useRouter: () => router, useSegments: () => world.segments },
  '@/lib/auth': { useAuth: () => ({ ...world.auth, signOut }) },
  '@/lib/api/provider': { useApiClient: () => api },
};
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return STUBS[request] ?? load.call(this, request, ...rest);
};

const { beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const TestRenderer = require('react-test-renderer');
const {
  NotificationTapHandler,
  PushRegistrationProvider,
  usePushRegistration,
} = require('../push-registration.tsx');

const h = React.createElement;
const tap = (data, actionIdentifier = 'expo.modules.notifications.actions.DEFAULT') => ({
  actionIdentifier,
  notification: { request: { content: { data } } },
});
async function render(element) {
  let r;
  await TestRenderer.act(async () => {
    r = TestRenderer.create(element);
  });
  return r;
}
const settle = (fn) =>
  TestRenderer.act(async () => {
    await fn();
    await new Promise((resolve) => setImmediate(resolve));
  });

beforeEach(reset);

describe('NotificationTapHandler', () => {
  it('opens the trip a server push names, once', async () => {
    world.response = tap({ trip_id: 't1' });
    await render(h(NotificationTapHandler));
    assert.deepEqual(world.pushed, ['/trip/t1']);
    assert.equal(world.cleared, 1);
  });

  it('holds the tap that launched the app until the session is loaded', async () => {
    world.auth = { user: null, isLoading: true };
    world.response = tap({ trip_id: 't1' });
    const r = await render(h(NotificationTapHandler));
    assert.deepEqual(world.pushed, []);
    assert.equal(world.cleared, 0);

    world.auth = { user: { id: 'u1' }, isLoading: false };
    await settle(() => r.update(h(NotificationTapHandler, { key: null })));
    assert.deepEqual(world.pushed, ['/trip/t1']);
  });

  it('holds the tap while the sign-in screen is still up', async () => {
    world.segments = ['(auth)', 'sign-in'];
    world.response = tap({ trip_id: 't1' });
    await render(h(NotificationTapHandler));
    assert.deepEqual(world.pushed, []);
    assert.equal(world.cleared, 0);
  });

  it('opens nothing for Dismiss, and drops the response', async () => {
    world.response = tap({ trip_id: 't1' }, 'dismiss');
    await render(h(NotificationTapHandler));
    assert.deepEqual(world.pushed, []);
    assert.equal(world.cleared, 1);
  });
});

describe('PushRegistrationProvider', () => {
  let push;
  function Grab() {
    push = usePushRegistration();
    return null;
  }
  const app = () => h(PushRegistrationProvider, null, h(Grab));

  it('registers a signed-in user, and nobody when signed out', async () => {
    await render(app());
    assert.deepEqual(world.calls, ['POST tok']);
    reset();
    world.auth = { user: null, isLoading: false };
    await render(app());
    assert.deepEqual(world.calls, []);
    assert.equal(world.onRotate, null);
  });

  it('registers on return to the app once the permission is granted', async () => {
    world.allowed = false;
    await render(app());
    assert.deepEqual(world.calls, []);
    world.allowed = true;
    await settle(() => world.onAppState('active'));
    assert.deepEqual(world.calls, ['POST tok']);
  });

  it('registers the replacement when the OS rotates the token', async () => {
    await render(app());
    await settle(() => world.onRotate({ type: 'ios', data: 'native-2' }));
    assert.deepEqual(world.calls, ['POST tok', 'POST rotated']);
  });

  it('signs out in order: device removed while the session still works, then the rest', async () => {
    await render(app());
    await settle(() => push.signOut());
    assert.deepEqual(world.calls, [
      'POST tok',
      'DELETE tok',
      'auto-register false',
      'push off',
      'end session',
    ]);
    assert.equal(world.cleared, 1);
  });
});
