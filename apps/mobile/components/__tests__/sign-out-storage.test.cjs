/**
 * Signing out when the phone's secure storage fails (VPT-Q2): the real AuthProvider and
 * sign-in screen over a store whose writes can be made to fail, across restarts.
 */
require('./_setup-rn-mocks.cjs');
const Module = require('module');
const { afterEach, beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const storage = new Map();
/** Which calls fail: (operation, key) => boolean. */
let fails = () => false;
const call = (name, run) => async (key, value) => {
  if (fails(name, key)) throw new Error('keychain');
  return run(key, value);
};
const STUBS = {
  'expo-router': require('./_expo-router-stub.cjs'),
  'expo-status-bar': { StatusBar: () => null },
  'expo-secure-store': {
    getItemAsync: call('get', (k) => storage.get(k) ?? null),
    setItemAsync: call('set', (k, v) => void storage.set(k, v)),
    deleteItemAsync: call('delete', (k) => void storage.delete(k)),
  },
  'expo-apple-authentication': {
    isAvailableAsync: async () => true,
    signInAsync: async () => ({ authorizationCode: 'code' }),
    AppleAuthenticationScope: { EMAIL: 1 },
  },
  'expo-auth-session/providers/google': { useIdTokenAuthRequest: () => [null, null, async () => ({ type: 'cancel' })] },
  'expo-web-browser': { maybeCompleteAuthSession() {} },
};
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return STUBS[request] ?? load.call(this, request, ...rest);
};

const { AppState, Platform, Settings } = require('react-native');
const { AuthProvider, useAuth } = require('../../lib/auth/index.tsx');
const { ThemeProvider } = require('../../lib/theme/index.tsx');
const SignInScreen = require('../../app/(auth)/sign-in.tsx').default;

const h = React.createElement;
const realFetch = globalThis.fetch;
const realOS = Platform.OS;
const person = (id) => ({ id, email: `${id}@example.com`, email_notifications_enabled: true });
let auth;
let screen;
let online;
let calls;
let refreshed;

