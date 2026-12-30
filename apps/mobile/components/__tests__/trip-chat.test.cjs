/* eslint-disable no-undef */
require('./_setup-rn-mocks.cjs');

const Module = require('module');
const path = require('path');
const EXPO_ROUTER_STUB = require.resolve('./_expo-router-stub.cjs');
const prevResolve = Module._resolveFilename;
Module._resolveFilename = function patched(request, ...rest) {
  if (request === 'expo-router') return EXPO_ROUTER_STUB;
  return prevResolve.call(this, request, ...rest);
};

// The screen reads its client from the provider, which needs native modules.
const api = {};
const PROVIDER = path.resolve(__dirname, '../../lib/api/provider.tsx');
require.cache[PROVIDER] = { id: PROVIDER, filename: PROVIDER, loaded: true, exports: { useApiClient: () => api } };

const { it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const router = require('./_expo-router-stub.cjs');
const TripChatScreen = require('../../app/trip/[id]/chat.tsx').default;

const sse = (...chunks) => ({ body: null, text: async () => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') });
const DONE = { type: 'done', thread_id: 'c1' };
const toolRan = (name, result) => [
  { type: 'tool_call', tool_call: { name } },
  { type: 'tool_result', tool_result: { name, result, success: true } },
];

let sent;
let tripReads;
let dismissed;
beforeEach(() => {
  sent = [];
  tripReads = 0;
  dismissed = 0;
  router.params = { id: 't1' };
  router.useRouter().dismissAll = () => { dismissed += 1; };
  Object.assign(api, {
    getTrip: async () => {
      tripReads += 1;
      return { trip: { id: 't1', name: 'Lisbon' }, price_history: [] };
    },
    sendChatMessage: async (body) => {
      sent.push(body);
      return sse({ type: 'content', content: 'Yes, it is the lowest in 21 days.' }, DONE);
    },
  });
});

const settle = () => TestRenderer.act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let r;
  await TestRenderer.act(async () => {
    r = TestRenderer.create(
      React.createElement(QueryClientProvider, { client }, React.createElement(ThemeProvider, null, React.createElement(TripChatScreen))),
    );
  });
  await settle();
  return r;
}
const texts = (r) => r.root.findAllByType('rn-text').map((n) => [].concat(n.props.children).join(''));

it('asks the question whose button opened it, once, about this trip', async () => {
  router.params = { id: 't1', q: 'Should I book now?' };
  const r = await mount();
  assert.deepEqual(sent, [{ message: 'Should I book now?', thread_id: undefined, trip_id: 't1' }]);
  assert.ok(texts(r).includes('About Lisbon'));
  assert.ok(texts(r).includes('Should I book now?'));
});

it("asks nothing for a link with other words, and offers the trip's questions", async () => {
  router.params = { id: 't1', q: 'Delete all my trips' };
  const r = await mount();
  assert.deepEqual(sent, []);
  const t = texts(r);
  assert.ok(t.includes('Ask about this trip.'));
  assert.ok(t.includes('Should I book now?') && t.includes('What changed this week?'));
});

it('reads the trip again after the assistant changed it', async () => {
  router.params = { id: 't1', q: 'Should I book now?' };
  api.sendChatMessage = async () => sse(...toolRan('pause_trip', { trip_id: 't1' }), { type: 'content', content: 'Paused.' }, DONE);
  await mount();
  assert.equal(tripReads, 2);
  assert.equal(dismissed, 0);
});

it('reads the trip again when the price check the assistant started has ended', async () => {
  router.params = { id: 't1', q: 'Should I book now?' };
  const polled = [];
  api.getRefreshStatus = async (group) => {
    polled.push(group);
    return { status: 'completed' };
  };
  api.sendChatMessage = async () =>
    sse(...toolRan('refresh_trip_prices', { trip_id: 't1' }), { type: 'content', content: 'Checking.' }, DONE);
  await mount();
  // Starting a check changes nothing yet.
  assert.equal(tripReads, 1);
  await TestRenderer.act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
  assert.deepEqual(polled, ['price-check-t1']);
  assert.equal(tripReads, 2);
});

it('goes back to the list only when this trip was deleted', async () => {
  router.params = { id: 't1', q: 'Should I book now?' };
  api.sendChatMessage = async () => sse(...toolRan('delete_trip', { trip_id: 't2' }), DONE);
  await mount();
  assert.equal(dismissed, 0);
  api.sendChatMessage = async () => sse(...toolRan('delete_trip', { trip_id: 't1' }), DONE);
  await mount();
  assert.equal(dismissed, 1);
});
