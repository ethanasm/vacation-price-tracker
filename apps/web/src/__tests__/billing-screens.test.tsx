import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import DashboardLayout from "../app/trips/layout";
import SubscribedPage from "../app/trips/subscribed/page";
import { SubscribeScreen } from "../components/billing/subscribe-screen";
import { SubscriptionPanel } from "../components/billing/subscription-panel";
import { ApiError, api } from "../lib/api";
import { noteArrival } from "../lib/arrival";
import { redirectTo } from "../lib/navigation";
import { thankYou, type Plan } from "../lib/plan";
import { forgetThanks } from "../lib/thanks";

const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockRouter = { replace: mockReplace, push: mockPush };
let mockPath = "/trips";
jest.mock("next/navigation", () => ({ useRouter: () => mockRouter, usePathname: () => mockPath }));
jest.mock("../lib/navigation", () => ({ redirectTo: jest.fn(), leaveApp: jest.fn() }));
const mockError = jest.fn();
jest.mock("sonner", () => ({
  toast: { error: (...args: unknown[]) => mockError(...args), success: jest.fn() },
}));
jest.mock("../components/shell/sign-band", () => ({
  SignBand: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
const mockAuth = {
  user: { id: "u1", email: "sam@example.com", locked: true } as { id: string; email: string; locked: boolean } | null,
  isLoading: false,
  lockedEarly: false,
  logout: jest.fn().mockResolvedValue(undefined),
  refreshUser: jest.fn().mockResolvedValue(true),
};
jest.mock("../context/AuthContext", () => ({ useAuth: () => mockAuth }));

const arriveBy = (link: string) => {
  window.history.replaceState(null, "", link);
  noteArrival();
};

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
const WEB = {
  store: "stripe" as const,
  until: "2099-01-13T18:00:00Z",
  is_trial: false,
  will_renew: true,
  payment_failed: false,
  price: 4.99,
  currency: "usd" as const,
};

const plan = jest.spyOn(api.billing, "plan");
const checkout = jest.spyOn(api.billing, "checkout");
const portal = jest.spyOn(api.billing, "portal");
const refresh = jest.spyOn(api.billing, "refresh");
const withdraw = jest.spyOn(api.billing, "withdraw");
const finish = jest.spyOn(api.billing, "finishCheckout");
const me = jest.spyOn(api.auth, "me");

beforeEach(() => {
  jest.clearAllMocks();
  mockPath = "/trips";
  mockAuth.user = { id: "u1", email: "sam@example.com", locked: true };
  mockAuth.isLoading = false;
  mockAuth.lockedEarly = false;
  plan.mockResolvedValue(PLAN);
  refresh.mockResolvedValue(undefined);
  localStorage.clear();
});

describe("the lock", () => {
  const page = <DashboardLayout>the trips</DashboardLayout>;

  it("shows the subscribe screen in place of a page", async () => {
    render(page);
    expect(await screen.findByRole("button", { name: "Start free trial, then $4.99 a month" })).toBeInTheDocument();
    expect(screen.queryByText("the trips")).not.toBeInTheDocument();
  });

  it.each(["/trips/settings", "/trips/subscribed"])("leaves %s open", (path) => {
    mockPath = path;
    render(page);
    expect(screen.getByText("the trips")).toBeInTheDocument();
  });

  it("is not there for an open account", () => {
    mockAuth.user = { id: "u1", email: "sam@example.com", locked: false };
    render(page);
    expect(screen.getByText("the trips")).toBeInTheDocument();
  });
});

describe("a lock heard about before the account", () => {
  it.each([
    [true, false],
    [false, true],
  ])("lockedEarly %s shows the page: %s", (early, shown) => {
    mockAuth.user = null;
    mockAuth.isLoading = true;
    mockAuth.lockedEarly = early;
    render(<DashboardLayout>the trips</DashboardLayout>);
    expect(screen.queryByText("the trips") !== null).toBe(shown);
  });
});

/** Back, with the page as it was left. */
const comeBack = (persisted: boolean) =>
  act(() => {
    globalThis.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
  });

describe("SubscribeScreen", () => {
  it("can be used again after Back from Stripe", async () => {
    checkout.mockResolvedValue("https://checkout.stripe.com/c/1");
    render(<SubscribeScreen />);
    await userEvent.click(await screen.findByRole("button", { name: "Start free trial, then $4.99 a month" }));
    comeBack(false);
    expect(screen.getByRole("button", { name: "Opening the payment page…" })).toBeDisabled();
    comeBack(true);
    expect(screen.getByRole("button", { name: "Start free trial, then $4.99 a month" })).toBeEnabled();
  });

  it.each([
    ["a subscription that doesn't work", "conflict", false],
    ["one we can't open yet", "already-subscribed", true],
  ])("says why it won't sell: %s", async (_name, type, locked) => {
    me.mockResolvedValue({ locked } as never);
    checkout.mockRejectedValue(new ApiError(409, "Conflict", "Please write to support.", `https://x/${type}`));
    render(<SubscribeScreen />);
    await userEvent.click(await screen.findByRole("button", { name: "Start free trial, then $4.99 a month" }));
    await waitFor(() => expect(mockError.mock.calls[0][1].description).toBe("Please write to support."));
    expect(mockAuth.refreshUser).not.toHaveBeenCalled();
  });

  it("says when signing out failed", async () => {
    mockAuth.logout.mockRejectedValueOnce(new Error("offline"));
    render(<SubscribeScreen />);
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(mockError.mock.calls[0][0]).toContain("Couldn't sign you out"));
  });

  it("opens Stripe's page and says what the statement shows", async () => {
    checkout.mockResolvedValue("https://checkout.stripe.com/c/1");
    render(<SubscribeScreen />);
    await userEvent.click(await screen.findByRole("button", { name: "Start free trial, then $4.99 a month" }));
    expect(redirectTo).toHaveBeenCalledWith("https://checkout.stripe.com/c/1");
    expect(screen.getByText(/LINK\.COM/)).toBeInTheDocument();
  });

  it("shows a price with VAT in it in the EU and the UK", async () => {
    plan.mockResolvedValue({ ...PLAN, price: 5.99, currency: "eur" });
    render(<SubscribeScreen />);
    expect(await screen.findByRole("button", { name: "Start free trial, then €5.99 a month" })).toBeInTheDocument();
    expect(screen.getByText(/The price includes VAT/)).toBeInTheDocument();
    expect(screen.queryByText(/plus tax/)).not.toBeInTheDocument();
  });

  it("opens the app when the account turns out to be paid", async () => {
    me.mockResolvedValue({ locked: false } as never);
    checkout.mockRejectedValue(new ApiError(409, "Conflict", "Already subscribed", "https://x/already-subscribed"));
    render(<SubscribeScreen />);
    await userEvent.click(await screen.findByRole("button", { name: "Start free trial, then $4.99 a month" }));
    await waitFor(() => expect(mockAuth.refreshUser).toHaveBeenCalled());
    expect(mockError).not.toHaveBeenCalled();
  });

  it("says nobody was charged when the payment page doesn't open", async () => {
    checkout.mockRejectedValue(new ApiError(503, "Unavailable"));
    render(<SubscribeScreen />);
    await userEvent.click(await screen.findByRole("button", { name: "Start free trial, then $4.99 a month" }));
    await waitFor(() => expect(mockError.mock.calls[0][1].description).toContain("haven't been charged"));
  });

  it("sends someone whose Apple payment failed to Apple", async () => {
    plan.mockResolvedValue({ ...PLAN, state: "ended", trial_available: false, payment_failed: true, store: "app_store" });
    render(<SubscribeScreen />);
    expect(await screen.findByRole("link", { name: "Fix payment with Apple" })).toHaveAttribute(
      "href",
      "https://apps.apple.com/account/subscriptions",
    );
    expect(screen.queryByRole("button", { name: "Subscribe" })).not.toBeInTheDocument();
  });

  it("offers no payment while payments are closed, and every way out", async () => {
    plan.mockResolvedValue({ ...PLAN, checkout_open: false });
    render(<SubscribeScreen />);
    expect(await screen.findByText(/aren't open yet/)).toBeInTheDocument();
    for (const name of ["Settings and delete account", "Contact support", "Privacy", "Terms"]) {
      expect(screen.getByRole("link", { name })).toBeInTheDocument();
    }
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(mockAuth.logout).toHaveBeenCalled();
  });

  it("shows no price where the website doesn't sell, and still lets a payer in", async () => {
    plan.mockResolvedValue({ ...PLAN, state: "ended", sold_here: false });
    render(<SubscribeScreen />);
    expect(await screen.findByRole("heading", { name: "Not sold on our website in your country yet" })).toBeInTheDocument();
    expect(screen.getByText(/Your trips and their price history are saved/)).toBeInTheDocument();
    expect(screen.queryByText(/4\.99/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
  });

  it("lets a failed payment be fixed from anywhere, in the store it belongs to", async () => {
    const failed = { ...PLAN, state: "ended" as const, trial_available: false, payment_failed: true, sold_here: false };
    plan.mockResolvedValue({ ...failed, store: "stripe" });
    portal.mockResolvedValue("https://billing.stripe.com/p/1");
    const { unmount } = render(<SubscribeScreen />);
    await userEvent.click(await screen.findByRole("button", { name: "Fix payment" }));
    await waitFor(() => expect(redirectTo).toHaveBeenCalledWith("https://billing.stripe.com/p/1"));
    expect(screen.getByText(/open your plan and choose "Pay failed amount"/)).toBeInTheDocument();
    expect(screen.queryByText(/Not sold|4\.99/)).not.toBeInTheDocument();
    // Where the website sells too: a new subscription could charge beside the old one.
    unmount();
    me.mockResolvedValueOnce({ locked: true } as never);
    plan.mockResolvedValue({ ...failed, store: "stripe", sold_here: true });
    const second = render(<SubscribeScreen />);
    expect(await screen.findByRole("button", { name: "Fix payment" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Subscribe/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(mockError).toHaveBeenCalledWith("The payment hasn't gone through yet"));
    second.unmount();
    plan.mockResolvedValue({ ...failed, store: "app_store" });
    render(<SubscribeScreen />);
    expect(await screen.findByRole("link", { name: "Fix payment with Apple" })).toBeInTheDocument();
  });

  it("takes the price away when the server says it doesn't sell here", async () => {
    plan.mockResolvedValueOnce(PLAN).mockResolvedValue({ ...PLAN, sold_here: false });
    checkout.mockRejectedValueOnce(new ApiError(409, "Conflict", "Not sold.", "https://x/problems/not-sold-here"));
    render(<SubscribeScreen />);
    await userEvent.click(await screen.findByRole("button", { name: /^Start free trial/ }));
    expect(await screen.findByRole("heading", { name: /Not sold on our website/ })).toBeInTheDocument();
  });

  it("checks again, and says when nothing was found", async () => {
    me.mockResolvedValueOnce({ locked: true } as never).mockResolvedValueOnce({ locked: false } as never);
    render(<SubscribeScreen />);
    await userEvent.click(await screen.findByRole("button", { name: "Check again" }));
    await waitFor(() => expect(mockError.mock.calls[0][0]).toContain("No subscription found"));
    expect(mockAuth.refreshUser).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole("button", { name: "Check again" }));
    await waitFor(() => expect(mockAuth.refreshUser).toHaveBeenCalled());
  });

  it("says when the check itself failed", async () => {
    refresh.mockRejectedValue(new ApiError(503, "Unavailable"));
    me.mockResolvedValueOnce({ locked: true } as never).mockResolvedValueOnce({ locked: false } as never);
    render(<SubscribeScreen />);
    await userEvent.click(await screen.findByRole("button", { name: "Check again" }));
    await waitFor(() => expect(mockError.mock.calls[0][0]).toContain("Couldn't check"));
    // One store's answer was enough.
    await userEvent.click(await screen.findByRole("button", { name: "Check again" }));
    await waitFor(() => expect(mockAuth.refreshUser).toHaveBeenCalled());
    expect(mockError).toHaveBeenCalledTimes(1);
  });

  it("can ask for the plan again", async () => {
    plan.mockRejectedValueOnce(new ApiError(500, "no"));
    render(<SubscribeScreen />);
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Start free trial, then $4.99 a month" })).toBeInTheDocument();
  });
});

describe("SubscriptionPanel", () => {
  it("shows nothing for a free account", () => {
    const { container } = render(<SubscriptionPanel plan={{ ...PLAN, state: "free" }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("opens the store each subscription was bought in, and warns about paying twice", async () => {
    portal.mockResolvedValue("https://billing.stripe.com/p/1");
    render(<SubscriptionPanel plan={{ ...PLAN, state: "subscribed", subscriptions: [WEB, { ...WEB, store: "app_store" }] }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("paying twice");
    expect(screen.getByRole("link", { name: "Manage subscription" })).toHaveAttribute(
      "href",
      "https://apps.apple.com/account/subscriptions",
    );
    await userEvent.click(screen.getByRole("button", { name: "Manage subscription" }));
    expect(redirectTo).toHaveBeenCalledWith("https://billing.stripe.com/p/1");
  });

  it("doesn't ask for a second payment while Apple's subscription runs", () => {
    const owed = { ...WEB, payment_failed: true, until: "2026-01-01T00:00:00Z" };
    render(<SubscriptionPanel plan={{ ...PLAN, state: "subscribed", subscriptions: [{ ...WEB, store: "app_store" }, owed] }} />);
    expect(screen.getByText("Payment problem on the website")).toBeInTheDocument();
    expect(screen.queryByText(/Pay failed amount/)).not.toBeInTheDocument();
  });

  it("says when the billing page doesn't open", async () => {
    portal.mockRejectedValue(new ApiError(503, "no"));
    render(<SubscriptionPanel plan={{ ...PLAN, state: "subscribed", subscriptions: [WEB] }} />);
    await userEvent.click(screen.getByRole("button", { name: "Manage subscription" }));
    await waitFor(() => expect(mockError).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps a failed payment manageable, in either store", async () => {
    const unpaid = { ...PLAN, state: "ended" as const, payment_failed: true };
    portal.mockResolvedValue("https://billing.stripe.com/p/1");
    const { rerender } = render(<SubscriptionPanel plan={{ ...unpaid, store: "stripe" }} />);
    expect(screen.getByText("Payment problem on the website")).toBeInTheDocument();
    expect(screen.getByText(/open your plan and choose "Pay failed amount"/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Manage subscription" }));
    expect(redirectTo).toHaveBeenCalledWith("https://billing.stripe.com/p/1");
    comeBack(true);
    expect(screen.getByRole("button", { name: "Manage subscription" })).toBeEnabled();
    rerender(<SubscriptionPanel plan={{ ...unpaid, store: "app_store" }} />);
    expect(screen.queryByText(/Stripe/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Manage subscription" })).toHaveAttribute(
      "href",
      "https://apps.apple.com/account/subscriptions",
    );
  });

  it("offers another try when the plan didn't load", async () => {
    const retry = jest.fn();
    render(<SubscriptionPanel plan={null} failed onRetry={retry} />);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalled();
  });

  it("withdraws after one confirmation, and says why when it can't", async () => {
    const done = jest.fn();
    const paid = { ...WEB, price: 5.99, currency: "eur" as const, withdraw_until: "2099-01-10T18:00:00Z" };
    render(<SubscriptionPanel plan={{ ...PLAN, state: "subscribed", subscriptions: [paid] }} onWithdrawn={done} />);
    expect(screen.getByText(/€5\.99 a month/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Withdraw from contract here" }));
    expect(withdraw).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("last payment back in full");
    withdraw.mockRejectedValueOnce(new ApiError(409, "Conflict", "Too late."));
    await userEvent.click(screen.getByRole("button", { name: "Confirm withdrawal" }));
    await waitFor(() => expect(mockError.mock.calls[0][1].description).toBe("Too late."));
    expect(done).not.toHaveBeenCalled();
    withdraw.mockResolvedValueOnce(undefined);
    await userEvent.click(screen.getByRole("button", { name: "Confirm withdrawal" }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  describe("after a link from the iPhone app", () => {
    beforeEach(() => {
      arriveBy("/trips/new?from=pinpoints_ios");
    });
    afterEach(() => {
      arriveBy("/?from=pinpoints");
      window.history.replaceState(null, "", "/");
    });

    it("offers no website checkout and still lets a payer in", async () => {
      plan.mockResolvedValue(PLAN);
      render(<SubscribeScreen />);
      expect(await screen.findByRole("heading", { name: "Subscribe in the Vacation Price Tracker iPhone app" })).toBeInTheDocument();
      expect(screen.queryByText(/4\.99|Stripe/)).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
    });

    it("knows it from the address when a locked account opens the link", async () => {
      arriveBy("/?from=pinpoints");
      window.history.replaceState(null, "", "/trips/new?from=pinpoints_ios");
      mockPath = "/trips/new";
      plan.mockResolvedValue(PLAN);
      render(<DashboardLayout>the trips</DashboardLayout>);
      expect(await screen.findByText("Subscribe in the Vacation Price Tracker iPhone app")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /free trial|pay/i })).not.toBeInTheDocument();
    });

    it("offers none in Settings either", () => {
      render(<SubscriptionPanel plan={PLAN} />);
      expect(screen.getByText(/Subscribe in the Vacation Price Tracker iPhone app/)).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "See the price" })).not.toBeInTheDocument();
    });

    it("changes nothing for a failed payment or a running subscription", async () => {
      plan.mockResolvedValue({ ...PLAN, state: "ended", payment_failed: true, store: "stripe" });
      const screen1 = render(<SubscribeScreen />);
      expect(await screen.findByRole("button", { name: "Fix payment" })).toBeInTheDocument();
      screen1.unmount();
      render(<SubscriptionPanel plan={{ ...PLAN, state: "subscribed", store: "stripe", subscriptions: [WEB] }} />);
      expect(screen.queryByText(/iPhone app/)).not.toBeInTheDocument();
    });
  });

  it("promises no price in Settings where the website doesn't sell", () => {
    render(<SubscriptionPanel plan={{ ...PLAN, sold_here: false }} />);
    expect(screen.getByText(/Not sold on our website/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "See the price" })).not.toBeInTheDocument();
  });

  it("offers a withdrawal only where there is a right to one", () => {
    const apple = { ...WEB, store: "app_store" as const, price: null };
    const { rerender } = render(<SubscriptionPanel plan={{ ...PLAN, state: "subscribed", subscriptions: [WEB, apple] }} />);
    expect(screen.queryByText(/withdraw/i)).not.toBeInTheDocument();
    rerender(<SubscriptionPanel plan={{ ...PLAN, currency: "gbp", state: "subscribed", subscriptions: [apple] }} />);
    expect(screen.getByText(/open Purchase History/)).toBeInTheDocument();
  });

  it("points an ended account to the price", () => {
    render(<SubscriptionPanel plan={{ ...PLAN, state: "ended" }} />);
    expect(screen.getByRole("link", { name: "See the price" })).toHaveAttribute("href", "/trips");
  });
});

describe("ThankYou", () => {
  const page = <DashboardLayout>the trips</DashboardLayout>;
  const TRIAL: Plan = { ...PLAN, state: "trial", until: "2099-01-13T18:00:00Z", will_renew: true, store: "stripe" };
  const unlocked = () => {
    mockAuth.user = { id: "u1", email: "sam@example.com", locked: false };
  };
  /** Presses Subscribe, and leaves for Stripe's page. */
  const subscribe = async () => {
    checkout.mockResolvedValue("https://pay.example");
    const { unmount } = render(<SubscribeScreen />);
    await userEvent.click(await screen.findByRole("button", { name: /^Start free trial/ }));
    unmount();
  };

  it("thanks once, on the first page that opens after paying", async () => {
    await subscribe();
    unlocked();
    plan.mockRejectedValueOnce(new Error("down")).mockResolvedValue(TRIAL);
    const first = render(page);
    await act(async () => {});
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    first.unmount();
    const second = render(page);
    expect(await screen.findByRole("alertdialog", { name: "Thanks for subscribing" })).toBeInTheDocument();
    expect(screen.getByText(/Your first payment is on January 13, 2099, unless you cancel before then/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Done" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    second.unmount();
    plan.mockClear();
    render(page);
    expect(plan).not.toHaveBeenCalled();
  });

  it("waits while the account is locked, and never thanks another one", async () => {
    await subscribe();
    const { unmount } = render(page);
    await screen.findByRole("button", { name: /^Start free trial/ });
    unmount();
    plan.mockClear();
    mockAuth.user = { id: "u2", email: "kim@example.com", locked: false };
    render(page);
    expect(plan).not.toHaveBeenCalled();
  });

  it("doesn't thank someone for fixing a payment", async () => {
    await subscribe();
    plan.mockResolvedValue({ ...PLAN, state: "ended", payment_failed: true, store: "stripe" });
    const { unmount } = render(<SubscribeScreen />);
    await screen.findByRole("button", { name: "Fix payment" });
    unmount();
    unlocked();
    plan.mockClear();
    render(page);
    expect(plan).not.toHaveBeenCalled();
  });

  it("leaves it to the iPhone app when the subscription was bought there after all", async () => {
    await subscribe();
    unlocked();
    plan.mockResolvedValue({ ...TRIAL, store: "app_store" });
    render(page);
    await waitFor(() => expect(localStorage).toHaveLength(0));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("forgets a payment page nobody paid on, and waits for the page that checks the payment", async () => {
    await subscribe();
    unlocked();
    plan.mockClear();
    mockPath = "/trips/subscribed";
    const { unmount } = render(page);
    unmount();
    mockPath = "/trips";
    const later = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 86_400_000);
    render(page);
    later.mockRestore();
    expect(plan).not.toHaveBeenCalled();
  });

  it("opens the app without a message where the browser keeps nothing", async () => {
    const broken = () => {
      throw new Error("no storage");
    };
    const spies = (["getItem", "setItem", "removeItem"] as const).map((name) =>
      jest.spyOn(Storage.prototype, name).mockImplementation(broken),
    );
    await subscribe();
    unlocked();
    render(page);
    expect(screen.getByText("the trips")).toBeInTheDocument();
    forgetThanks();
    for (const spy of spies) spy.mockRestore();
  });

  it("says what comes next", () => {
    const next = (change: Partial<Plan>) => thankYou({ ...TRIAL, ...change }, 0, { timeZone: "UTC" })?.next;
    expect(next({ will_renew: false })).toBe("Your free trial runs until January 13, 2099. You won't be charged.");
    expect(next({ store: "app_store" })).toContain("at least 24 hours before");
    expect(next({ state: "subscribed" })).toBe("Your subscription renews on January 13, 2099.");
    expect(next({ state: "subscribed", will_renew: false })).toBe("Your subscription runs until January 13, 2099.");
    expect(next({ state: "free" })).toBeUndefined();
    expect(next({ payment_failed: true })).toBeUndefined();
  });
});

describe("SubscribedPage", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    globalThis.history.replaceState(null, "", "/trips/subscribed?session_id=cs_test_1");
  });
  afterEach(() => jest.useRealTimers());
  const pass = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

  it("opens the app once the payment is through, asking again when it isn't yet", async () => {
    finish.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<SubscribedPage />);
    expect(screen.getByText("Setting up your subscription…")).toBeInTheDocument();
    await pass(0);
    await pass(2_000);
    await pass(4_000);
    expect(mockReplace).toHaveBeenCalledWith("/trips");
    expect(finish).toHaveBeenCalledWith("cs_test_1");
    expect(mockAuth.refreshUser).toHaveBeenCalledTimes(1);
  });

  it("says not to pay again when it takes long, and can check again", async () => {
    finish.mockResolvedValue(false);
    render(<SubscribedPage />);
    for (const wait of [0, 2_000, 4_000, 8_000]) await pass(wait);
    expect(screen.getByText(/Don't pay again/)).toBeInTheDocument();
    finish.mockResolvedValue(true);
    act(() => screen.getByRole("button", { name: "Check again" }).click());
    await pass(0);
    expect(mockReplace).toHaveBeenCalledWith("/trips");
  });

  it("doesn't open the trips while the app hasn't heard", async () => {
    finish.mockResolvedValue(true);
    mockAuth.refreshUser.mockResolvedValueOnce(false);
    render(<SubscribedPage />);
    await pass(0);
    expect(screen.getByText(/Don't pay again/)).toBeInTheDocument();
  });

  it("goes to the trips without a payment to look for", () => {
    globalThis.history.replaceState(null, "", "/trips/subscribed");
    render(<SubscribedPage />);
    expect(mockReplace).toHaveBeenCalledWith("/trips");
  });

  it("stops asking once the person has left", async () => {
    finish.mockResolvedValue(false);
    const { unmount } = render(<SubscribedPage />);
    unmount();
    await pass(20_000);
    expect(finish).not.toHaveBeenCalled();
  });
});
