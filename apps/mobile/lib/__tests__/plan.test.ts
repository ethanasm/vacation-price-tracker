import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deletionNote, offer, paysTwice, planDate, planOffer, planStatus, showsPlan, subscriptionText, unpaidStore, money, type Plan, type RunningSubscription } from '../plan';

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
  sold_here: true,
  store: null,
  trial_available: true,
  price: 4.99,
  price_usd: 4.99,
  currency: 'usd',
  subscriber_trips: 3,
  trial_days: 14,
};
const RUNNING: RunningSubscription = {
  store: 'stripe',
  until: '2027-01-13T18:00:00Z',
  is_trial: false,
  will_renew: true,
  payment_failed: false,
  price: 4.99,
  currency: 'usd',
};

test('a date names the year only when it is another one', () => {
  assert.equal(planDate('2026-12-31T00:00:00Z', NOW, DATES), 'December 31');
  assert.equal(planDate('2027-01-13T00:00:00Z', NOW, DATES), 'January 13, 2027');
});

test("a trial says when the first charge is, at the store's price", () => {
  const text = offer(PLAN, NOW, { ...DATES, price: '4,99 €', apple: true });
  assert.equal(text.button, 'Start free trial, then 4,99 € a month');
  // On an iPhone the price is the headline, and the trial comes second.
  assert.equal(text.title, '4,99 € a month');
  assert.equal(text.lead, 'The first 14 days are free, for one trip. After that you pay monthly for up to 3 trips.');
  assert.equal(offer(PLAN, NOW, DATES).title, 'Try it free for 14 days');
  assert.deepEqual(
    text.terms.map((term) => term.when),
    ['Today', 'January 13, 2027', 'Every month after'],
  );
  assert.equal(text.terms[1].what, 'Your first payment, 4,99 €, unless you cancel at least 24 hours before.');
  assert.match(text.terms[2].what, /Cancel in Settings, at least 24 hours before a payment\.$/);
  assert.match(offer(PLAN, NOW, DATES).terms[1].what, /unless you cancel before then/);
  assert.equal(offer(PLAN, NOW, { ...DATES, trialDays: 7 }).terms[1].when, 'January 6, 2027');
});

test('without a trial it charges today, and says the trips are kept', () => {
  const text = offer({ ...PLAN, trips_used: 2 }, NOW, { ...DATES, trialDays: 0 });
  assert.equal(text.button, 'Subscribe and pay $4.99 a month');
  assert.match(text.lead, /Your trips and their price history are saved/);
  assert.deepEqual(text.terms[0], { when: 'Today', what: '$4.99 for the first month.' });
  const apple = offer(PLAN, NOW, { ...DATES, trialDays: 0, apple: true });
  assert.equal(apple.title, 'Subscribe to keep tracking');
  assert.equal(apple.button, 'Subscribe and pay $4.99 a month');
});

test('a failed first payment is named', () => {
  assert.equal(offer({ ...PLAN, trial_available: false, payment_failed: true }, NOW, DATES).title, "Your payment didn't go through");
});

