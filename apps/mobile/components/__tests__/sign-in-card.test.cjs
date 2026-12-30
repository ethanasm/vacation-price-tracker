/** Settings > Sign-in, over the real card with the session and the API client faked. */
require('./_setup-rn-mocks.cjs');
const Module = require('module');
const { beforeEach, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');

let session;
let api;
const STUBS = { '@/lib/auth': { useAuth: () => session }, '@/lib/api/provider': { useApiClient: () => api } };
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return STUBS[request] ?? load.call(this, request, ...rest);
};

const { Alert } = require('react-native');
const { ApiError } = require('../../lib/api/errors.ts');
const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { SignInCard } = require('../sign-in-card.tsx');

const h = React.createElement;
const GOOGLE_ONLY = { id: 'u1', email: 'a@example.com', sign_in_methods: ['google'] };
let queries;

function render(user = GOOGLE_ONLY) {
  let r;
  queries = new QueryClient({ defaultOptions: { mutations: { gcTime: 0 } } });
  TestRenderer.act(() => {
    r = TestRenderer.create(h(QueryClientProvider, { client: queries }, h(ThemeProvider, null, h(SignInCard, { user }))));
  });
  return r;
}
const button = (r, provider) =>
  r.root.findAll((n) => n.type === 'rn-pressable' && n.props.testID === `settings-connect-${provider}`)[0];
const press = (node) =>
  TestRenderer.act(async () => {
    node.props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });

beforeEach(() => {
  Alert.shown.length = 0;
  session = { appleAvailable: true, getProof: async () => 'proof' };
  api = { connectSignIn: async () => ({ ...GOOGLE_ONLY, sign_in_methods: ['google', 'apple'] }) };
});

it('is hidden where Apple is not offered', () => {
  session.appleAvailable = false;
  assert.equal(render().toJSON(), null);
});

it('offers only the missing sign-in, and saves it', async () => {
  const sent = [];
  api.connectSignIn = async (proof) => {
    sent.push(proof);
    return { ...GOOGLE_ONLY, sign_in_methods: ['google', 'apple'] };
  };
  const r = render();
  assert.equal(button(r, 'google'), undefined);
  await press(button(r, 'apple'));
  assert.deepEqual(sent, [{ provider: 'apple', code: 'proof' }]);
  assert.deepEqual(queries.getQueryData(['me']).sign_in_methods, ['google', 'apple']);
  assert.equal(Alert.shown[0][0], 'Apple connected');
});

it('says nothing when the person closes Apple’s sheet', async () => {
  session.getProof = async () => null;
  api.connectSignIn = async () => assert.fail('nothing to send');
  await press(button(render(), 'apple'));
  assert.deepEqual(Alert.shown, []);
});

it('explains a sign-in that belongs to another account', async () => {
  api.connectSignIn = async () => {
    throw new ApiError(409, 'in use', 'in use', 'https://example.com/problems/sign-in-in-use');
  };
  await press(button(render(), 'apple'));
  assert.equal(Alert.shown[0][0], 'Apple was not connected');
  assert.match(Alert.shown[0][1], /has its own Price Tracker account/);
});
