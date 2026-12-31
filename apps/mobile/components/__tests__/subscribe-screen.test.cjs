/** The locked screen and Settings > Subscription, with the session, the API and Apple's store faked. */
require('./_setup-rn-mocks.cjs');
const Module = require('module');
const { beforeEach, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');

let api;
let opened;
let pushed;
let signedOut;
let logged;
const shop = { store: null };
const STUBS = {
  '@/lib/auth': { useAuth: () => ({ user: { id: 'u1', email: 'sam@example.com' } }) },
  '@/lib/api/provider': { useApiClient: () => api },
  './push-registration': { usePushRegistration: () => ({ signOut: async () => (signedOut += 1) }) },
  '@/lib/store': shop,
  '@/lib/telemetry': {
    errorMessage: (err) => err.message,
    logClientEvent: (event, opts) => logged.push([event, opts.level, opts.context?.code]),
  },
  'expo-linking': { openURL: async (url) => opened.push(url) },
  'expo-router': { useRouter: () => ({ push: (path) => pushed.push(path) }) },
};
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return STUBS[request] ?? load.call(this, request, ...rest);
};

const { AccessibilityInfo, Alert, AppState, Platform } = require('react-native');
const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { SubscribeScreen } = require('../subscribe-screen.tsx');
const { ThankYou } = require('../thank-you.tsx');
const { SubscriptionCard } = require('../subscription-card.tsx');

const h = React.createElement;
const PLAN = {
  subscriptions_enabled: true,
  state: 'new',
  trips_used: 0,
  payment_failed: false,
  subscriptions: [],
  checkout_open: true,
  store: null,
  trial_available: true,
  price: 4.99,
  price_usd: 4.99,
  currency: 'usd',
  subscriber_trips: 3,
  trial_days: 14,
};
const WEB = { store: 'stripe', until: '2099-01-13T18:00:00Z', is_trial: false, will_renew: true, payment_failed: false };
let queries;

/** Wait until nothing is being asked any more, however slow the machine is. */
async function settle() {
  for (let quiet = 0, tries = 0; quiet < 3 && tries < 500; tries += 1) {
    await TestRenderer.act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    quiet = queries.isFetching() + queries.isMutating() === 0 ? quiet + 1 : 0;
  }
}
async function render(Component = SubscribeScreen) {
  let r;
  queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: 0 } } });
  TestRenderer.act(() => {
    r = TestRenderer.create(h(QueryClientProvider, { client: queries }, h(ThemeProvider, null, h(Component))));
  });
  await settle();
  return r;
}
const button = (r, id) => r.root.findAll((n) => n.type === 'rn-pressable' && n.props.testID === id)[0];
const words = (r) =>
  r.root
    .findAll((n) => n.type === 'rn-text')
    .map((n) => [n.props.children].flat(9).filter((x) => typeof x === 'string').join(''))
    .join('\n');
const press = async (node) => {
  TestRenderer.act(() => node.props.onPress());
  await settle();
};
const appleStore = (over = {}) => ({
  setUser: async () => undefined,
  monthly: async () => ({ price: '4,99 €', trialDays: 14, buy: async () => 'bought' }),
  restore: async () => undefined,
  ...over,
});

beforeEach(() => {
  Alert.shown.length = 0;
  Platform.OS = 'ios';
  opened = [];
  pushed = [];
  signedOut = 0;
  logged = [];
  shop.store = appleStore();
  api = { getPlan: async () => PLAN, refreshBilling: async () => undefined, getMe: async () => ({ id: 'u1', locked: false }) };
});

it("shows Apple's price and opens the app after buying", async () => {
  const users = [];
  shop.store = appleStore({ setUser: async (id) => users.push(id) });
  const r = await render();
  assert.match(words(r), /Your first payment, 4,99 €, unless you cancel at least 24 hours before/);
  await press(button(r, 'subscribe-buy'));
  assert.deepEqual(users, ['u1']);
  assert.equal(queries.getQueryData(['me']).locked, false);
  assert.deepEqual(Alert.shown, []);
});

it('says that Apple ended the purchase, until the next try', async () => {
  let outcome = 'cancelled';
  shop.store = appleStore({ monthly: async () => ({ price: '$4.99', trialDays: 0, buy: async () => outcome }) });
  const refresh = api.refreshBilling;
  api.refreshBilling = async () => assert.fail('nothing was bought');
  const r = await render();
  assert.doesNotMatch(words(r), /Apple ended the purchase/);
  await press(button(r, 'subscribe-buy'));
  assert.match(words(r), /Apple ended the purchase/);
  assert.deepEqual(Alert.shown, []);
  assert.deepEqual(logged, [['store.purchase.cancelled', 'warn', undefined]]);
  assert.match(AccessibilityInfo.announcements.at(-1), /Apple ended the purchase/);
  outcome = 'bought';
  api.refreshBilling = refresh;
  await press(button(r, 'subscribe-buy'));
  assert.doesNotMatch(words(r), /Apple ended the purchase/);
});