test('a running subscription says what comes next', () => {
  const detail = (change: Partial<RunningSubscription>, price: string | null = money(4.99, 'usd')) =>
    subscriptionText({ ...RUNNING, ...change }, price, NOW, DATES).detail;
  assert.equal(detail({}), '$4.99 a month. Renews on January 13, 2027.');
  assert.equal(detail({}, null), 'Renews on January 13, 2027.');
  assert.equal(detail({ will_renew: false }), "Ends on January 13, 2027. You cancelled, so it won't renew.");
  assert.match(detail({ is_trial: true }), /^Free until January 13, 2027\. Then \$4\.99 a month/);
  assert.match(detail({ is_trial: true }, null), /Then you pay monthly/);
  assert.match(detail({ is_trial: true, store: 'app_store' }), /at least 24 hours before\.$/);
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

test('a subscription whose first payment failed can still be managed', () => {
  const unpaid: Plan = { ...PLAN, state: 'ended', payment_failed: true, store: 'app_store' };
  assert.equal(unpaidStore(unpaid), 'app_store');
  assert.equal(unpaidStore({ ...unpaid, subscriptions: [RUNNING] }), null);
  assert.equal(unpaidStore({ ...unpaid, payment_failed: false }), null);
  assert.match(deletionNote(unpaid) ?? '', /Apple keeps charging/);
  assert.equal(deletionNote({ ...unpaid, store: 'stripe' }), 'This also cancels your subscription.');
});

test('a cancelled subscription is not one to cancel again', () => {
  const apple: RunningSubscription = { ...RUNNING, store: 'app_store' };
  assert.equal(paysTwice({ ...PLAN, subscriptions: [RUNNING, apple] }), true);
  assert.equal(paysTwice({ ...PLAN, subscriptions: [RUNNING, { ...apple, will_renew: false }] }), false);
  assert.equal(paysTwice({ ...PLAN, subscriptions: [apple, apple] }), false);
  assert.equal(deletionNote({ ...PLAN, subscriptions: [{ ...apple, will_renew: false }] }), null);
});

test('deleting still warns about Apple when the plan did not load', () => {
  assert.equal(deletionNote(undefined), null);
  assert.match(deletionNote(undefined, true) ?? '', /cancel that with Apple first/);
});

test('in the EU and the UK Apple handles a withdrawal, and the website its own', () => {
  assert.equal(money(1990, 'huf'), '1,990 Ft');
  assert.equal(money(24.99, 'pln'), '24.99 zł');
  const uk: Plan = { ...PLAN, currency: 'gbp' };
  const last = (trialDays: number, apple: boolean) => offer(uk, NOW, { ...DATES, trialDays, apple }).terms.at(-1)?.what ?? '';
  assert.match(last(14, true), /within 14 days of subscribing, or of your first payment, in your Apple account/);
  assert.match(last(0, false), /about every 6 months/);
  const paid: RunningSubscription = { ...RUNNING, withdraw_until: '2027-01-10T18:00:00Z' };
  assert.match(deletionNote({ ...uk, subscriptions: [paid] }) ?? '', /withdraw from the subscription first/);
});

test('one line says where the plan stands', () => {
  const on = { ...PLAN, until: '2027-03-15T18:00:00Z', will_renew: true };
  const say = (over: Partial<Plan>) => planStatus({ ...on, ...over }, Date.parse('2027-01-02T18:00:00Z'), DATES);
  assert.equal(say({}), 'No active plan');
  assert.equal(say({ state: 'trial' }), 'Trial · Renews Mar 15');
  assert.equal(say({ state: 'subscribed', will_renew: false, until: '2028-03-15T18:00:00Z' }), 'Monthly · Ends Mar 15, 2028');
  assert.equal(say({ state: 'ended' }), 'Expired · Checks stopped');
  assert.equal(say({ state: 'ended', payment_failed: true, store: 'app_store' }), 'Payment problem · Checks stopped');
  assert.equal(say({ state: 'subscribed', payment_failed: true, subscriptions: [RUNNING] }), 'Payment problem');
  assert.equal(say({ state: 'trial', until: null }), 'Trial');
});

test('the new plan page says what is due, by store and by what was used', () => {
  const trial = planOffer(PLAN, NOW, { ...DATES, price: '$4.99', trialDays: 14, apple: true });
  assert.equal(trial.title, 'Start tracking');
  assert.deepEqual(trial.due, [
    { when: 'Due today', what: 'Nothing' },
    { when: 'Starting January 13, 2027', what: '$4.99 per month' },
  ]);
  assert.match(trial.hint, /Apple Account/);
  const ended = planOffer({ ...PLAN, state: 'ended', trial_available: false, currency: 'gbp' }, NOW, DATES);
  assert.equal(ended.title, 'Resume tracking');
  assert.equal(ended.button, 'Subscribe for £4.99/month');
  assert.match(ended.hint, /Stripe Link, VAT included/);
  assert.equal(planOffer({ ...PLAN, trial_available: false, subscriber_trips: 1 }, NOW, DATES).about.startsWith('Up to one active trip.'), true);
});
