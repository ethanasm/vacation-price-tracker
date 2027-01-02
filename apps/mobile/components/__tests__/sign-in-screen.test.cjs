/**
 * A first sign-in on iPhone: the real sign-in screen over the real AuthProvider, with
 * Apple's sheet, Google's page and the server faked.
 */
require('./_setup-rn-mocks.cjs');
const Module = require('module');
const { afterEach, beforeEach, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const storage = new Map();
let google = [null, null, async () => ({ type: 'cancel' })];
const STUBS = {
  'expo-router': require('./_expo-router-stub.cjs'),
  'expo-status-bar': { StatusBar: () => null },
  'expo-secure-store': {
    getItemAsync: async (k) => storage.get(k) ?? null,
    setItemAsync: async (k, v) => void storage.set(k, v),
    deleteItemAsync: async (k) => void storage.delete(k),
  },
  'expo-apple-authentication': {
    isAvailableAsync: async () => true,
    signInAsync: async () => ({ authorizationCode: 'code' }),
    AppleAuthenticationScope: { EMAIL: 1 },
  },
  'expo-auth-session/providers/google': { useIdTokenAuthRequest: () => google },
  'expo-web-browser': { maybeCompleteAuthSession() {} },
};
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return STUBS[request] ?? load.call(this, request, ...rest);
};

const { AuthProvider, useAuth } = require('../../lib/auth/index.tsx');
const { ThemeProvider } = require('../../lib/theme/index.tsx');
const SignInScreen = require('../../app/(auth)/sign-in.tsx').default;

const h = React.createElement;
const realFetch = globalThis.fetch;
const session = { access_token: 'a', refresh_token: 'r', user: { id: 'u1', email: 'me@example.com', email_notifications_enabled: true } };
let answers;
let sent;
let auth;
let screen;

const settle = (action) =>
  TestRenderer.act(async () => {
    action();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
const button = (id) => screen.root.findAll((n) => n.type === 'rn-pressable' && n.props.testID === id)[0];
const press = (id) => settle(() => button(id).props.onPress());

beforeEach(async () => {
  storage.clear();
  sent = [];
  process.env.EXPO_PUBLIC_API_URL = 'https://api.test';
  answers = {
    '/v1/auth/options': [200, { apple: true }],
    '/v1/auth/apple/mobile-token': [200, session],
    '/v1/auth/mobile-token': [200, session],
  };
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(String(url)).pathname;
    const [status, body] = answers[path] ?? [200, {}];
    if (init.body && answers[path]) sent.push([path, JSON.parse(init.body)]);
    return Response.json(body, { status });
  };
  const Grab = () => {
    auth = useAuth();
    return null;
  };
  await settle(() => {
    screen = TestRenderer.create(h(ThemeProvider, null, h(AuthProvider, null, h(SignInScreen), h(Grab))));
  });
});
afterEach(() => {
  TestRenderer.act(() => screen.unmount());
  globalThis.fetch = realFetch;
});

it('goes straight into the app, with no question', async () => {
  await press('sign-in-apple-button');
  assert.deepEqual(sent, [['/v1/auth/apple/mobile-token', { code: 'code' }]]);
  assert.equal(auth.user.id, 'u1');
});

it('shows the new screen when nobody has said which after six seconds', async (t) => {
  TestRenderer.act(() => screen.unmount());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.fetch = () => new Promise(() => {});
  const host = (id) => screen.root.findAll((n) => typeof n.type === 'string' && n.props.testID === id)[0];
  await TestRenderer.act(async () => {
    screen = TestRenderer.create(h(ThemeProvider, null, h(AuthProvider, null, h(SignInScreen))));
  });
  assert.ok(host('welcome-wait'));
  await TestRenderer.act(async () => t.mock.timers.tick(6_000));
  assert.ok(host('welcome'));
});

it('says why a sign-in was refused, and keeps the buttons', async () => {
  answers['/v1/auth/apple/mobile-token'] = [403, { detail: 'access_denied' }];
  await press('sign-in-apple-button');
  assert.equal(auth.user, null);
  assert.match(auth.error, /isn't on the allowlist/);
  assert.ok(button('sign-in-apple-button'));
});

it('links the terms and privacy policy before anything is stored', async () => {
  const RN = require('react-native');
  const before = RN.Linking;
  const opened = [];
  RN.Linking = { ...before, openURL: async (url) => void opened.push(url) };
  try {
    await press('sign-in-privacy');
    await press('sign-in-terms');
  } finally {
    RN.Linking = before;
  }
  assert.deepEqual(opened.map((url) => url.replace(/^.*\//, '')), ['privacy', 'terms']);
});

it('shows the new design once the server has it on, and confirms a deleted account there', async () => {
  const { noteDeleted } = require('../../lib/auth/deleted-note.ts');
  const again = async () => {
    TestRenderer.act(() => screen.unmount());
    await settle(() => {
      screen = TestRenderer.create(h(ThemeProvider, null, h(AuthProvider, null, h(SignInScreen))));
    });
  };
  const has = (id) => screen.root.findAll((n) => typeof n.type === 'string' && n.props.testID === id).length > 0;
  assert.ok(!has('welcome'));
  answers['/v1/auth/options'] = [200, { apple: true, journeys_v2: true }];
  await again();
  assert.ok(has('welcome'));
  assert.ok(button('sign-in-google-button'));
  await press('sign-in-apple-button');
  assert.deepEqual(sent, [['/v1/auth/apple/mobile-token', { code: 'code' }]]);

  noteDeleted(true);
  storage.clear();
  await again();
  assert.ok(!has('sign-in-google-button'));
  await press('sign-in-return');
  assert.ok(button('sign-in-google-button'));
});
