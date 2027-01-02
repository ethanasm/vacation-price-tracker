/**
 * The words about a trial, a subscription and its end, from what
 * `GET /v1/account/plan` answers. No components and no fetching, so tests cover
 * it directly. Kept in step with apps/mobile/lib/plan.ts, except that Apple's trial
 * offer leads with the price there, and only the website opens Stripe's page (STRIPE_FIX).
 */
import { cameFromIphone } from "./arrival";
import type { components } from "./api/types";

export type Plan = components["schemas"]["PlanResponse"];
export type RunningSubscription = components["schemas"]["RunningSubscription"];

/** Apple's own list of someone's subscriptions, where one bought on an iPhone is cancelled. */
export const APPLE_SUBSCRIPTIONS_URL = "https://apps.apple.com/account/subscriptions";

const DAY_MS = 86_400_000;

interface DateOptions {
  locale?: string;
  timeZone?: string;
}

/** "January 13", with the year once it isn't this one. */
export function planDate(at: string | number, now: number, opts: DateOptions = {}): string {
  const yearOf = (value: string | number) =>
    new Date(value).toLocaleDateString("en-US", { year: "numeric", timeZone: opts.timeZone });
  const otherYear = yearOf(at) !== yearOf(now);
  return new Date(at).toLocaleDateString(opts.locale, {
    month: "long",
    day: "numeric",
    year: otherYear ? "numeric" : undefined,
    timeZone: opts.timeZone,
  });
}

/** In front of the amount, or behind it with a space. */
const SIGNS: Record<Plan["currency"], string> = {
  usd: "$",
  eur: "€",
  gbp: "£",
  czk: " Kč",
  dkk: " kr",
  huf: " Ft",
  pln: " zł",
  ron: " lei",
  sek: " kr",
};

/** The website only: Apple sells in more countries than we do. */
export const NOT_SOLD_HERE = "Not sold on our website in your country yet";
const SOLD_IN_APP = "Subscribe in the Vacation Price Tracker iPhone app";

/** Why the website offers this person no subscription, or null when it does. */
export function notSold(plan: Pick<Plan, "checkout_open" | "sold_here">): string | null {
  if (!plan.checkout_open) return null;
  if (cameFromIphone()) return SOLD_IN_APP;
  return plan.sold_here ? null : NOT_SOLD_HERE;
}

/** "$4.99", "€5.99", "24.99 zł", "1,990 Ft" */
export function money(amount: number, currency: Plan["currency"]): string {
  const sign = SIGNS[currency];
  if (!sign.startsWith(" ")) return `${sign}${amount.toFixed(2)}`;
  const digits = Number.isInteger(amount) ? 0 : 2;
  const number = amount.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${number}${sign}`;
}

/** Whether this visitor is in the EU or the UK, where VAT is in the price and 14 days to withdraw come with it. */
export function inEurope(plan: Plan): boolean {
  return plan.currency !== "usd";
}

/** Settings, beside an Apple subscription in the EU and the UK. Apple does this part itself. */
export const APPLE_WITHDRAWAL =
  "To withdraw from it within 14 days of subscribing, or of your first payment, open Purchase History in your Apple account.";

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
const cancelBy = (apple: boolean) => (apple ? "unless you cancel at least 24 hours before" : "unless you cancel before then");

/** What EU and UK law wants said right above the button. Stripe sends the emails, and documents the 7 days. */
function europeanTerms(plan: Plan, trial: boolean, apple: boolean): Offer["terms"] {
  if (!inEurope(plan)) return [];
  const days = trial ? "within 14 days of subscribing, or of your first payment" : "within 14 days of paying";
  if (apple) {
    return [{ when: "If you change your mind", what: `You can withdraw ${days}, in your Apple account under Purchase History.` }];
  }
  const repeated = plan.currency === "gbp" ? "about every 6 months" : "at least once a year";
  return [
    { when: "If you change your mind", what: `You can withdraw ${days}. You get that payment back in full. There's a button in Settings.` },
    { when: "Reminders", what: `You get an email ${trial ? "7 days before the trial ends, and " : ""}${repeated} while you subscribe.` },
  ];
}

