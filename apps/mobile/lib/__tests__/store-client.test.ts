import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, type PurchasesSdk } from '../store-client';
import { unlock } from '../subscribe';

const MONTHLY = {
  identifier: '$rc_monthly',
  product: { identifier: 'vpt_monthly', priceString: '$4.99', introPrice: { price: 0, periodUnit: 'WEEK', periodNumberOfUnits: 2 } },
};

function fake(over: Partial<PurchasesSdk> = {}) {
  const calls: string[] = [];
  const sdk = {
    configure: ({ appUserID }) => void calls.push(`configure ${appUserID}`),
    logIn: async (id) => void calls.push(`logIn ${id}`),
    logOut: async () => void calls.push('logOut'),
    getOfferings: async () => ({ current: { monthly: MONTHLY } }) as never,
    checkTrialOrIntroductoryPriceEligibility: async () => ({ vpt_monthly: { status: 2 } }),
    purchasePackage: async () => void calls.push('purchase'),
    restorePurchases: async () => void calls.push('restore'),
    ...over,
  } as PurchasesSdk;
  return { calls, store: createStore(sdk, 'appl_test') };
}

test('purchases follow the signed-in account, one change at a time', async () => {
  const { calls, store } = fake();
  await store.setUser(null);
  assert.deepEqual(calls, []);
  await Promise.all([store.setUser('a'), store.setUser('a'), store.setUser(null), store.setUser('b')]);
  await store.restore();
  assert.deepEqual(calls, ['configure a', 'logOut', 'logIn b', 'restore']);
});

test('a failed change is tried again', async () => {
  let fails = true;
  const { calls, store } = fake({
    logOut: async () => {
      if (fails) throw new Error('offline');
      calls.push('logOut');
    },
  });
  await store.setUser('a');
  await assert.rejects(store.setUser(null));
  fails = false;
  await store.setUser(null);
  assert.deepEqual(calls, ['configure a', 'logOut']);
});

test("the offer carries Apple's price, and a trial only when Apple is sure", async () => {
  const offer = await fake().store.monthly();
  assert.equal(offer?.price, '$4.99');
  assert.equal(offer?.trialDays, 14);
  const unsure = fake({ checkTrialOrIntroductoryPriceEligibility: async () => ({ vpt_monthly: { status: 0 } }) });
  assert.equal((await unsure.store.monthly())?.trialDays, 0);
  const paid = { ...MONTHLY, product: { ...MONTHLY.product, introPrice: null } };
  const none = fake({ getOfferings: async () => ({ current: { monthly: paid } }) as never });
  assert.equal((await none.store.monthly())?.trialDays, 0);
  assert.equal(await fake({ getOfferings: async () => ({ current: null }) }).store.monthly(), null);
});

test('buying tells a cancel and a waiting approval from a failure', async () => {
  const buy = async (problem?: object) => {
    const { store } = fake(problem ? { purchasePackage: async () => Promise.reject(problem) } : {});
    return (await store.monthly())?.buy();
  };
  assert.equal(await buy(), 'bought');
  assert.equal(await buy({ userCancelled: true, code: '1' }), 'cancelled');
  assert.equal(await buy({ code: '20' }), 'pending');
  await assert.rejects(buy(new Error('no network')));
});

test('unlock looks until the account is open', async () => {
  const waited: number[] = [];
  const answers = [{ locked: true }, new Error('offline'), { locked: false }];
  const api = {
    refreshBilling: async () => undefined,
    getMe: async () => {
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return next as never;
    },
  };
  const me = await unlock(api, [0, 5, 9], async (ms) => void waited.push(ms));
  assert.deepEqual(me, { locked: false });
  assert.deepEqual(waited, [0, 5, 9]);
});

test('unlock says "not open" only after looking', async () => {
  const locked = { refreshBilling: async () => undefined, getMe: async () => ({ locked: true }) as never };
  assert.equal(await unlock(locked), null);
  const down = { ...locked, refreshBilling: async () => Promise.reject(new Error('down')) };
  await assert.rejects(unlock(down), /down/);
  // One store's answer can be saved while the other is down.
  assert.deepEqual(await unlock({ ...down, getMe: async () => ({ locked: false }) as never }), { locked: false });
});
