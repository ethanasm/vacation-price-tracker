import { deletionNote, offer, paysTwice, planDate, showsPlan, subscriptionText, unpaidStore, money, type Plan } from "../../lib/plan";

const NOW = Date.parse("2026-12-30T18:00:00Z");
const DATES = { locale: "en-US", timeZone: "UTC" };

const PLAN: Plan = {
  subscriptions_enabled: true,
  state: "new",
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
  currency: "usd",
  subscriber_trips: 3,
  trial_days: 14,
};
const RUNNING = {
  store: "stripe" as const,
  until: "2027-01-13T18:00:00Z",
  is_trial: false,
  will_renew: true,
  payment_failed: false,
  price: 4.99,
  currency: "usd" as const,
};

describe("planDate", () => {
  it("names the year only when it is another one", () => {
    expect(planDate("2026-12-31T00:00:00Z", NOW, DATES)).toBe("December 31");
    expect(planDate("2027-01-13T00:00:00Z", NOW, DATES)).toBe("January 13, 2027");
  });
});

describe("offer", () => {
  it("says when the first charge is and how much, for a trial", () => {
    const text = offer(PLAN, NOW, DATES);
    expect(text.title).toBe("Try it free for 14 days");
    expect(text.button).toBe("Start free trial, then $4.99 a month");
    expect(text.terms.map((term) => term.when)).toEqual(["Today", "January 13, 2027", "Every month after"]);
    expect(text.terms[1].what).toContain("$4.99");
    expect(text.terms[2].what).toContain("cancel at any time in Settings");
  });

  it("charges today without a trial, and says the trips are kept", () => {
    const text = offer({ ...PLAN, state: "ended", trial_available: false, trips_used: 2 }, NOW, DATES);
    expect(text.button).toMatch(/^Subscribe and pay /);
    expect(text.lead).toContain("Your trips and their price history are saved.");
    expect(text.terms[0]).toEqual({ when: "Today", what: "$4.99 for the first month." });
  });

  it("does not speak of saved trips to someone who has none", () => {
    expect(offer({ ...PLAN, trial_available: false }, NOW, DATES).lead).not.toContain("saved");
  });

  it("says so when the first payment failed", () => {
    const text = offer({ ...PLAN, state: "ended", trial_available: false, payment_failed: true }, NOW, DATES);
    expect(text.title).toBe("Your payment didn't go through");
    expect(text.terms[0].what).toContain("$4.99");
  });

  it("tells Apple's customers to cancel a day earlier", () => {
    expect(offer(PLAN, NOW, DATES).terms[1].what).toContain("unless you cancel before then");
    expect(offer(PLAN, NOW, { ...DATES, apple: true }).terms[1].what).toContain("at least 24 hours before");
    expect(offer(PLAN, NOW, { ...DATES, apple: true }).terms[2].what).toContain("at least 24 hours before");
  });

  it("uses the store's own price and trial when given", () => {
    const text = offer(PLAN, NOW, { ...DATES, price: "4,99 €", trialDays: 0 });
    expect(text.button).toMatch(/^Subscribe and pay /);
    expect(text.terms[0].what).toBe("4,99 € for the first month.");
  });
});

describe("subscriptionText", () => {
  it.each([
    [{}, "Subscribed", "$4.99 a month. Renews on January 13, 2027."],
    [{ will_renew: false }, "Subscribed", "Ends on January 13, 2027. You cancelled, so it won't renew."],
    [{ is_trial: true }, "Free trial", "Free until January 13, 2027. Then $4.99 a month, unless you cancel before then."],
    [{ is_trial: true, will_renew: false }, "Free trial", "Ends on January 13, 2027. You cancelled, so you won't be charged."],
    [
      { payment_failed: true, until: "2026-01-01T00:00:00Z" },
      "Payment problem",
      "The last payment didn't go through. Fix or cancel it there.",
    ],
    [{ payment_failed: true }, "Payment problem", "The last payment didn't go through. Fix it by January 13, 2027 or your trips close until it's paid."],
  ])("%j", (change, title, detail) => {
    expect(subscriptionText({ ...RUNNING, ...change }, money(4.99, "usd"), NOW, DATES)).toEqual({ title, detail });
  });
});

it("leaves out a price only the store knows", () => {
  const detail = (change: object) => subscriptionText({ ...RUNNING, ...change }, null, NOW, DATES).detail;
  expect(detail({})).toBe("Renews on January 13, 2027.");
  expect(detail({ is_trial: true })).toBe(
    "Free until January 13, 2027. Then you pay monthly, unless you cancel before then.",
  );
  expect(detail({ is_trial: true, store: "app_store" })).toContain("unless you cancel at least 24 hours before.");
});

