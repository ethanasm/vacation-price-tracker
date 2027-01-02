/** App Review's sign-in on the real sign-in screen and AuthProvider, with the server faked. */
require('./_setup-rn-mocks.cjs');
const Module = require('module');
const { afterEach, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const STUBS = {
  'expo-router': require('./_expo-router-stub.cjs'),
  'expo-status-bar': { StatusBar: () => null },
  'expo-secure-store': {
    getItemAsync: async () => null,
    setItemAsync: async () => undefined,
    deleteItemAsync: async () => undefined,
  },
  'expo-apple-authentication': { isAvailableAsync: async () => false },
  'expo-auth-session/providers/google': { useIdTokenAuthRequest: () => [null, null, async () => ({ type: 'cancel' })] },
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
const session = {
  access_token: 'a',
  refresh_token: 'r',
  user: { id: 'reviewer-id', email: 'examples@review.invalid', email_notifications_enabled: false },
};
let auth;
let screen;
let sent;

const settle = (action) =>
  TestRenderer.act(async () => {
    action();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
const byId = (id) => screen.root.findAll((n) => typeof n.type === 'string' && n.props.testID === id)[0];
const press = (id) => settle(() => byId(id).props.onPress());

async function open(options, answer = [200, session]) {
  sent = [];
  process.env.EXPO_PUBLIC_API_URL = 'https://api.test';
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/auth/options') return Response.json(options);
    if (path !== '/v1/auth/review') return Response.json({});
    sent.push(JSON.parse(init.body));
    return Response.json(answer[1], { status: answer[0] });
  };
  const Grab = () => {
    auth = useAuth();
    return null;
  };
  await settle(() => {
    screen = TestRenderer.create(h(ThemeProvider, null, h(AuthProvider, null, h(SignInScreen), h(Grab))));
  });
}
async function fill() {
  await settle(() => byId('review-username').props.onChangeText('reviewer'));
  await settle(() => byId('review-password').props.onChangeText('secret'));
}
afterEach(() => {
  TestRenderer.act(() => screen.unmount());
  globalThis.fetch = realFetch;
});

it('is not there while the server has it switched off', async () => {
  await open({ apple: true, review: false });
  assert.ok(byId('sign-in-google-button'));
  assert.equal(byId('sign-in-review-button'), undefined);
});

it('signs in with the username and password, on a phone without Apple sign-in too', async () => {
  await open({ apple: true, review: true });
  await press('sign-in-review-button');
  assert.equal(byId('sign-in-google-button'), undefined);
  assert.equal(byId('review-password').props.secureTextEntry, true);
  await press('review-submit');
  assert.deepEqual(sent, [], 'nothing is sent before both are filled in');
  await fill();
  await press('review-submit');
  assert.deepEqual(sent, [{ username: 'reviewer', password: 'secret' }]);
  assert.equal(auth.user.id, 'reviewer-id');
});

it('says when they are wrong, and goes back to the buttons without the message', async () => {
  await open({ review: true }, [401, {}]);
  await press('sign-in-review-button');
  await fill();
  await press('review-submit');
  assert.equal(auth.user, null);
  assert.match(auth.error, /don't match/);
  await press('review-back');
  assert.equal(auth.error, null);
  assert.ok(byId('sign-in-google-button'));
});
