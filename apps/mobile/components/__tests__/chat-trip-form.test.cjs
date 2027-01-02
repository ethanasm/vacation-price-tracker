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

// The screens read their client from the provider, which needs native modules.
const api = {};
const PROVIDER = path.resolve(__dirname, '../../lib/api/provider.tsx');
require.cache[PROVIDER] = { id: PROVIDER, filename: PROVIDER, loaded: true, exports: { useApiClient: () => api } };
const AUTH = path.resolve(__dirname, '../../lib/auth/index.tsx');
require.cache[AUTH] = {
  id: AUTH, filename: AUTH, loaded: true, exports: { useAuth: () => ({ user: { id: 'u1' }, isLoading: false }) },
};

// The redesigned form, which the chat never opens, needs secure storage.
const JOURNEY = path.resolve(__dirname, '../journeys/new-trip-screen.tsx');
require.cache[JOURNEY] = { id: JOURNEY, filename: JOURNEY, loaded: true, exports: { NewTripScreen: () => null } };
// The redesigned chat's own pieces need the phone too, and its switch is off here.
for (const [file, exports] of Object.entries({
  '../journeys/pinpoints-start.tsx': { PinpointsStart: () => null },
  '../journeys/parts.tsx': { PageTitle: () => null },
  '../trip-detail/board-band.tsx': { BoardBand: () => null },
  '../chat/ai-consent.tsx': { AiOptional: () => null },
})) {
  const at = path.resolve(__dirname, file);
  require.cache[at] = { id: at, filename: at, loaded: true, exports };
}

