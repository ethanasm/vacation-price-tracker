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

const AUTH = require.resolve('../../lib/auth');
require.cache[AUTH] = { id: AUTH, filename: AUTH, loaded: true, exports: { useAuth: () => ({ user: me, isLoading: false }) } };

const { it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { AI_SHARING } = require('../../lib/ai-sharing.ts');
const { ApiError } = require('../../lib/api/errors.ts');
const router = require('./_expo-router-stub.cjs');
const TripChatScreen = require('../../app/trip/[id]/chat.tsx').default;

const sse = (...chunks) => ({ body: null, text: async () => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') });
const DONE = { type: 'done', thread_id: 'c1' };
const toolRan = (name, result) => [
  { type: 'tool_call', tool_call: { name } },
  { type: 'tool_result', tool_result: { name, result, success: true } },
];

let me;
let sent;
let tripReads;
let dismissed;
beforeEach(() => {
  sent = [];
  tripReads = 0;
  dismissed = 0;
  router.params = { id: 't1' };
  router.useRouter().dismissAll = () => { dismissed += 1; };
  me = { id: 'u1', email: 'a@b.c', ai_sharing_allowed: true };
  Object.assign(api, {
    getMe: async () => me,
    // The permission card of the old design.
    getFeatures: async () => ({ multi_city_trips: true, journeys_v2: false }),
    updatePreferences: async (prefs) => {
      me = { ...me, ...prefs };
      return me;
    },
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
const hosts = (r, testID) => r.root.findAll((n) => typeof n.type === 'string' && n.props.testID === testID);
async function press(r, testID) {
  TestRenderer.act(() => hosts(r, testID)[0].props.onPress());
  await settle();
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

it('asks before anything goes to the AI companies, then sends the question that waited', async () => {
  router.params = { id: 't1', q: 'Should I book now?' };
  me = { ...me, ai_sharing_allowed: null };
  const r = await mount();
  const shown = texts(r).join(' ');
  assert.ok(shown.includes(AI_SHARING.intro) && shown.includes(AI_SHARING.copies));
  for (const item of AI_SHARING.sent) assert.ok(shown.includes(item));
  assert.equal(hosts(r, 'chat-input').length, 0, 'nowhere to type yet');
  assert.deepEqual(sent, []);

  await press(r, 'ai-permission-allow');
  assert.equal(me.ai_sharing_allowed, true);
  assert.equal(sent.length, 1);
});

it('sends nothing after a no, and asks again only when wanted', async () => {
  router.params = { id: 't1', q: 'Should I book now?' };
  me = { ...me, ai_sharing_allowed: null };
  const r = await mount();
  await press(r, 'ai-permission-refuse');
  assert.equal(me.ai_sharing_allowed, false);
  assert.ok(texts(r).includes(AI_SHARING.offTitle));
  assert.deepEqual(sent, []);
  await press(r, 'ai-permission-reconsider');
  assert.equal(hosts(r, 'ai-permission-allow').length, 1);
});

it('keeps asking when the answer could not be saved', async () => {
  me = { ...me, ai_sharing_allowed: null };
  api.updatePreferences = async () => { throw new Error('offline'); };
  const r = await mount();
  await press(r, 'ai-permission-allow');
  assert.equal(hosts(r, 'ai-permission').length, 1);
  assert.deepEqual(sent, []);
});

it('asks again when the server refuses because it was turned off somewhere else', async () => {
  router.params = { id: 't1', q: 'Should I book now?' };
  api.sendChatMessage = async () => {
    me = { ...me, ai_sharing_allowed: false };
    throw new ApiError(403, 'Forbidden', 'Allow it first.', 'https://x.dev/problems/ai-permission-needed');
  };
  const r = await mount();
  // The refusal, then the account read again: more steps than one wait covers on a busy machine.
  await settle();
  assert.ok(texts(r).includes(AI_SHARING.offTitle));
});

it('asks again when AI was turned off while a reply was being written', async () => {
  router.params = { id: 't1', q: 'Should I book now?' };
  api.sendChatMessage = async () => {
    me = { ...me, ai_sharing_allowed: false };
    const chunks = [
      { type: 'tool_call', tool_call: { name: 'list_trips' } },
      { type: 'error', error: 'The assistant is off.', code: 'ai_permission_needed' },
    ];
    return { body: null, text: async () => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') };
  };
  const r = await mount();
  // The refusal, then the account read again: more steps than one wait covers on a busy machine.
  await settle();
  assert.ok(texts(r).includes(AI_SHARING.offTitle));
});

it('offers another try when the answer could not be read', async () => {
  api.getMe = async () => { throw new Error('offline'); };
  const r = await mount();
  assert.equal(hosts(r, 'chat-input').length, 0);
  api.getMe = async () => me;
  await press(r, 'chat-retry');
  assert.equal(hosts(r, 'chat-input').length, 1);
});

it('says once, in plain words, what the assistant is doing', async () => {
  router.params = { id: 't1', q: 'Should I book now?' };
  api.sendChatMessage = async () => {
    const chunks = [
      ...['list_trips', 'get_trip_details', 'get_trip_details'].map((name) => ({ type: 'tool_call', tool_call: { name } })),
      { type: 'content', content: 'Wait.' },
    ];
    return { body: null, text: async () => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') };
  };
  const shown = texts(await mount());
  assert.equal(shown.filter((text) => text === 'Looking at your trips').length, 1);
  assert.equal(shown.filter((text) => text === 'Looking at trip details').length, 1);
  assert.ok(!shown.join(' ').includes('_'));
});

it('keeps the box above the keyboard, though the chat opens as a sheet below the top of the display', async () => {
  const r = await mount();
  const [screen] = r.root.findAll((n) => n.type === 'rn-view' && n.props.onLayout);
  TestRenderer.act(() => screen.props.onLayout({ nativeEvent: { layout: { height: 812 - 62 } } }));
  assert.equal(r.root.findByType('rn-keyboardavoidingview').props.keyboardVerticalOffset, 8 + 62);
});
