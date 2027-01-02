/** The plan, settings and AI consent of `journeys_v2`, with the session, the API and Apple's store faked. */
/* eslint-disable no-undef */
globalThis.window ??= {};
require('./_setup-rn-mocks.cjs');

const Module = require('module');
const path = require('path');
const { beforeEach, afterEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const router = require('./_expo-router-stub.cjs');

const api = {};
const shop = { store: null };
const phone = { allowed: true, looks: [] };
let opened;
let calls;
const note = (name, answer) => async (...args) => {
  calls.push([name, ...args]);
  return answer?.(...args);
};
const STUBS = {
  'expo-router': router,
  'expo-status-bar': { StatusBar: () => null },
  'expo-linking': { openURL: async (url) => void opened.push(url) },
  '@/lib/auth': { useAuth: () => ({ user: { id: 'u1', email: 'sam@example.com' }, signOut: note('authSignOut') }) },
  '@/lib/auth/deleted-note': { noteDeleted: (now) => calls.push(['noteDeleted', now]) },
  '@/lib/store': shop,
  '@/lib/telemetry': { errorMessage: (err) => err.message, logClientEvent: () => undefined },
  '@/components/push-registration': { usePushRegistration: () => ({ signOut: note('signOut') }) },
  '@/components/push-toggle-row': {
    usePush: (on) => ({ on, busy: false, change: note('push', () => phone.allowed) }),
  },
  '@/components/use-features': { useFeatures: () => ({ known: true, journeysV2: true }) },
};
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return STUBS[request] ?? load.call(this, request, ...rest);
};
const fake = (file, exports) => {
  const at = path.resolve(__dirname, file);
  require.cache[at] = { id: at, filename: at, loaded: true, exports };
};
fake('../../lib/api/provider.tsx', { useApiClient: () => api });
const kept = new Map();
fake('../journeys/form-store.ts', {
  formStore: {},
  textStorage: {
    read: async (key) => kept.get(key) ?? null,
    write: async (key, value) => void kept.set(key, value),
    remove: async (key) => void kept.delete(key),
  },
});

const RN = require('react-native');
RN.Appearance.setColorScheme = (look) => phone.looks.push(look);
const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { ApiError } = require('../../lib/api/errors.ts');
const { UNLOCK_WAITS } = require('../../lib/subscribe.ts');
const { PlanScreen } = require('../journeys/plan-screen.tsx');
const { SettingsScreen } = require('../journeys/settings-screen.tsx');
const { restoreLook, setLook } = require('../journeys/appearance.ts');
const { AiOptional } = require('../chat/ai-consent.tsx');
const { Toasts } = require('../journeys/toast.tsx');

const h = React.createElement;
const PLAN = {
  subscriptions_enabled: true, state: 'new', trips_used: 0, trips_allowed: 0, until: null, will_renew: false, payment_failed: false,
  subscriptions: [], checkout_open: true, sold_here: true, store: null, trial_available: true, price: 4.99, price_usd: 4.99,
  currency: 'usd', subscriber_trips: 3, trial_days: 14,
};
const held = (store) => ({ store, until: '2099-01-13T18:00:00Z', is_trial: false, will_renew: true, payment_failed: false, price: null, currency: null });
const PAID = { ...PLAN, state: 'subscribed', trips_allowed: 3, until: '2099-01-13T18:00:00Z', will_renew: true, store: 'app_store', subscriptions: [held('app_store')] };
const ME = {
  id: 'u1', email: 'sam@example.com', email_notifications_enabled: true, push_notifications_enabled: false, ai_sharing_allowed: null,
  is_admin: false, locked: false,
};