const { it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { ApiError } = require('../../lib/api/errors.ts');
const { addDaysIso, todayIso } = require('../../lib/trip-form.ts');
const router = require('./_expo-router-stub.cjs');
const ChatScreen = require('../../app/(tabs)/chat.tsx').default;
const NewTripScreen = require('../../app/trip/new.tsx').default;

const DEPART = addDaysIso(todayIso(), 30);
const RETURN = addDaysIso(todayIso(), 35);
const sse = (...chunks) => ({ body: null, text: async () => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') });
const FORM = {
  type: 'elicitation',
  elicitation: {
    tool_call_id: 'call_1',
    tool_name: 'create_trip',
    component: 'create-trip-form',
    prefilled: { origin_airport: 'SFO', destination_code: 'HNL', depart_date: DEPART, return_date: RETURN, adults: 2 },
    missing_fields: ['name'],
  },
};

let sent;
let submitted;
let refreshed;
let backs;
beforeEach(() => {
  sent = [];
  submitted = [];
  refreshed = [];
  backs = 0;
  router.pushed.length = 0;
  router.params = {};
  router.useRouter().back = () => { backs += 1; };
  Object.assign(api, {
    getMe: async () => ({ id: 'u1', ai_sharing_allowed: true }),
    getFeatures: async () => ({ multi_city_trips: true }),
    sendChatMessage: async (body) => {
      sent.push(body);
      return sse({ type: 'tool_call', tool_call: { name: 'create_trip' } }, FORM, { type: 'done', thread_id: 't1' });
    },
    submitChatForm: async (id, body) => {
      submitted.push([id, body]);
      return sse(
        { type: 'tool_result', tool_result: { name: 'create_trip', result: { trip_id: 'trip-9' }, success: true } },
        { type: 'content', content: 'Your trip is set up.' },
        { type: 'done', thread_id: 't1' },
      );
    },
    refreshTrip: async (id) => { refreshed.push(id); },
    createTrip: async () => assert.fail('the chat form must not create the trip itself'),
  });
});

async function mount(Screen) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  // The assistant is allowed, and known to be: trip-chat.test.cjs covers asking for it.
  client.setQueryData(['me'], { id: 'u1', ai_sharing_allowed: true });
  let r;
  await TestRenderer.act(async () => {
    r = TestRenderer.create(
      React.createElement(QueryClientProvider, { client }, React.createElement(ThemeProvider, null, React.createElement(Screen))),
    );
  });
  return r;
}
const hosts = (r, testID) => r.root.findAll((n) => typeof n.type === 'string' && n.props.testID === testID);
const texts = (r) => r.root.findAllByType('rn-text').map((n) => [].concat(n.props.children).join(''));
async function press(r, testID) {
  await TestRenderer.act(async () => {
    hosts(r, testID)[0].props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}
async function askForATrip() {
  const chat = await mount(ChatScreen);
  await TestRenderer.act(async () => hosts(chat, 'chat-input')[0].props.onChangeText('Track Hawaii'));
  await press(chat, 'chat-send');
  router.params = { from: 'chat' };
  return chat;
}

it('opens the trip form, sends it as the answer and shows the reply', async () => {
  const chat = await askForATrip();
  assert.deepEqual(router.pushed, ['/trip/new?from=chat']);
  assert.equal(hosts(chat, 'assistant-message').length, 0, 'no empty bubble beside the form');
  assert.equal(hosts(chat, 'chat-open-trip-form').length, 1);

  const form = await mount(NewTripScreen);
  assert.ok(!texts(form).includes('Multi-city'));
  assert.ok(hosts(form, 'create-trip-name-input')[0].props.value.length > 0, 'the name is suggested');
  await press(form, 'create-trip-submit');

  const [[id, body]] = submitted;
  assert.equal(id, 'call_1');
  assert.equal(body.thread_id, 't1');
  assert.equal(body.tool_name, 'create_trip');
  assert.equal(body.data.origin_airport, 'SFO');
  assert.equal(body.data.destination_code, 'HNL');
  assert.deepEqual([body.data.depart_date, body.data.return_date, body.data.adults], [DEPART, RETURN, 2]);
  assert.equal(body.data.hotel_prefs.city, 'Honolulu, Oahu');
  assert.equal(backs, 1);
  assert.ok(texts(chat).includes('Your trip is set up.'));
  assert.equal(hosts(chat, 'chat-open-trip-form').length, 0);
  assert.deepEqual(refreshed, ['trip-9']);
});

it('keeps the form open with the reason when the server refuses it', async () => {
  const chat = await askForATrip();
  api.submitChatForm = async () => {
    throw new ApiError(503, 'Feature disabled', 'The assistant is turned off right now.');
  };
  const form = await mount(NewTripScreen);
  await press(form, 'create-trip-submit');
  assert.equal(backs, 0);
  assert.ok(texts(form).includes('The assistant is turned off right now.'));
  assert.equal(hosts(chat, 'chat-open-trip-form').length, 1);
});

it('asks again behind the form, which keeps what was typed, when AI was turned off somewhere else', async () => {
  const chat = await askForATrip();
  api.getMe = async () => ({ id: 'u1', ai_sharing_allowed: false });
  api.submitChatForm = async () => {
    throw new ApiError(403, 'Forbidden', 'Allow it first.', 'https://x.dev/problems/ai-permission-needed');
  };
  const form = await mount(NewTripScreen);
  await TestRenderer.act(async () => hosts(form, 'create-trip-name-input')[0].props.onChangeText('Hawaii'));
  await press(form, 'create-trip-submit');
  assert.equal(hosts(form, 'create-trip-name-input')[0].props.value, 'Hawaii');
  // The refusal, then the account read again: more steps than one wait covers on a busy machine.
  await TestRenderer.act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  assert.equal(hosts(chat, 'ai-permission-off').length, 1);
  assert.equal(hosts(chat, 'chat-input').length, 0);
});

it('closes an untouched form without asking, and the chat can reopen it', async () => {
  const chat = await askForATrip();
  const form = await mount(NewTripScreen);
  await press(form, 'create-trip-cancel');
  assert.equal(backs, 1);
  await press(chat, 'chat-open-trip-form');
  assert.deepEqual(router.pushed, ['/trip/new?from=chat', '/trip/new?from=chat']);
  // The next message drops the form.
  api.sendChatMessage = async () => sse({ type: 'content', content: 'Sure.' }, { type: 'done', thread_id: 't1' });
  await TestRenderer.act(async () => hosts(chat, 'chat-input')[0].props.onChangeText('Never mind'));
  await press(chat, 'chat-send');
  assert.equal(hosts(chat, 'chat-open-trip-form').length, 0);
});

it('offers the form again, as the user left it, when the trip was not created', async () => {
  const chat = await askForATrip();
  const refused = { type: 'tool_result', tool_result: { name: 'create_trip', result: { error: 'exists' }, success: false } };
  api.submitChatForm = async () =>
    sse(refused, { type: 'content', content: 'That name is taken.' }, { type: 'done', thread_id: 't1' });
  const form = await mount(NewTripScreen);
  await TestRenderer.act(async () => hosts(form, 'create-trip-name-input')[0].props.onChangeText('Hawaii'));
  await press(form, 'create-trip-submit');
  assert.ok(texts(chat).includes('That name is taken.'));
  assert.deepEqual(refreshed, []);

  await press(chat, 'chat-open-trip-form');
  const again = await mount(NewTripScreen);
  assert.equal(hosts(again, 'create-trip-name-input')[0].props.value, 'Hawaii');
});

it('offers the next form when the reply asks for one', async () => {
  const chat = await askForATrip();
  const next = { ...FORM, elicitation: { ...FORM.elicitation, tool_call_id: 'call_2', prefilled: { name: 'Second' } } };
  api.submitChatForm = async () => sse(next, { type: 'done', thread_id: 't1' });
  await press(await mount(NewTripScreen), 'create-trip-submit');
  assert.equal(hosts(chat, 'assistant-message').length, 0);
  await press(chat, 'chat-open-trip-form');
  assert.equal(hosts(await mount(NewTripScreen), 'create-trip-name-input')[0].props.value, 'Second');
});

it('does not go back twice when the form was closed while sending', async () => {
  await askForATrip();
  let answer;
  api.submitChatForm = () => new Promise((resolve) => { answer = resolve; });
  const form = await mount(NewTripScreen);
  await press(form, 'create-trip-submit');
  await TestRenderer.act(async () => form.unmount());
  await TestRenderer.act(async () => {
    answer(sse({ type: 'done', thread_id: 't1' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.equal(backs, 0);
});

it('shows a failure, not a dead form, when the reply broke off before the conversation was known', async () => {
  api.sendChatMessage = async () => sse(FORM);
  const chat = await askForATrip();
  assert.deepEqual(router.pushed, []);
  assert.equal(hosts(chat, 'chat-open-trip-form').length, 0);
  assert.equal(hosts(chat, 'assistant-message').length, 1);
});