/** What the locked screen says, for someone who has never subscribed or whose time has ended. */
export function offer(plan: Plan, now: number, opts: OfferOptions = {}): Offer {
  const price = opts.price ?? money(plan.price, plan.currency);
  const trialDays = opts.trialDays ?? (plan.trial_available ? plan.trial_days : 0);
  const trips = `up to ${plan.subscriber_trips} trips`;
  const cancel = opts.apple ? "Cancel in Settings, at least 24 hours before a payment" : "You can cancel at any time in Settings";
  const monthly = { when: "Every month after", what: `${price}, until you cancel. ${cancel}.` };
  const europe = europeanTerms(plan, trialDays > 0, opts.apple === true);
  if (trialDays > 0) {
    return {
      title: `Try it free for ${trialDays} days`,
      lead: `Track one trip for free. After that it's ${price} a month for ${trips}.`,
      terms: [
        { when: "Today", what: "Nothing. You confirm how you'll pay, but you aren't charged yet." },
        {
          when: planDate(now + trialDays * DAY_MS, now, opts),
          what: `Your first payment, ${price}, ${cancelBy(opts.apple === true)}.`,
        },
        monthly,
        ...europe,
      ],
      button: `Start free trial, then ${price} a month`,
    };
  }
  const saved = plan.trips_used > 0 ? "Your trips and their price history are saved. " : "";
  const terms = [{ when: "Today", what: `${price} for the first month.` }, monthly, ...europe];
  if (plan.payment_failed) {
    return {
      title: "Your payment didn't go through",
      lead: `${saved}Your last payment failed, so your trips are closed until it's paid.`,
      terms,
      button: `Subscribe and pay ${price} a month`,
    };
  }
  return {
    title: "Subscribe to keep tracking",
    lead: `${saved}A subscription tracks ${trips} and checks their prices every day.`,
    terms,
    button: `Subscribe and pay ${price} a month`,
  };
}

/** Settings, for a subscription that is closed until its last payment is fixed. */
export const UNPAID_DETAIL = "The last payment didn't go through, so your trips are closed until it's paid. Fix or cancel it there.";

/** What to do on Stripe's page, in its own button's words. "Change payment method" there only saves a card. */
export const STRIPE_FIX = "On Stripe's page, open your plan and choose \"Pay failed amount\". Then come back here.";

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
      title: "Payment problem",
      // Its days are over when the other store is what keeps the app open.
      detail:
        Date.parse(subscription.until) > now
          ? `The last payment didn't go through. Fix it by ${until} or your trips close until it's paid.`
          : "The last payment didn't go through. Fix or cancel it there.",
    };
  }
  if (subscription.is_trial) {
    return {
      title: "Free trial",
      detail: subscription.will_renew
        ? `Free until ${until}. Then ${price ? `${price} a month` : "you pay monthly"}, ${cancelBy(subscription.store === "app_store")}.`
        : `Ends on ${until}. You cancelled, so you won't be charged.`,
    };
  }
  return {
    title: "Subscribed",
    detail: subscription.will_renew
      ? `${price ? `${price} a month. ` : ""}Renews on ${until}.`
      : `Ends on ${until}. You cancelled, so it won't renew.`,
  };
}

export interface ThankYouText {
  title: string;
  /** What happens next with the money. */
  next: string;
  where: string;
}

/** Said once, right after subscribing. Null for a plan nobody has just paid for. */
export function thankYou(plan: Plan, now: number, opts: DateOptions = {}): ThankYouText | null {
  if ((plan.state !== "trial" && plan.state !== "subscribed") || !plan.until || plan.payment_failed) return null;
  const until = planDate(plan.until, now, opts);
  const apple = plan.store === "app_store";
  let next: string;
  if (plan.state === "trial") {
    next = plan.will_renew
      ? `Your free trial has started. Your first payment is on ${until}, ${cancelBy(apple)}.`
      : `Your free trial runs until ${until}. You won't be charged.`;
  } else {
    next = plan.will_renew ? `Your subscription renews on ${until}.` : `Your subscription runs until ${until}.`;
  }
  return {
    title: "Thanks for subscribing",
    next,
    where: "Your subscription works on the website and in the iPhone app, with the same sign-in. See or cancel it any time in Settings, under Subscription.",
  };
}

/** Whether Settings has anything to say about a plan. Free accounts have none. */
export function showsPlan(plan: Plan | null | undefined): plan is Plan {
  if (!plan?.subscriptions_enabled) return false;
  return plan.state !== "free" || plan.subscriptions.length > 0;
}

/**
 * The store still trying to charge someone whose last payment failed. Nothing
 * runs then, but the subscription is there to fix or cancel.
 */