let me;
let plan;
let item;
const shown = [];
const waits = [...UNLOCK_WAITS];
beforeEach(() => {
  calls = [];
  opened = [];
  me = ME;
  plan = PAID;
  phone.allowed = true;
  phone.looks = [];
  router.pushed.length = 0;
  RN.Alert.shown.length = 0;
  UNLOCK_WAITS.fill?.(1);
  item = { price: '$4.99', trialDays: 14, buy: note('buy', () => 'bought') };
  shop.store = { setUser: note('setUser'), monthly: async () => item, restore: note('restore') };
  Object.assign(api, {
    getMe: async () => me,
    getPlan: async () => {
      if (plan instanceof Error) throw plan;
      return plan;
    },
    refreshBilling: note('refreshBilling'),
    updatePreferences: note('save', (body) => body),
    deleteAccount: note('delete'),
    getInsights: async () => ({ trips: [] }),
    drafts: { current: async () => ({ trip_id: 'd1' }), discard: note('discard') },
  });
});
afterEach(() => {
  for (const { tree, client } of shown.splice(0)) {
    TestRenderer.act(() => tree.unmount());
    client.clear();
  }
  waits.forEach((wait, index) => (UNLOCK_WAITS[index] = wait));
});

const pause = (ms) => TestRenderer.act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
async function show(screen) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { gcTime: 0 } } });
  let tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(h(QueryClientProvider, { client }, h(ThemeProvider, null, screen, h(Toasts))), {
      createNodeMock: () => ({ measureInWindow: () => {}, measureLayout: () => {}, scrollTo: () => {}, focus: () => {} }),
    });
  });
  shown.push({ tree, client });
  /** Until nothing has been loading or saving for a moment: one answer can ask for the next. */
  const settle = async () => {
    const end = Date.now() + 3000;
    for (let quiet = 0; quiet < 2 && Date.now() < end; ) {
      await pause(10);
      quiet = client.isFetching() + client.isMutating() === 0 ? quiet + 1 : 0;
    }
    assert.equal(client.isFetching() + client.isMutating(), 0, 'still loading after three seconds');
  };
  await settle();
  const words = (node) => (typeof node === 'string' ? node : (node.children ?? []).map(words).join(' '));
  const host = (id) => tree.root.findAll((n) => typeof n.type === 'string' && n.props.testID === id)[0];
  return {
    host,
    /** Whether a sheet is up: the stand-in Modal draws a closed one too. */
    sheet: () => tree.root.findAll((n) => n.type === 'rn-modal' && n.props.visible).length > 0,
    all: () => words(tree.root).replace(/\s+/g, ' '),
    tap: async (id) => {
      assert.ok(host(id), `no ${id}`);
      assert.ok(!host(id).props.disabled, `${id} is off`);
      await TestRenderer.act(async () => void host(id).props.onPress());
      await settle();
    },
    label: async (label) => {
      const found = tree.root.findAll((n) => n.type === 'rn-pressable' && words(n).trim() === label).at(-1);
      assert.ok(found, `no ${label}`);
      await TestRenderer.act(async () => void found.props.onPress());
      await settle();
    },
    flip: async (id, on) => {
      await TestRenderer.act(async () => void (host(id).props.onValueChange ?? host(id).props.onPress)(on));
    },
    type: (id, text) => TestRenderer.act(async () => void host(id).props.onChangeText(text)),
  };
}
const named = (name) => calls.filter(([each]) => each === name);
const settings = (admin = () => null) => show(h(SettingsScreen, { admin, developer: null }));

