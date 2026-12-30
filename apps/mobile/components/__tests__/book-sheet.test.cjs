/* eslint-disable no-undef */
require('./_setup-rn-mocks.cjs');

const path = require('path');
const api = {};
const PROVIDER = path.resolve(__dirname, '../../lib/api/provider.tsx');
require.cache[PROVIDER] = { id: PROVIDER, filename: PROVIDER, loaded: true, exports: { useApiClient: () => api } };

const { it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');

const RN = require('react-native');
const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { API_URL } = require('../../lib/env.ts');
const { BookSheet } = require('../aurora/book-sheet.tsx');

const option = (seller, price, over = {}) => ({
  seller, price, name: null, includes: [], tracked: false, fits: true, link: `/v1/book/${seller}`, ...over,
});
const ticket = (title, options, over = {}) => ({
  ticket_id: title, title, detail: 'UA1', last_price: null, problem: null, options, ...over,
});
const found = (...tickets) => ({ kind: 'flight', checked_at: '', travelers: 2, tickets });

let opened;
beforeEach(() => {
  opened = [];
  RN.Linking = { openURL: async (url) => { opened.push(url); } };
});

const settle = () => TestRenderer.act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
async function mount(props = {}) {
  const client = new QueryClient({ defaultOptions: { mutations: { gcTime: 0 } } });
  let r;
  await TestRenderer.act(async () => {
    r = TestRenderer.create(
      React.createElement(QueryClientProvider, { client }, React.createElement(ThemeProvider, null,
        React.createElement(BookSheet, { tripId: 't1', kind: 'flight', onClose() {}, onBooked() {}, ...props }))),
    );
  });
  await settle();
  return r;
}
const texts = (r) => r.root.findAllByType('rn-text').map((n) => [].concat(n.props.children).join(''));
const press = async (r, label) => {
  const [button] = r.root.findAll((n) => n.type === 'rn-pressable' && String(n.props.accessibilityLabel).startsWith(label));
  await TestRenderer.act(async () => { button.props.onPress(); });
  await settle();
};

it('opens a seller, and asks whether it was booked once every ticket was opened', async () => {
  api.bookingOptions = async () => found(
    ticket('SFO → LIS', [option('TAP', '700', { includes: ['Free seat selection'], tracked: true })]),
    ticket('OPO → SFO', [option('UA', '650.50')]),
  );
  const booked = [];
  const r = await mount({ onBooked: (kind, paid) => booked.push([kind, paid]) });
  assert.ok(texts(r).includes('• Free seat selection'));
  await press(r, 'Book at TAP');
  assert.deepEqual(opened, [`${API_URL}/v1/book/TAP`]);
  assert.ok(!texts(r).includes('Did you book your flights?'));
  await press(r, 'Book at UA');
  assert.ok(texts(r).includes('Did you book your flights?'));
  await press(r, 'Yes, I booked');
  assert.deepEqual(booked, [['flight', 1350.5]]);
});

it('keeps the fares the settings leave out behind a button', async () => {
  api.bookingOptions = async () => found(ticket('SFO → LIS', [option('Cheapo', '500', { fits: false, link: null })]));
  const r = await mount();
  assert.ok(texts(r).includes("Nothing for sale now fits this trip's settings."));
  assert.ok(!texts(r).includes('Cheapo'));
  await press(r, 'Show 1 fare');
  assert.ok(texts(r).includes('Cheapo'));
  assert.ok(texts(r).includes('No link to this seller. Look for it on their site.'));
});

it('says when the sellers could not be asked, and asks again', async () => {
  let asked = 0;
  api.bookingOptions = async () => {
    asked += 1;
    if (asked === 1) throw new Error('network');
    return found(ticket('SFO → LIS', [], { problem: 'No one lists a price for this right now.' }));
  };
  const r = await mount();
  assert.ok(texts(r).some((t) => t.startsWith("Couldn't find out who sells this")));
  await press(r, 'Try again');
  assert.ok(texts(r).includes('No one lists a price for this right now.'));
});