it('explains a purchase that waits for approval, and one that failed', async () => {
  shop.store = appleStore({ monthly: async () => ({ price: '$4.99', trialDays: 0, buy: async () => 'pending' }) });
  await press(button(await render(), 'subscribe-buy'));
  assert.equal(Alert.shown[0][0], 'Waiting for approval');
  shop.store = appleStore({
    monthly: async () => ({ price: '$4.99', trialDays: 0, buy: async () => Promise.reject(Object.assign(new Error('no'), { code: '2' })) }),
  });
  await press(button(await render(), 'subscribe-buy'));
  assert.equal(Alert.shown[1][0], "The purchase didn't go through");
  assert.deepEqual(logged, [['store.purchase.failed', undefined, '2']]);
});

it('restores, and says when there was nothing to restore', async () => {
  let restored = 0;
  shop.store = appleStore({ restore: async () => (restored += 1) });
  api.getMe = async () => ({ id: 'u1', locked: true });
  await press(button(await render(), 'subscribe-restore'));
  assert.equal(restored, 1);
  assert.equal(Alert.shown[0][0], 'No subscription found');
});

it('offers another try when the App Store does not answer', async () => {
  shop.store = appleStore({ monthly: async () => Promise.reject(new Error('offline')) });
  const r = await render();
  assert.equal(button(r, 'subscribe-buy'), undefined);
  shop.store.monthly = async () => ({ price: '$4.99', trialDays: 14, buy: async () => 'bought' });
  await press(button(r, 'subscribe-retry'));
  assert.ok(button(r, 'subscribe-buy'));
});