describe('the plan page', () => {
  beforeEach(() => {
    me = { ...ME, locked: true };
    plan = PLAN;
  });
  const page = () => show(h(PlanScreen));

  it('says what is due today and after, with Apple’s own price', async () => {
    item.price = '€5.49';
    const screen = await page();
    assert.match(screen.all(), /Start tracking/);
    assert.match(screen.all(), /€5.49 per month/);
    assert.match(screen.all(), /Due today Nothing/);
    assert.match(screen.all(), /Payment through your Apple Account/);
    assert.doesNotMatch(screen.all(), /Stripe/);
  });

  it('opens the app once Apple’s purchase is known', async () => {
    const screen = await page();
    me = ME;
    await screen.tap('subscribe-buy');
    assert.equal(named('buy').length, 1);
    assert.doesNotMatch(screen.all(), /Purchase pending/);
  });

  it('keeps a pending purchase from being bought twice, and checks it', async () => {
    item.buy = note('buy', () => 'pending');
    const screen = await page();
    await screen.tap('subscribe-buy');
    assert.match(screen.all(), /Check its status before buying again/);
    await screen.tap('purchase-status');
    assert.equal(named('restore').length, 1);
    assert.equal(named('buy').length, 1);
    assert.match(screen.all(), /still nothing from Apple/);
    assert.doesNotMatch(screen.all(), /No purchases found/);
    assert.ok(!screen.host('subscribe-buy'));
    me = ME;
    await screen.tap('purchase-status');
    assert.ok(!screen.sheet());
  });

  it('lets a purchase that was turned down be made again, once a check found nothing', async () => {
    item.buy = note('buy', () => 'pending');
    const screen = await page();
    // A check from before the purchase says nothing about it.
    await screen.tap('subscribe-restore');
    await screen.tap('subscribe-buy');
    assert.doesNotMatch(screen.all(), /We checked/);
    assert.ok(!screen.host('purchase-turned-down'));
    await screen.tap('purchase-status');
    assert.match(screen.all(), /We checked/);
    await screen.tap('purchase-turned-down');
    await screen.tap('subscribe-buy');
    assert.equal(named('buy').length, 2);
  });

  it('never says there is no purchase while it waits to hear of one', async () => {
    UNLOCK_WAITS[UNLOCK_WAITS.length - 1] = 400;
    const screen = await page();
    await TestRenderer.act(async () => void screen.host('subscribe-buy').props.onPress());
    await pause(60);
    await TestRenderer.act(async () => void screen.host('subscribe-restore').props.onPress());
    await pause(60);
    assert.doesNotMatch(screen.all(), /No purchases found/);
    assert.match(screen.all(), /Your purchase went through/);
    await pause(500);
    assert.ok(!screen.host('purchase-turned-down'));
  });

  it('hears of the purchase in a restore that began before it', async () => {
    for (const outcome of ['pending', 'bought']) {
      item.buy = note('buy', () => outcome);
      let answer;
      shop.store.restore = () => new Promise((resolve) => (answer = resolve));
      const screen = await page();
      await TestRenderer.act(async () => void screen.host('subscribe-restore').props.onPress());
      await TestRenderer.act(async () => void screen.host('subscribe-buy').props.onPress());
      await pause(60);
      answer();
      await pause(60);
      assert.doesNotMatch(screen.all(), /No purchases found/);
      assert.match(screen.all(), outcome === 'pending' ? /Purchase pending/ : /Your purchase went through/);
    }
  });

  it('says a purchase went through before the server has heard of it', async () => {
    const screen = await page();
    await screen.tap('subscribe-buy');
    await pause(60);
    assert.match(screen.all(), /Your purchase went through/);
    assert.match(screen.all(), /Don’t buy it again/);
    assert.ok(!screen.host('subscribe-buy'));
  });

  it('says so when Apple stops or refuses a purchase', async () => {
    item.buy = note('buy', () => 'cancelled');
    const screen = await page();
    await screen.tap('subscribe-buy');
    assert.match(screen.all(), /Apple ended the purchase/);
    item.buy = note('buy', () => {
      throw new Error('declined');
    });
    await screen.tap('subscribe-buy');
    assert.match(screen.all(), /Check your payment method/);
    await screen.tap('purchase-declined');
  });

  it('tells a restore that failed from one that found nothing', async () => {
    shop.store.restore = note('restore', () => {
      throw new Error('offline');
    });
    const screen = await page();
    await screen.tap('subscribe-restore');
    assert.match(screen.all(), /Couldn’t verify purchases/);
    shop.store.restore = note('restore');
    await screen.tap('restore-retry');
    assert.match(screen.all(), /No purchases found/);
    await screen.tap('restore-switch');
    await pause(700);
    await screen.tap('leave-continue');
    assert.equal(named('signOut').length, 1);
    assert.equal(named('discard').length, 0, 'a locked account can’t reach its drafts');
  });

  it('points a failed payment to the store that took it, without a link to the website’s', async () => {
    plan = { ...PLAN, state: 'ended', payment_failed: true, store: 'app_store', trial_available: false };
    const apple = await page();
    await apple.tap('subscribe-fix');
    assert.deepEqual(opened, ['https://apps.apple.com/account/subscriptions']);
    await apple.tap('subscribe-restore');
    assert.match(apple.all(), /still hasn’t gone through/);
    plan = { ...plan, store: 'stripe' };
    const web = await page();
    assert.match(web.all(), /Fix the payment there/);
    assert.ok(!web.host('subscribe-fix'));
  });

  it('offers nothing where nothing is sold, or while Apple doesn’t answer', async () => {
    plan = { ...PLAN, checkout_open: false };
    const closed = await page();
    assert.match(closed.all(), /aren't open yet/);
    assert.ok(!closed.host('subscribe-buy'));
    plan = PLAN;
    const answer = item;
    item = null;
    const silent = await page();
    assert.match(silent.all(), /The App Store didn’t answer/);
    item = answer;
    await silent.tap('subscribe-retry');
    assert.ok(silent.host('subscribe-buy'));
  });

  it('loads the plan again, and leads to settings and the legal pages', async () => {
    plan = new Error('offline');
    const screen = await page();
    plan = PLAN;
    await screen.tap('subscribe-reload');
    await screen.tap('subscribe-settings');
    assert.deepEqual(router.pushed, ['/settings']);
    for (const label of ['Get help', 'Terms', 'Privacy']) await screen.label(label);
    assert.deepEqual(opened.map((url) => url.replace(/^.*\//, '')), ['support', 'terms', 'privacy']);
  });
});

describe('settings', () => {
  it('shows each setting as it stands, and the admin’s part to an admin', async () => {
    me = { ...ME, is_admin: true, push_notifications_enabled: true, ai_sharing_allowed: true };
    const screen = await settings((id) => h('rn-view', { testID: `admin-${id}` }));
    assert.match(screen.all(), /Monthly · Renews Jan 13, 2099/);
    assert.match(screen.all(), /Email and Push/);
    assert.match(screen.all(), /AI Assistant Allowed/);
    assert.ok(screen.host('admin-u1'));
    for (const page of ['privacy', 'terms', 'support']) await screen.tap(`settings-legal-${page}`);
    assert.equal(opened.length, 3);
  });

  it('opens for a locked account, with the way back to the offer', async () => {
    me = { ...ME, locked: true };
    plan = PLAN;
    const screen = await settings();
    await screen.tap('settings-see-price');
    assert.deepEqual(router.pushed, ['dismissTo /subscribe']);
  });

  it('shows the subscription, and loads the plan again after a failure', async () => {
    plan = new Error('offline');
    const screen = await settings();
    plan = PAID;
    await screen.tap('settings-plan-retry');
    await screen.tap('settings-plan');
    assert.match(screen.all(), /Renews on January 13, 2099/);
  });

  it('restores a purchase, and says when there is none', async () => {
    const screen = await settings();
    await screen.tap('settings-restore');
    assert.match(screen.all(), /Purchase restored/);
    plan = { ...PAID, store: 'stripe', subscriptions: [held('stripe')] };
    await screen.tap('settings-restore');
    assert.match(screen.all(), /No purchases found/);
  });

  it('saves the notifications, and stays open when the phone doesn’t allow them', async () => {
    const screen = await settings();
    await screen.tap('settings-notices');
    await screen.flip('settings-push-toggle', true);
    phone.allowed = false;
    await screen.tap('settings-save-notices');
    assert.doesNotMatch(screen.all(), /Preferences saved/);
    phone.allowed = true;
    await screen.flip('settings-push-toggle', true);
    await screen.flip('settings-email-toggle', false);
    await screen.tap('settings-save-notices');
    assert.deepEqual(named('save'), [['save', { email_notifications_enabled: false }]]);
    assert.deepEqual(named('push'), [['push', true], ['push', true]]);
    assert.match(screen.all(), /Preferences saved/);
  });

  it('has no push toggle on Android', async () => {
    const at = require.resolve('../journeys/settings-screen.tsx');
    const ios = require.cache[at];
    delete require.cache[at];
    RN.Platform.OS = 'android';
    const { SettingsScreen: OnAndroid } = require('../journeys/settings-screen.tsx');
    RN.Platform.OS = 'ios';
    require.cache[at] = ios;
    me = { ...ME, push_notifications_enabled: true };
    const screen = await show(h(OnAndroid, { admin: () => null, developer: null }));
    assert.doesNotMatch(screen.all(), /Push/);
    await screen.tap('settings-notices');
    assert.ok(!screen.host('settings-push-toggle'));
  });

  it('says when the notifications weren’t saved', async () => {
    api.updatePreferences = async () => {
      throw new ApiError(500, 'Server error', 'Something broke.');
    };
    const screen = await settings();
    await screen.tap('settings-notices');
    await screen.flip('settings-email-toggle', false);
    await screen.tap('settings-save-notices');
    assert.doesNotMatch(screen.all(), /Preferences saved/);
    assert.ok(screen.host('settings-save-notices'));
  });

  it('keeps the chosen look on this phone', async () => {
    const screen = await settings();
    await screen.tap('settings-theme');
    await screen.tap('look-dark');
    assert.equal(kept.get('vpt.appearance'), 'dark');
    await restoreLook();
    assert.deepEqual(phone.looks, ['dark', 'dark']);
    setLook('auto');
    assert.equal(kept.size, 0);
  });

  it('clears the unfinished trip before signing out', async () => {
    const screen = await settings();
    await screen.tap('settings-leave');
    assert.match(screen.all(), /Any unfinished draft will be cleared/);
    await screen.tap('leave-continue');
    assert.deepEqual(calls.map(([name]) => name), ['discard', 'signOut']);
  });

  it('deletes the account only once DELETE is typed', async () => {
    const screen = await settings();
    await screen.tap('settings-delete-account');
    assert.match(screen.all(), /Cancel that with Apple first/);
    assert.equal(screen.host('settings-delete-account-confirm').props.disabled, true);
    await screen.type('settings-delete-account-input', 'DELETE');
    api.deleteAccount = async () => {
      throw new ApiError(503, 'Unavailable', 'Your subscription could not be cancelled.');
    };
    await screen.tap('settings-delete-account-confirm');
    assert.equal(RN.Alert.shown[0][1], 'Your subscription could not be cancelled.');
    assert.equal(named('authSignOut').length, 0);
    api.deleteAccount = note('delete');
    await screen.tap('settings-delete-account-confirm');
    assert.deepEqual(calls, [['delete'], ['noteDeleted', true], ['authSignOut']]);
  });

  it('explains Pinpoints and turns the assistant off', async () => {
    me = { ...ME, ai_sharing_allowed: true };
    const screen = await settings();
    await screen.tap('settings-pinpoints');
    await screen.tap('open-pinpoints');
    assert.deepEqual(opened, ['https://pinpoints.ethanasm.me']);
    await screen.tap('settings-ai');
    await screen.tap('ai-permission-refuse');
    assert.deepEqual(named('save'), [['save', { ai_sharing_allowed: false }]]);
  });
});

describe('the assistant before a yes', () => {
  const ask = (asked, onAnswer = async () => undefined) => show(h(AiOptional, { asked, saving: false, onAnswer }));

  it('asks by itself the first time, and says what is sent', async () => {
    const answers = [];
    const screen = await ask(false, async (allowed) => void answers.push(allowed));
    assert.ok(!screen.sheet());
    await pause(700);
    assert.ok(screen.sheet());
    await screen.tap('ai-consent-more');
    assert.ok(screen.host('ai-consent-sent'));
    await screen.tap('ai-permission-refuse');
    assert.deepEqual(answers, [false]);
  });

  it('waits to be asked after a no, and says when the answer wasn’t saved', async () => {
    const screen = await ask(true, async () => {
      throw new Error('offline');
    });
    await pause(700);
    assert.ok(!screen.sheet());
    await screen.tap('ai-permission-reconsider');
    await screen.tap('ai-permission-allow');
    assert.match(screen.all(), /Please try again/);
  });
});
