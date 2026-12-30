import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Plan } from '../plan';
import { thankYou } from '../plan';
import { followLock, type Lock } from '../thanks';

const plan = (state: Plan['state'], payment_failed = false) =>
  ({ state, payment_failed, will_renew: true, until: '2099-01-13T18:00:00Z', store: 'app_store' }) as Plan;

/** Feeds what the app hears, one after another, and says whether the last of it calls for thanks. */
function thanks(...heard: [string | undefined, boolean | undefined, Plan?][]): boolean {
  let lock: Lock | null = null;
  let thank = false;
  for (const [user, locked, known] of heard) ({ lock, thank } = followLock(lock, user, locked, known));
  return thank;
}

test('a locked account that opens is thanked', () => {
  assert.equal(thanks(['u1', undefined], ['u1', true, plan('new')], ['u1', false, plan('new')]), true);
  assert.equal(thanks(['u1', true, plan('new')], ['u1', undefined], ['u1', false]), true);
});

test('nobody else is', () => {
  assert.equal(thanks(['u1', false, plan('trial')]), false);
  // Whether a payment failed isn't known yet.
  assert.equal(thanks(['u1', true], ['u1', false]), false);
  assert.equal(thanks(['u1', false], ['u1', true], ['u1', false]), false);
  const open = plan('subscribed');
  assert.equal(thanks(['u1', false, open], ['u1', true, open], ['u1', false, open]), false);
  assert.equal(thanks(['u1', true, plan('new')], [undefined, undefined], ['u2', false]), false);
  assert.equal(thanks(['u1', true, plan('new')], ['u2', false]), false);
  assert.equal(thanks(['u1', true, plan('ended', true)], ['u1', true, plan('subscribed')], ['u1', false]), false);
  assert.equal(thanks(['u1', true, plan('new')], ['u1', false], ['u1', false]), false);
});

test('the message says what comes next', () => {
  const next = (change: Partial<Plan>) => thankYou({ ...plan('trial'), ...change }, 0, { timeZone: 'UTC' })?.next;
  assert.match(next({}) ?? '', /first payment is on January 13, 2099, unless you cancel at least 24 hours before/);
  assert.equal(next({ will_renew: false }), "Your free trial runs until January 13, 2099. You won't be charged.");
  assert.equal(next({ state: 'subscribed' }), 'Your subscription renews on January 13, 2099.');
  assert.equal(next({ state: 'subscribed', will_renew: false }), 'Your subscription runs until January 13, 2099.');
  assert.equal(next({ state: 'free' }), undefined);
});
