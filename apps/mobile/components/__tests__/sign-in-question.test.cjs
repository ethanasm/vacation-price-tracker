/**
 * "Create a new account?" on iPhone: the real sign-in screen over the real
 * AuthProvider, with Apple's sheet, Google's page and the server faked.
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

const { AccessibilityInfo, Alert } = require('react-native');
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
  AccessibilityInfo.announcements.length = 0;
  Alert.shown.length = 0;
  process.env.EXPO_PUBLIC_API_URL = 'https://api.test';
  answers = {
    '/v1/auth/options': [200, { apple: true }],
    '/v1/auth/apple/mobile-token': [
      409,
      { type: 'https://x/problems/no-account-yet', ticket: 'ticket', provider: 'apple', email: null },
    ],
    '/v1/auth/mobile-token': [200, session],
    '/v1/auth/new-account/mobile': [200, session],
    '/v1/auth/join': [200, { sign_in_methods: ['google', 'apple'] }],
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
  await press('sign-in-apple-button');
});
afterEach(() => {
  TestRenderer.act(() => screen.unmount());
  globalThis.fetch = realFetch;
});

it('asks before making an account, and says so to VoiceOver', async () => {
  assert.equal(auth.user, null);
  assert.ok(button('new-account-create'));
  assert.match(AccessibilityInfo.announcements[0], /^Create a new account\? No account uses this Apple sign-in yet/);
  await press('new-account-back');
  assert.equal(button('new-account-create'), undefined);
});

it('creates the account when told to', async () => {
  await press('new-account-create');
  assert.deepEqual(sent.at(-1), ['/v1/auth/new-account/mobile', { ticket: 'ticket' }]);
  assert.equal(auth.user.id, 'u1');
});

it('goes back to the buttons once the question is too old', async () => {
  answers['/v1/auth/new-account/mobile'] = [401, {}];
  await press('new-account-create');
  assert.equal(auth.user, null);
  assert.ok(button('sign-in-apple-button'));
});

it('links the terms and privacy policy before anything is stored, asked or not', async () => {
  const RN = require('react-native');
  const before = RN.Linking;
  const opened = [];
  RN.Linking = { ...before, openURL: async (url) => void opened.push(url) };
  try {
    await press('sign-in-privacy');
    await press('new-account-back');
    await press('sign-in-terms');
  } finally {
    RN.Linking = before;
  }
  assert.deepEqual(opened.map((url) => url.replace(/^.*\//, '')), ['privacy', 'terms']);
});