for (const [name, change, expected] of [
  ['payments are closed', () => (api.getPlan = async () => ({ ...PLAN, checkout_open: false })), /aren't open yet/],
  ['the installed app is too old', () => (shop.store = null), /Update the app/],
  ['it is not an iPhone', () => (Platform.OS = 'android'), /can't subscribe in this version/],
  [
    'the payment failed on the website',
    () => (api.getPlan = async () => ({ ...PLAN, state: 'ended', payment_failed: true, store: 'stripe' })),
    /Fix the payment there/,
  ],
]) {
  it(`sells nothing when ${name}`, async () => {
    change();
    const r = await render();
    assert.match(words(r), expected);
    assert.doesNotMatch(words(r), /free for/);
    assert.equal(button(r, 'subscribe-buy'), undefined);
    assert.ok(button(r, 'subscribe-sign-out'));
  });
}

it('sends a failed Apple payment to Apple', async () => {
  api.getPlan = async () => ({ ...PLAN, state: 'ended', payment_failed: true, store: 'app_store' });
  await press(button(await render(), 'subscribe-fix'));
  assert.deepEqual(opened, ['https://apps.apple.com/account/subscriptions']);
});

it('leaves every way out open', async () => {
  const r = await render();
  await press(button(r, 'subscribe-settings'));
  assert.deepEqual(pushed, ['/settings']);
  for (const link of r.root.findAll((n) => n.type === 'rn-pressable' && n.props.accessibilityHint)) await press(link);
  assert.deepEqual(
    opened.map((url) => new URL(url).pathname + new URL(url).hash),
    ['/support', '/privacy', '/terms'],
  );
  await press(button(r, 'subscribe-sign-out'));
  assert.equal(signedOut, 1);
});

it('looks again when the app comes back', async () => {
  let asked = 0;
  api.getPlan = async () => ((asked += 1), PLAN);
  await render();
  const before = asked;
  for (const listener of AppState.listeners) listener('active');
  await settle();
  assert.ok(asked > before);
});

it('Settings names a web subscription without a link, and warns about paying twice', async () => {
  api.getPlan = async () => ({ ...PLAN, state: 'subscribed', subscriptions: [WEB] });
  let r = await render(SubscriptionCard);
  assert.match(words(r), /You subscribed on the web\./);
  assert.equal(button(r, 'settings-manage-subscription'), undefined);
  api.getPlan = async () => ({ ...PLAN, state: 'subscribed', subscriptions: [WEB, { ...WEB, store: 'app_store' }] });
  r = await render(SubscriptionCard);
  assert.match(words(r), /paying twice/);
  await press(button(r, 'settings-manage-subscription'));
  assert.deepEqual(opened, ['https://apps.apple.com/account/subscriptions']);
});

it('Settings says where to withdraw, in the EU and the UK', async () => {
  const paid = { ...WEB, price: 5.99, currency: 'eur', withdraw_until: '2099-01-10T18:00:00Z' };
  const apple = { ...WEB, store: 'app_store', price: null };
  api.getPlan = async () => ({ ...PLAN, currency: 'eur', state: 'subscribed', subscriptions: [paid, apple] });
  const text = words(await render(SubscriptionCard));
  assert.match(text, /€5\.99 a month/);
  assert.match(text, /cancel or withdraw from it, sign in on the website/);
  assert.match(text, /open Purchase History in your Apple account/);
});

it('Settings shows nothing to a free account, and the price to a locked one', async () => {
  api.getPlan = async () => ({ ...PLAN, state: 'free' });
  assert.equal((await render(SubscriptionCard)).toJSON(), null);
  api.getPlan = async () => PLAN;
  await press(button(await render(SubscriptionCard), 'settings-see-price'));
  assert.deepEqual(pushed, ['/subscribe']);
});

it('Settings lets a failed first payment be managed where it was bought', async () => {
  const unpaid = { ...PLAN, state: 'ended', payment_failed: true };
  api.getPlan = async () => ({ ...unpaid, store: 'app_store' });
  let r = await render(SubscriptionCard);
  assert.match(words(r), /Payment problem with Apple/);
  await press(button(r, 'settings-manage-subscription'));
  assert.deepEqual(opened, ['https://apps.apple.com/account/subscriptions']);
  api.getPlan = async () => ({ ...unpaid, store: 'stripe' });
  r = await render(SubscriptionCard);
  assert.match(words(r), /Payment problem on the website/);
  assert.equal(button(r, 'settings-manage-subscription'), undefined);
});

it('Settings asks again after a plan that did not load, and when the app comes back', async () => {
  api.getPlan = async () => Promise.reject(new Error('offline'));
  const r = await render(SubscriptionCard);
  assert.match(words(r), /didn’t load/);
  api.getPlan = async () => ({ ...PLAN, state: 'subscribed', subscriptions: [WEB] });
  await press(button(r, 'settings-plan-retry'));
  assert.match(words(r), /Renews on/);
  api.getPlan = async () => ({ ...PLAN, state: 'subscribed', subscriptions: [{ ...WEB, will_renew: false }] });
  for (const listener of AppState.listeners) listener('active');
  await settle();
  assert.match(words(r), /You cancelled/);
});

/** The locked screen and the message beside it, as app/_layout.tsx has them. */
const Both = () => h(React.Fragment, null, h(SubscribeScreen), h(ThankYou));
const TRIAL = { ...PLAN, state: 'trial', until: '2099-01-13T18:00:00Z', will_renew: true, store: 'app_store' };
const lock = async (locked) => {
  await TestRenderer.act(async () => queries.setQueryData(['me'], { id: 'u1', locked }));
  await settle();
};

it('thanks once for subscribing', async () => {
  const r = await render(Both);
  await lock(true);
  api.getPlan = async () => TRIAL;
  await press(button(r, 'subscribe-buy'));
  assert.match(words(r), /Thanks for subscribing/);
  assert.match(words(r), /Your free trial has started\. Your first payment is on January 13, 2099/);
  await press(button(r, 'thank-you-done'));
  assert.doesNotMatch(words(r), /Thanks for/);
  await lock(false);
  assert.doesNotMatch(words(r), /Thanks for/);
});

it('thanks nobody for a fixed payment or an account that was open', async () => {
  api.getPlan = async () => ({ ...PLAN, state: 'ended', payment_failed: true, store: 'stripe' });
  let r = await render(Both);
  await lock(true);
  api.getPlan = async () => ({ ...TRIAL, state: 'subscribed' });
  // The plan's news can arrive before the account's.
  await TestRenderer.act(async () => queries.invalidateQueries({ queryKey: ['plan'] }));
  await settle();
  await lock(false);
  assert.doesNotMatch(words(r), /Thanks for/);
  r = await render(Both);
  await lock(false);
  assert.doesNotMatch(words(r), /Thanks for/);
  // Let in for free.
  api.getPlan = async () => PLAN;
  r = await render(Both);
  await lock(true);
  api.getPlan = async () => ({ ...PLAN, state: 'free' });
  await lock(false);
  await TestRenderer.act(async () => queries.setQueryData(['plan'], TRIAL));
  await settle();
  assert.doesNotMatch(words(r), /Thanks for/);
});