export function unpaidStore(plan: Plan): Plan["store"] {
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
    return failed ? "If you subscribed with Apple, cancel that with Apple first, or Apple keeps charging you." : null;
  }
  const unpaid = unpaidStore(plan);
  const has = (store: Plan["store"]) => plan.subscriptions.some((found) => found.store === store && found.will_renew);
  if (unpaid === "app_store" || has("app_store")) {
    return "This doesn't stop your Apple subscription. Cancel that with Apple first, or Apple keeps charging you.";
  }
  if (unpaid === "stripe") return "This also cancels your subscription.";
  if (plan.subscriptions.some((found) => found.store === "stripe")) {
    const refundable = plan.subscriptions.some((found) => found.withdraw_until && !found.is_trial);
    const note = "This also cancels your subscription, without a refund for the time left on it.";
    return refundable ? `${note} To get your last payment back, withdraw from the subscription first.` : note;
  }
  return null;
}

/** "Mar 15", with the year once it isn't this one. */
const shortDate = (at: string, now: number, opts: DateOptions): string =>
  new Date(at).toLocaleDateString(opts.locale, {
    month: "short",
    day: "numeric",
    year: new Date(at).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric",
    timeZone: opts.timeZone,
  });

/** Settings' one line about the plan: "Trial · Renews Mar 15". */
export function planStatus(plan: Plan, now: number, opts: DateOptions = {}): string {
  if (plan.payment_failed) return unpaidStore(plan) ? "Payment problem · Checks stopped" : "Payment problem";
  if (plan.state === "ended") return "Expired · Checks stopped";
  if (plan.state !== "trial" && plan.state !== "subscribed") return "No active plan";
  const kind = plan.state === "trial" ? "Trial" : "Monthly";
  return plan.until ? `${kind} · ${plan.will_renew ? "Renews" : "Ends"} ${shortDate(plan.until, now, opts)}` : kind;
}

export interface PlanOffer {
  title: string;
  lead: string;
  price: string;
  about: string;
  /** What is charged and when, in order. */
  due: { when: string; what: string }[];
  /** Who takes the payment, and how it renews. */
  hint: string;
  button: string;
}

const COUNTS = ["no", "one", "two", "three", "four", "five"];
const trips = (count: number) => `${COUNTS[count] ?? count} active ${count === 1 ? "trip" : "trips"}`;

/** The redesigned plan page, for someone with no plan yet or whose time has ended. */
export function planOffer(plan: Plan, now: number, opts: OfferOptions = {}): PlanOffer {
  const price = opts.price ?? money(plan.price, plan.currency);
  const trialDays = opts.trialDays ?? (plan.trial_available ? plan.trial_days : 0);
  const trial = trialDays > 0;
  const ended = plan.state === "ended";
  const tax = plan.currency === "usd" ? "plus tax where it applies" : "VAT included";
  return {
    title: ended ? "Resume tracking" : trial ? "Start tracking" : "Track your trips",
    lead: ended
      ? "Price checks have stopped. Your history is saved."
      : "Get price alerts for your flights and hotels.",
    price,
    about: trial
      ? `${trialDays} days free with one active trip. Then ${price} per month for up to ${trips(plan.subscriber_trips)}, unless you ${opts.apple ? "cancel at least 24 hours before the trial ends" : "cancel before then"}.`
      : `Up to ${trips(plan.subscriber_trips)}. Your saved trips and history stay here.`,
    due: [
      ...(trial
        ? [
            { when: "Due today", what: "Nothing" },
            { when: `Starting ${planDate(now + trialDays * DAY_MS, now, opts)}`, what: `${price} per month` },
          ]
        : [
            { when: "Due today", what: price },
            { when: "Every month after", what: price },
          ]),
      ...europeanTerms(plan, trial, opts.apple === true),
    ],
    hint: opts.apple
      ? "Payment through your Apple Account. Renews monthly unless canceled in Apple Account Settings at least 24 hours before renewal."
      : `Payment through Stripe Link, ${tax}. Your statement may show LINK.COM*. Renews monthly until canceled in Settings. Access ends at the end of the paid period without a grace period.`,
    // The price stays on the button: a trial may not stand out more than what follows it (see `offer`).
    button: trial ? `Start free trial, then ${price} a month` : `Subscribe for ${price}/month`,
  };
}
