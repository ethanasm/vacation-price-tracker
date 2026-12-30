/**
 * The words about a trial, a subscription and its end, from what
 * `GET /v1/account/plan` answers. No components and no fetching, so tests cover
 * it directly. Kept in step with apps/web/src/lib/plan.ts.
 */
import type { components } from './api/types';

export type Plan = components['schemas']['PlanResponse'];
export type RunningSubscription = components['schemas']['RunningSubscription'];

/** Apple's own list of someone's subscriptions, where one bought on an iPhone is cancelled. */
export const APPLE_SUBSCRIPTIONS_URL = 'https://apps.apple.com/account/subscriptions';

const DAY_MS = 86_400_000;

interface DateOptions {
  locale?: string;
  timeZone?: string;
}

/** "January 13", with the year once it isn't this one. */
export function planDate(at: string | number, now: number, opts: DateOptions = {}): string {
  const yearOf = (value: string | number) =>
    new Date(value).toLocaleDateString('en-US', { year: 'numeric', timeZone: opts.timeZone });
  const otherYear = yearOf(at) !== yearOf(now);
  return new Date(at).toLocaleDateString(opts.locale, {
    month: 'long',
    day: 'numeric',
    year: otherYear ? 'numeric' : undefined,
    timeZone: opts.timeZone,
  });
}

/** "$4.99" */
export function usd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

export interface Offer {
  title: string;
  lead: string;
  /** What is charged and when, in order. */
  terms: { when: string; what: string }[];
  button: string;
}

interface OfferOptions extends DateOptions {
  /** What the store says it costs. An iPhone shows Apple's price in the person's own currency. */
  price?: string;
  /** How long this person's free trial is, 0 for none. Apple decides about its own. */
  trialDays?: number;
  /** Apple takes the payment, and does so up to a day before the date. */
  apple?: boolean;
}

/** Until when cancelling still stops a payment. Apple charges in the last 24 hours. */
const cancelBy = (apple: boolean) => (apple ? 'unless you cancel at least 24 hours before' : 'unless you cancel before then');

/** What the locked screen says, for someone who has never subscribed or whose time has ended. */
export function offer(plan: Plan, now: number, opts: OfferOptions = {}): Offer {
  const price = opts.price ?? usd(plan.price_usd);
  const trialDays = opts.trialDays ?? (plan.trial_available ? plan.trial_days : 0);
  const trips = `up to ${plan.subscriber_trips} trips`;
  const monthly = { when: 'Every month after', what: `${price}, until you cancel. You can cancel at any time in Settings.` };
  if (trialDays > 0) {
    return {
      title: `Try it free for ${trialDays} days`,
      lead: `Track one trip for free. After that it's ${price} a month for ${trips}.`,
      terms: [
        { when: 'Today', what: "Nothing. You confirm how you'll pay, but you aren't charged yet." },
        {
          when: planDate(now + trialDays * DAY_MS, now, opts),
          what: `Your first payment, ${price}, ${cancelBy(opts.apple === true)}.`,
        },
        monthly,
      ],
      button: `Start ${trialDays}-day free trial`,
    };
  }
  const saved = plan.trips_used > 0 ? 'Your trips and their price history are saved. ' : '';
  const terms = [{ when: 'Today', what: `${price} for the first month.` }, monthly];
  if (plan.payment_failed) {
    return {
      title: "Your payment didn't go through",
      lead: `${saved}The first payment after your free trial failed, so price checks have stopped.`,
      terms,
      button: 'Subscribe',
    };
  }
  return {
    title: 'Subscribe to keep tracking',
    lead: `${saved}A subscription tracks ${trips} and checks their prices every day.`,
    terms,
    button: 'Subscribe',
  };
}

/** Settings, for a subscription whose first payment failed. */
export const UNPAID_DETAIL = "The first payment after your free trial didn't go through. Fix or cancel it there.";

export interface SubscriptionText {
  title: string;
  detail: string;
}

/** One running subscription, for Settings. `price` is null when only the store knows it (Apple, by country). */
export function subscriptionText(
  subscription: RunningSubscription,
  price: string | null,
  now: number,
  opts: DateOptions = {},
): SubscriptionText {
  const until = planDate(subscription.until, now, opts);
  if (subscription.payment_failed) {
    return {
      title: 'Payment problem',
      detail: `The last payment didn't go through. Fix it by ${until} to keep tracking your trips.`,
    };
  }
  if (subscription.is_trial) {
    return {
      title: 'Free trial',
      detail: subscription.will_renew
        ? `Free until ${until}. Then ${price ? `${price} a month` : 'you pay monthly'}, ${cancelBy(subscription.store === 'app_store')}.`
        : `Ends on ${until}. You cancelled, so you won't be charged.`,
    };
  }
  return {
    title: 'Subscribed',
    detail: subscription.will_renew
      ? `${price ? `${price} a month. ` : ''}Renews on ${until}.`
      : `Ends on ${until}. You cancelled, so it won't renew.`,
  };
}

/** Whether Settings has anything to say about a plan. Free accounts have none. */
export function showsPlan(plan: Plan | null | undefined): plan is Plan {
  if (!plan?.subscriptions_enabled) return false;
  return plan.state !== 'free' || plan.subscriptions.length > 0;
}

/**
 * The store still trying to charge someone whose first payment failed. Nothing
 * runs then, but the subscription is there to fix or cancel.
 */
export function unpaidStore(plan: Plan): Plan['store'] {
  return plan.payment_failed && plan.subscriptions.length === 0 ? plan.store : null;
}

/** Whether both stores will charge again. One already cancelled is on its way out. */
export function paysTwice(plan: Plan): boolean {
  const renewing = new Set(plan.subscriptions.filter((found) => found.will_renew).map((found) => found.store));
  return renewing.size > 1;
}

/** What deleting the account does about paying, or null when nobody pays. `failed`: the plan didn't load. */
export function deletionNote(plan: Plan | null | undefined, failed = false): string | null {
  if (!plan) {
    return failed ? 'If you subscribed with Apple, cancel that with Apple first, or Apple keeps charging you.' : null;
  }
  const unpaid = unpaidStore(plan);
  const has = (store: Plan['store']) => plan.subscriptions.some((found) => found.store === store && found.will_renew);
  if (unpaid === 'app_store' || has('app_store')) {
    return "This doesn't stop your Apple subscription. Cancel that with Apple first, or Apple keeps charging you.";
  }
  if (unpaid === 'stripe') return 'This also cancels your subscription.';
  if (plan.subscriptions.some((found) => found.store === 'stripe')) {
    return 'This also cancels your subscription, without a refund for the time left on it.';
  }
  return null;
}
