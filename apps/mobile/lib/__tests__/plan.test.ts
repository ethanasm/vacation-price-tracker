import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deletionNote, offer, planDate, showsPlan, subscriptionText, usd, type Plan, type RunningSubscription } from '../plan';

const NOW = Date.parse('2026-12-30T18:00:00Z');
const DATES = { locale: 'en-US', timeZone: 'UTC' };
const PLAN: Plan = {
  subscriptions_enabled: true,
  state: 'new',
  trips_used: 0,
  trips_allowed: 0,
  until: null,
  will_renew: false,
  payment_failed: false,
  subscriptions: [],
  checkout_open: true,
  store: null,
  trial_available: true,
  price_usd: 4.99,
  subscriber_trips: 3,
  trial_days: 14,
};
const RUNNING: RunningSubscription = {
  store: 'stripe',
  until: '2027-01-13T18:00:00Z',
  is_trial: false,
  will_renew: true,
  payment_failed: false,
};

test('a date names the year only when it is another one', () => {
  assert.equal(planDate('2026-12-31T00:00:00Z', NOW, DATES), 'December 31');
  assert.equal(planDate('2027-01-13T00:00:00Z', NOW, DATES), 'January 13, 2027');
});

test("a trial says when the first charge is, at the store's price", () => {
  const text = offer(PLAN, NOW, { ...DATES, price: '4,99 €' });
  assert.equal(text.button, 'Start 14-day free trial');
  assert.deepEqual(
    text.terms.map((term) => term.when),
    ['Today', 'January 13, 2027', 'Every month after'],
  );
  assert.match(text.terms[1].what, /4,99 €/);
});

test('without a trial it charges today, and says the trips are kept', () => {
  const text = offer({ ...PLAN, trips_used: 2 }, NOW, { ...DATES, trial: false });
  assert.equal(text.button, 'Subscribe');
  assert.match(text.lead, /Your trips and their price history are saved/);
  assert.deepEqual(text.terms[0], { when: 'Today', what: '$4.99 for the first month.' });
});

test('a failed first payment is named', () => {
  assert.equal(offer({ ...PLAN, trial_available: false, payment_failed: true }, NOW, DATES).title, "Your payment didn't go through");
});

test('a running subscription says what comes next', () => {
  const detail = (change: Partial<RunningSubscription>, price: string | null = usd(4.99)) =>
    subscriptionText({ ...RUNNING, ...change }, price, NOW, DATES).detail;
  assert.equal(detail({}), '$4.99 a month. Renews on January 13, 2027.');
  assert.equal(detail({}, null), 'Renews on January 13, 2027.');
  assert.equal(detail({ will_renew: false }), "Ends on January 13, 2027. You cancelled, so it won't renew.");
  assert.match(detail({ is_trial: true }), /^Free until January 13, 2027\. Then \$4\.99 a month/);
  assert.match(detail({ is_trial: true }, null), /Then you pay monthly/);
  assert.match(detail({ is_trial: true, will_renew: false }), /won't be charged/);
  assert.match(detail({ payment_failed: true }), /Fix it by January 13, 2027/);
});

test('Settings shows a plan only to someone who has or needs one', () => {
  assert.equal(showsPlan(undefined), false);
  assert.equal(showsPlan({ ...PLAN, subscriptions_enabled: false }), false);
  assert.equal(showsPlan({ ...PLAN, state: 'free' }), false);
  assert.equal(showsPlan(PLAN), true);
});

test('deleting warns that Apple keeps charging', () => {
  assert.equal(deletionNote(PLAN), null);
  assert.match(deletionNote({ ...PLAN, subscriptions: [RUNNING] }) ?? '', /cancels your subscription/);
  assert.match(deletionNote({ ...PLAN, subscriptions: [{ ...RUNNING, store: 'app_store' }] }) ?? '', /Apple keeps charging/);
});
