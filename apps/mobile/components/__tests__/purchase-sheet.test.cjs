/* eslint-disable no-undef */
require('./_setup-rn-mocks.cjs');

const path = require('path');
const api = {};
const PROVIDER = path.resolve(__dirname, '../../lib/api/provider.tsx');
require.cache[PROVIDER] = { id: PROVIDER, filename: PROVIDER, loaded: true, exports: { useApiClient: () => api } };

const { it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { ApiError } = require('../../lib/api/errors.ts');
const { PurchaseSheet } = require('../trip-detail/purchase-sheet.tsx');

const year = new Date().getFullYear() + 1;
const deadline = {
  date: `${year}-09-18`, time: '18:00:00', time_zone: 'Europe/Berlin', repeated_time: null,
  cutoff_at: `${year}-09-18T16:00:00Z`, remind: true, revision: 'r1', reminders: [],
};
const hotel = { id: 'p2', kind: 'hotel', price: '1850.25', purchased_on: '2026-12-09', label: 'Eviva' };
const TRIP = {
  id: 't1', status: 'active', depart_date: `${year}-09-19`, return_date: `${year}-09-26`, adults: 2, purchases: [],
  hotel_prefs: { rooms: 1 }, flight_prefs: { cabin: 'economy' }, reminder_channels: ['email'], hotel_cancellation: null,
};
const SALE = {
  flight: { name: 'UA194', price: '1750', offerKey: 'f1' },
  hotel: { name: 'Eviva', price: '1900', offerKey: 'h1' },
};

let calls;
let said;
let closed;
let openers;
let mounted;
// The sheet's clock would keep the test running.
afterEach(() => TestRenderer.act(() => { mounted?.unmount(); mounted = null; }));
beforeEach(() => {
  calls = [];
  said = [];
  closed = 0;
  openers = [];
  for (const name of ['markBought', 'undoPurchase', 'saveCancellation', 'removeCancellation'])
    api[name] = async (...args) => { calls.push([name, ...args]); };
});

const settle = () => TestRenderer.act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
async function mount(request, props = {}) {
  const element = (over) =>
    React.createElement(ThemeProvider, null, React.createElement(PurchaseSheet, {
      trip: TRIP, forSale: SALE, deadlines: true, request, onReload: async () => TRIP,
      onSay: (line) => said.push(line), onClose: (opener) => { closed += 1; openers.push(opener); }, ...props, ...over,
    }));
  let r;
  await TestRenderer.act(async () => { r = TestRenderer.create(element()); });
  mounted = r;
  r.again = (over) => r.update(element(over));
  return r;
}
const node = (r, id) => r.root.findAll((n) => typeof n.type === 'string' && n.props.testID === id)[0];
const texts = (r) => r.root.findAllByType('rn-text').map((n) => [].concat(n.props.children).join(''));
const press = async (r, id) => {
  await TestRenderer.act(async () => { node(r, id).props.onPress(); });
  await settle();
};
const type = (r, id, text) => TestRenderer.act(async () => { node(r, id).props.onChangeText(text); });
const refuse = (status, slug, detail) => new ApiError(status, detail, detail, `https://x/problems/${slug}`);

it('saves the hotel and its deadline as one', async () => {
  const r = await mount({ step: 'mark', kind: 'hotel', paid: 1850.25, listed: 'Sep 17' });
  assert.equal(node(r, 'bought-price').props.value, '1850.25');
  await press(r, 'bought-cancellation');
  assert.ok(texts(r).some((line) => line.startsWith('Listing suggested Sep 17.')));
  await press(r, 'bought-save');
  assert.ok(texts(r).includes('Enter the cutoff date on your receipt.'));
  assert.equal(calls.length, 0);
  await press(r, 'cutoff-date');
  await press(r, 'cutoff-date-day-18');
  await type(r, 'cutoff-time', '600');
  await press(r, 'cutoff-pm');
  await press(r, 'cutoff-zone');
  await type(r, 'cutoff-zone-search', 'berl');
  await press(r, 'zone-Europe/Berlin');
  await press(r, 'cutoff-remind');
  assert.ok(texts(r).includes('72h before'));
  await press(r, 'bought-save');
  const [[name, trip, body]] = calls;
  assert.deepEqual([name, trip, body.kind, body.price, body.offer_key], ['markBought', 't1', 'hotel', '1850.25', 'h1']);
  assert.deepEqual(body.cancellation, {
    date: `${year}-09-18`, time: '18:00', time_zone: 'Europe/Berlin', repeated_time: null, remind: true, revision: null,
  });
  assert.deepEqual(said, ['Hotel marked as bought.']);
  assert.equal(closed, 1);
});

it('offers no deadline while they are switched off, and keeps each side typed', async () => {
  const r = await mount({ step: 'mark', kind: 'hotel' }, { deadlines: false });
  assert.equal(node(r, 'bought-cancellation'), undefined);
  await type(r, 'bought-price', '1800');
  await press(r, 'bought-tab-flight');
  assert.equal(node(r, 'bought-price').props.value, '1750');
  await press(r, 'bought-tab-hotel');
  assert.equal(node(r, 'bought-price').props.value, '1800');
});

it('closes when the side was bought on another device, and stays open for any other failure', async () => {
  const r = await mount({ step: 'mark', kind: 'flight' });
  api.markBought = async () => { throw refuse(500, 'oops', 'Try later'); };
  await press(r, 'bought-save');
  assert.ok(texts(r).includes('Try later'));
  assert.equal(closed, 0);
  api.markBought = async () => { throw refuse(409, 'already-bought', 'Already bought'); };
  await press(r, 'bought-save');
  assert.deepEqual([closed, said], [1, ['Already bought']]);
});

it('starts over from a deadline changed on another device', async () => {
  const trip = { ...TRIP, purchases: [hotel], hotel_cancellation: deadline };
  const fresh = { ...trip, hotel_cancellation: { ...deadline, time: '09:00:00', cutoff_at: `${year}-09-18T07:00:00Z`, revision: 'r2' } };
  const r = await mount({ step: 'deadline' }, {
    trip, forSale: {}, onReload: async () => { r.again({ trip: fresh }); return fresh; },
  });
  api.saveCancellation = async () => { throw refuse(409, 'cancellation-changed', 'Changed'); };
  await press(r, 'deadline-save');
  assert.equal(node(r, 'cutoff-time').props.value, '9:00');
  assert.ok(texts(r).some((line) => line.startsWith('This deadline was changed somewhere else.')));
  api.saveCancellation = async (...args) => { calls.push(args); };
  await press(r, 'deadline-save');
  assert.equal(calls[0][2].revision, 'r2');
});

it('undoes a purchase, and starts afresh for the next request', async () => {
  const trip = { ...TRIP, purchases: [hotel], hotel_cancellation: deadline };
  const r = await mount({ step: 'undo', kind: 'hotel' }, { trip, forSale: { flight: SALE.flight } });
  assert.ok(texts(r).includes('Undo purchase?'));
  await press(r, 'purchase-confirm');
  assert.deepEqual(calls, [['undoPurchase', 't1', 'p2']]);
  assert.equal(closed, 1);
  await TestRenderer.act(async () => r.again({ request: { step: 'remove' } }));
  assert.ok(texts(r).includes('Remove deadline?'));
  await press(r, 'purchase-confirm');
  assert.deepEqual(calls[1], ['removeCancellation', 't1', 'p2', 'r1']);
});

it('never saves over a deadline that arrived while the form was open', async () => {
  const trip = { ...TRIP, purchases: [hotel], hotel_cancellation: deadline };
  const newer = (revision) => ({ ...trip, hotel_cancellation: { ...deadline, time: '09:00:00', cutoff_at: `${year}-09-18T07:00:00Z`, revision } });
  const r = await mount({ step: 'deadline' }, { trip, forSale: {}, onReload: async () => newer('r2') });
  await type(r, 'cutoff-time', '500');
  await TestRenderer.act(async () => r.again({ trip: newer('r2') }));
  api.saveCancellation = async (...args) => { calls.push(args); throw refuse(409, 'cancellation-changed', 'Changed'); };
  await press(r, 'deadline-save');
  assert.deepEqual([calls[0][2].time, calls[0][2].revision], ['17:00', 'r1']);
  assert.equal(node(r, 'cutoff-time').props.value, '9:00');
  await TestRenderer.act(async () => r.again({ trip: newer('r3') }));
  await press(r, 'deadline-save');
  assert.equal(calls[1][2].revision, 'r2');
});

it('says on the page what failed after it was closed', async () => {
  const request = { step: 'mark', kind: 'hotel' };
  const r = await mount(request);
  let fail;
  api.markBought = () => new Promise((_, reject) => { fail = reject; });
  await press(r, 'bought-save');
  await TestRenderer.act(async () => r.again({ request: null }));
  await TestRenderer.act(async () => { fail(refuse(500, 'oops', 'Try later')); });
  assert.deepEqual([said, closed], [['Try later'], 0]);
});

it('tells of the price alert after buying, not after saving a deadline', async () => {
  const trip = { ...TRIP, purchases: [hotel], hotel_cancellation: deadline, alert_adjustment: { reason: 'Watching flights.' } };
  const r = await mount({ step: 'deadline' }, { trip, onReload: async () => trip });
  await press(r, 'deadline-save');
  await TestRenderer.act(async () => r.again({ request: { step: 'undo', kind: 'hotel' } }));
  await press(r, 'purchase-confirm');
  assert.deepEqual(said, ['Deadline saved.', 'Purchase removed. Watching flights.']);
  assert.deepEqual(openers, ['cancellation-deadline', 'purchase-hotel']);
});

it('returns focus to the side that was bought, not the one it was opened for', async () => {
  const r = await mount({ step: 'mark', kind: 'hotel' });
  await press(r, 'bought-tab-flight');
  await type(r, 'bought-price', '185,25');
  await press(r, 'bought-save');
  assert.equal(calls[0][2].price, '185.25');
  assert.deepEqual(openers, ['purchase-flight']);
});