const settle = (action) =>
  TestRenderer.act(async () => {
    await action();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
const offered = () => screen.root.findAll((n) => n.props.testID === 'sign-in-finish-sign-out').length > 0;
const restart = async () => {
  if (screen) TestRenderer.act(() => screen.unmount());
  const Grab = () => {
    auth = useAuth();
    return null;
  };
  await settle(() => {
    screen = TestRenderer.create(h(ThemeProvider, null, h(AuthProvider, null, h(SignInScreen), h(Grab))));
  });
};

beforeEach(async () => {
  storage.clear();
  storage.set('vpt.auth.accessToken', 'A-access');
  storage.set('vpt.auth.refreshToken', 'A-refresh');
  storage.set('vpt.auth.user', JSON.stringify(person('A')));
  Settings.set({ vptSignedOut: 0 });
  Platform.OS = 'ios';
  fails = () => false;
  online = true;
  calls = [];
  refreshed = Promise.resolve();
  process.env.EXPO_PUBLIC_API_URL = 'https://api.test';
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(String(url)).pathname;
    if (!online) throw new Error('offline');
    if (path.endsWith('/auth/options')) return Response.json({ apple: true });
    if (path.endsWith('/apple/mobile-token')) {
      return Response.json({ access_token: 'B-access', refresh_token: 'B-refresh', user: person('B') });
    }
    if (path.endsWith('/auth/refresh')) {
      await refreshed;
      return Response.json({ access_token: 'A2-access', refresh_token: 'A2-refresh' });
    }
    if (path.endsWith('/auth/logout')) calls.push(JSON.parse(init.body).refresh_token);
    return Response.json({});
  };
  screen = null;
  await restart();
  assert.equal(auth.user.id, 'A');
});
afterEach(() => {
  TestRenderer.act(() => screen.unmount());
  globalThis.fetch = realFetch;
  Platform.OS = realOS;
});

const writesFail = (name) => name !== 'get';

it('ends the session on the phone and on the server', async () => {
  await settle(() => auth.signOut());
  assert.deepEqual([...storage.keys()], []);
  assert.deepEqual(calls, ['A-refresh']);
  assert.equal(offered(), false);
  await restart();
  assert.equal(auth.user, null);
});

describe('when the session cannot be erased', () => {
  for (const connected of [true, false]) {
    it(`says so, offers to try again and stays signed out after a restart, online ${connected}`, async () => {
      online = connected;
      fails = writesFail;
      await settle(() => auth.signOut());
      assert.equal(auth.user, null);
      assert.equal(offered(), true);
      assert.equal(storage.size, 3);

      await restart();
      assert.equal(auth.user, null);
      assert.equal(auth.isLoading, false);
      assert.equal(offered(), true);

      // Storage works again by the next start.
      fails = () => false;
      await restart();
      assert.equal(auth.user, null);
      assert.equal(offered(), false);
      assert.deepEqual([...storage.keys()], []);
    });
  }

  it('is finished by the button, or when the app is opened again', async () => {
    for (const finish of [
      () => screen.root.findAll((n) => n.type === 'rn-pressable' && n.props.testID === 'sign-in-finish-sign-out')[0].props.onPress(),
      () => AppState.listeners.forEach((listener) => listener('active')),
    ]) {
      storage.set('vpt.auth.user', 'left');
      fails = writesFail;
      await settle(() => auth.signOut());
      assert.equal(offered(), true);
      fails = () => false;
      await settle(finish);
      assert.equal(offered(), false);
      assert.deepEqual([...storage.keys()], []);
    }
  });
});

describe('the next person to sign in', () => {
  it('replaces a session that could not be erased, and keeps theirs', async () => {
    fails = writesFail;
    await settle(() => auth.signOut());
    fails = () => false;
    await settle(() => auth.signIn('apple'));
    assert.equal(auth.user.id, 'B');
    assert.equal(auth.signOutPending, false);
    await settle(() => auth.finishSignOut());
    await restart();
    assert.equal(auth.user.id, 'B');
  });

  it('is never followed by the last one when theirs could not be saved', async () => {
    fails = writesFail;
    await settle(() => auth.signOut());
    await settle(() => auth.signIn('apple'));
    assert.equal(auth.user.id, 'B');
    await restart();
    assert.equal(auth.user, null);
  });

  it('is not mixed with the last one when only part of theirs was saved', async () => {
    await settle(() => auth.signOut());
    fails = (name, key) => name === 'set' && key.endsWith('.user');
    await settle(() => auth.signIn('apple'));
    assert.equal(auth.user.id, 'B');
    assert.deepEqual([...storage.keys()], []);
  });
});

it('a refresh that answers after signing out saves nothing', async () => {
  let answer;
  refreshed = new Promise((resolve) => (answer = resolve));
  const refreshing = auth.refresh();
  await settle(() => auth.signOut());
  await settle(async () => {
    answer();
    assert.equal(await refreshing, false);
  });
  await restart();
  assert.equal(auth.user, null);
});

describe('on Android, where a write can be reported as done and never reach the disk', () => {
  beforeEach(() => {
    Platform.OS = 'android';
  });

  it('does not take blanking for erasing', async () => {
    fails = (name) => name === 'delete';
    await settle(() => auth.signOut());
    assert.equal(offered(), true);
  });

  it('asks the server again until it ended the session', async () => {
    online = false;
    fails = writesFail;
    await settle(() => auth.signOut());
    assert.deepEqual(calls, []);
    online = true;
    await settle(() => auth.finishSignOut());
    await settle(() => auth.finishSignOut());
    assert.deepEqual(calls, ['A-refresh']);
  });
});

it('ends the leftover session on the server after a restart', async () => {
  online = false;
  fails = writesFail;
  await settle(() => auth.signOut());
  online = true;
  await restart();
  assert.equal(auth.user, null);
  assert.deepEqual(calls, ['A-refresh']);
});

it('asks nothing on web, which has no secure storage', async () => {
  Platform.OS = 'web';
  fails = () => true;
  await settle(() => auth.signOut());
  assert.equal(offered(), false);
});
