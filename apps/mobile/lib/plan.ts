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
  /** Whether this person gets the free trial. Apple decides about its own. */
  trial?: boolean;
}

/** What the locked screen says, for someone who has never subscribed or whose time has ended. */
export function offer(plan: Plan, now: number, opts: OfferOptions = {}): Offer {
  const price = opts.price ?? usd(plan.price_usd);
  const trial = opts.trial ?? plan.trial_available;
  const trips = `up to ${plan.subscriber_trips} trips`;
  const monthly = { when: 'Every month after', what: `${price}, until you cancel. You can cancel at any time in Settings.` };
  if (trial) {
    return {
      title: `Try it free for ${plan.trial_days} days`,
      lead: `Track one trip for free. After that it's ${price} a month for ${trips}.`,
      terms: [
        { when: 'Today', what: "Nothing. You confirm how you'll pay, but you aren't charged yet." },
        {
          when: planDate(now + plan.trial_days * DAY_MS, now, opts),
          what: `Your first payment, ${price}, unless you cancel before then.`,
        },
        monthly,
      ],
      button: `Start ${plan.trial_days}-day free trial`,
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
        ? `Free until ${until}. Then ${price ? `${price} a month` : 'you pay monthly'}, unless you cancel before then.`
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

/** What deleting the account does about paying, or null when nobody pays. */
export function deletionNote(plan: Plan | null | undefined): string | null {
  const stores = (plan?.subscriptions ?? []).map((subscription) => subscription.store);
  if (stores.includes('app_store')) {
    return "This doesn't stop your Apple subscription. Cancel that with Apple first, or Apple keeps charging you.";
  }
  if (stores.includes('stripe')) {
    return 'This also cancels your subscription, without a refund for the time left on it.';
  }
  return null;
}