describe("a failed first payment", () => {
  const unpaid: Plan = { ...PLAN, state: "ended", payment_failed: true, store: "app_store" };

  it("leaves a subscription to manage", () => {
    expect(unpaidStore(unpaid)).toBe("app_store");
    expect(unpaidStore({ ...unpaid, subscriptions: [RUNNING] })).toBeNull();
    expect(unpaidStore({ ...unpaid, payment_failed: false })).toBeNull();
  });

  it("is mentioned before deleting the account", () => {
    expect(deletionNote(unpaid)).toContain("Apple keeps charging you");
    expect(deletionNote({ ...unpaid, store: "stripe" })).toBe("This also cancels your subscription.");
  });
});

it("does not ask to cancel what is cancelled already", () => {
  const apple = { ...RUNNING, store: "app_store" as const };
  expect(paysTwice({ ...PLAN, subscriptions: [RUNNING, apple] })).toBe(true);
  expect(paysTwice({ ...PLAN, subscriptions: [RUNNING, { ...apple, will_renew: false }] })).toBe(false);
  expect(paysTwice({ ...PLAN, subscriptions: [apple, apple] })).toBe(false);
  expect(deletionNote({ ...PLAN, subscriptions: [{ ...apple, will_renew: false }] })).toBeNull();
});

describe("showsPlan", () => {
  it("is quiet while subscriptions are off, and for free accounts that pay nothing", () => {
    expect(showsPlan(null)).toBe(false);
    expect(showsPlan({ ...PLAN, subscriptions_enabled: false })).toBe(false);
    expect(showsPlan({ ...PLAN, state: "free" })).toBe(false);
    expect(showsPlan({ ...PLAN, state: "free", subscriptions: [RUNNING] })).toBe(true);
    expect(showsPlan(PLAN)).toBe(true);
  });
});

describe("deletionNote", () => {
  it("warns that Apple keeps charging, and that a web subscription ends", () => {
    expect(deletionNote(null)).toBeNull();
    expect(deletionNote(null, true)).toContain("cancel that with Apple first");
    expect(deletionNote(PLAN)).toBeNull();
    expect(deletionNote({ ...PLAN, subscriptions: [RUNNING] })).toContain("cancels your subscription");
    expect(deletionNote({ ...PLAN, subscriptions: [RUNNING, { ...RUNNING, store: "app_store" }] })).toContain(
      "Apple keeps charging you",
    );
  });
});

describe("in the EU and the UK", () => {
  it.each([
    [4.99, "usd", "$4.99"],
    [129, "czk", "129 Kč"],
    [1990, "huf", "1,990 Ft"],
    [24.99, "pln", "24.99 zł"],
    [69, "sek", "69 kr"],
  ] as const)("writes %s %s as %s", (amount, currency, text) => {
    expect(money(amount, currency)).toBe(text);
  });

  const german: Plan = { ...PLAN, price: 5.99, currency: "eur" };
  const added = (plan: Plan, opts = {}) => offer(plan, NOW, { ...DATES, ...opts }).terms.slice(-2);

  it("shows the local price, with the right to withdraw and the reminders above the button", () => {
    expect(offer(german, NOW, DATES).button).toBe("Start free trial, then €5.99 a month");
    const [change, reminders] = added(german);
    expect(change.what).toContain("within 14 days of subscribing, or of your first payment");
    expect(reminders.what).toBe("You get an email 7 days before the trial ends, and at least once a year while you subscribe.");
    expect(added({ ...german, currency: "gbp", trial_available: false })[1].what).toBe(
      "You get an email about every 6 months while you subscribe.",
    );
    expect(added({ ...german, trial_available: false })[0].what).toContain("within 14 days of paying");
  });

  it("points Apple's customers to Apple", () => {
    expect(added(german, { apple: true })[1].what).toContain("under Purchase History");
  });

  it("says how to get the last payment back before deleting the account", () => {
    const paid = { ...RUNNING, withdraw_until: "2027-01-10T18:00:00Z" };
    expect(deletionNote({ ...PLAN, subscriptions: [paid] })).toContain("withdraw from the subscription first");
    expect(deletionNote({ ...PLAN, subscriptions: [{ ...paid, is_trial: true }] })).not.toContain("withdraw");
  });
});
