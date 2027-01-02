import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
let mockQuery = "";
let mockPath = "/trips";
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => mockPath,
  useSearchParams: () => new URLSearchParams(mockQuery),
}));
const mockAuth = {
  user: null as Record<string, unknown> | null,
  isLoading: false,
  logout: jest.fn(),
  refreshUser: jest.fn(),
  setAiSharing: jest.fn(),
};
jest.mock("@/context/AuthContext", () => ({ useAuth: () => mockAuth }));
const mockFeatures = { journeysV2: true, ready: true };
jest.mock("@/context/FeaturesContext", () => ({ useFeatures: () => mockFeatures }));
const mockTheme = { mode: "light", setMode: jest.fn() };
jest.mock("@/context/ThemeContext", () => ({ useTheme: () => mockTheme }));
jest.mock("@/components/ui/theme-toggle", () => ({ ThemeToggle: () => null }));
jest.mock("@/components/chat/chat-panel-with-forms", () => ({ ChatPanelWithForms: () => null }));
jest.mock("@/lib/chat-provider", () => ({ ChatProvider: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("@/components/admin-users-card", () => ({ AdminUsersCard: () => <p>people</p> }));
jest.mock("@/components/settings/admin-flags-card", () => ({ AdminFlagsCard: () => <p>switches</p> }));
jest.mock("@/lib/navigation", () => ({ redirectTo: jest.fn(), leaveApp: jest.fn() }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { toast } from "sonner";
import HomePage from "@/app/home-page";
import DashboardLayout from "@/app/trips/layout";
import SettingsRoute from "@/app/trips/settings/page";
import { AiOptional } from "@/components/chat/ai-consent";
import { ApiError, api } from "@/lib/api";
import { redirectTo } from "@/lib/navigation";
import type { Plan } from "@/lib/plan";

const PLAN: Plan = {
  subscriptions_enabled: true, state: "new", trips_used: 0, trips_allowed: 0, until: null, will_renew: false, payment_failed: false,
  subscriptions: [], checkout_open: true, sold_here: true, store: null, trial_available: true, price: 4.99, price_usd: 4.99, currency: "usd",
  subscriber_trips: 3, trial_days: 14,
};
const WEB = { store: "stripe" as const, until: "2099-04-01T18:00:00Z", is_trial: false, will_renew: true, payment_failed: false, price: 4.99, currency: "usd" as const };
const PAID: Plan = { ...PLAN, state: "subscribed", trips_allowed: 3, until: WEB.until, will_renew: true, store: "stripe", subscriptions: [WEB] };
const ME = { id: "u1", email: "alex@example.com", locked: false, is_admin: false, email_notifications_enabled: true, push_notifications_enabled: false, ai_sharing_allowed: null };

const spy = {
  plan: jest.spyOn(api.billing, "plan"),
  checkout: jest.spyOn(api.billing, "checkout"),
  portal: jest.spyOn(api.billing, "portal"),
  refresh: jest.spyOn(api.billing, "refresh"),
  me: jest.spyOn(api.auth, "me"),
  current: jest.spyOn(api.drafts, "current"),
  discard: jest.spyOn(api.drafts, "discard"),
  notices: jest.spyOn(api.users, "setNotifications"),
  remove: jest.spyOn(api.users, "deleteAccount"),
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = async (name: string | RegExp) => {
  await act(async () => void fireEvent.click(button(name)));
};
const sheet = () => within(screen.getByRole("dialog"));
const pressIn = async (name: string | RegExp) => {
  await act(async () => void fireEvent.click(sheet().getByRole("button", { name })));
};

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery = "";
  mockPath = "/trips";
  mockAuth.user = { ...ME };
  mockAuth.logout.mockResolvedValue(undefined);
  mockAuth.refreshUser.mockResolvedValue(true);
  mockAuth.setAiSharing.mockResolvedValue(undefined);
  spy.plan.mockResolvedValue(PAID);
  spy.refresh.mockResolvedValue(undefined);
  spy.me.mockResolvedValue({ locked: true } as never);
  spy.current.mockResolvedValue(null);
  spy.discard.mockResolvedValue(undefined as never);
  spy.notices.mockResolvedValue(undefined as never);
  spy.remove.mockResolvedValue(undefined as never);
});

describe("the plan page", () => {
  const open = async (plan: Partial<Plan> = {}) => {
    mockAuth.user = { ...ME, locked: true };
    spy.plan.mockResolvedValue({ ...PLAN, ...plan });
    await act(async () => void render(<DashboardLayout>the trips</DashboardLayout>));
    expect(screen.queryByText("the trips")).toBeNull();
  };

  it("says what is due today and what comes after the trial", async () => {
    await open();
    expect(screen.getByRole("heading", { name: "Start tracking" })).toBeInTheDocument();
    expect(screen.getByText("Nothing")).toBeInTheDocument();
    expect(screen.getByText(/LINK\.COM/)).toBeInTheDocument();
    expect(screen.getByText("Signed in as alex@example.com")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Settings/ })).toHaveAttribute("href", "/trips/settings");
  });

  it("opens the payment page", async () => {
    spy.checkout.mockResolvedValue("https://pay.example");
    await open();
    await press(/Start free trial, then \$4.99 a month/);
    expect(redirectTo).toHaveBeenCalledWith("https://pay.example");
    expect(button("Opening the payment page…")).toHaveAttribute("aria-disabled", "true");
    await press("Opening the payment page…");
    expect(spy.checkout).toHaveBeenCalledTimes(1);
  });

  it("asks for the whole price once the trial is used", async () => {
    await open({ state: "ended", trial_available: false });
    expect(screen.getByRole("heading", { name: "Resume tracking" })).toBeInTheDocument();
    expect(screen.queryByText("Nothing")).toBeNull();
    expect(button(/Subscribe for \$4\.99/)).toBeInTheDocument();
  });

  it("looks for a subscription again", async () => {
    await open();
    await press("Already subscribed? Check again");
    expect(spy.refresh).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("No subscription found for this account", expect.anything());
  });

  it.each([
    ["stripe", "button", "Fix payment"],
    ["app_store", "link", "Fix payment with Apple"],
  ] as const)("sends a failed %s payment to be fixed, and sells nothing new", async (store, role, name) => {
    spy.portal.mockResolvedValue("https://portal.example");
    await open({ state: "ended", payment_failed: true, store });
    expect(screen.queryByRole("button", { name: /Subscribe|free trial/ })).toBeNull();
    const fix = screen.getByRole(role, { name });
    if (role === "button") {
      await act(async () => void fireEvent.click(fix));
      expect(spy.portal).toHaveBeenCalledTimes(1);
    } else expect(fix).toHaveAttribute("href", expect.stringContaining("apple.com"));
  });

  it("says so when nothing is for sale", async () => {
    await open({ checkout_open: false });
    expect(screen.getByText("Subscriptions aren't open yet. Please come back soon.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /free trial|Check again/ })).toBeNull();
  });

  it("says so in a country it isn't sold in", async () => {
    await open({ sold_here: false, state: "ended" });
    expect(screen.getByText(/Your trips and their price history are saved/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Subscribe for/ })).toBeNull();
  });

  it("loads the plan again after a failure", async () => {
    mockAuth.user = { ...ME, locked: true };
    spy.plan.mockRejectedValueOnce(new Error("down"));
    await act(async () => void render(<DashboardLayout>the trips</DashboardLayout>));
    await press("Try again");
    expect(await screen.findByRole("heading", { name: "Start tracking" })).toBeInTheDocument();
  });

  it("changes accounts from the plan page", async () => {
    await open();
    await press("Use another account");
    await pressIn("Stay signed in");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await press("Use another account");
    expect(screen.getByRole("dialog")).toHaveTextContent(/Anything you started filling in here will be cleared/);
    await pressIn("Continue");
    expect(mockAuth.logout).toHaveBeenCalledTimes(1);
    // A locked account can't reach its drafts.
    expect(spy.current).not.toHaveBeenCalled();
  });
});

describe("settings", () => {
  const open = async (user = {}) => {
    mockAuth.user = { ...ME, ...user };
    await act(async () => void render(<SettingsRoute />));
  };

  it("shows each setting as it stands", async () => {
    await open({ push_notifications_enabled: true, ai_sharing_allowed: true });
    expect(button(/^Subscription/)).toHaveTextContent(/Monthly · Renews Apr 1/);
    expect(button(/^Notifications/)).toHaveTextContent("Email and Push");
    expect(button(/^Appearance/)).toHaveTextContent("Light");
    expect(button(/^AI Assistant/)).toHaveTextContent("Allowed");
    expect(screen.queryByText("switches")).toBeNull();
  });

  it("keeps the admin cards for an admin", async () => {
    await open({ is_admin: true });
    expect(screen.getByText("switches")).toBeInTheDocument();
    expect(screen.getByText("people")).toBeInTheDocument();
  });

  it("waits for the account", async () => {
    mockAuth.user = null;
    const { container } = render(<SettingsRoute />);
    await act(async () => undefined);
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps the way back while the design to show isn't known", async () => {
    mockFeatures.ready = false;
    try {
      await open();
    } finally {
      mockFeatures.ready = true;
    }
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Trips" }).length).toBeGreaterThan(0);
  });

  it("opens for an account with no plan, with the way back to the offer", async () => {
    spy.plan.mockResolvedValue(PLAN);
    await open({ locked: true });
    expect(screen.getAllByRole("link", { name: /Subscription/ })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Chat" })).toBeNull();
  });

  it("loads the plan again when it failed", async () => {
    spy.plan.mockRejectedValueOnce(new Error("down"));
    await open();
    await press(/This didn't load/);
    expect(await screen.findByRole("button", { name: /Renews/ })).toBeInTheDocument();
  });

  it("manages the subscription and explains Pinpoints", async () => {
    await open();
    await press(/^Subscription/);
    expect(sheet().getByRole("button", { name: "Manage subscription" })).toBeInTheDocument();
    await pressIn("Done");
    await press(/^Pinpoints/);
    expect(sheet().getByRole("link", { name: "Open Pinpoints" })).toHaveAttribute("href", expect.stringMatching(/^https:\/\/pinpoints\./));
  });

  it("saves the notifications, and keeps them open when that fails", async () => {
    await open();
    spy.notices.mockRejectedValueOnce(new ApiError(500, "Down", "Down."));
    await press(/^Notifications/);
    await act(async () => void fireEvent.click(sheet().getByRole("switch", { name: /Push/ })));
    await act(async () => void fireEvent.click(sheet().getByRole("switch", { name: /Email/ })));
    await pressIn("Save preferences");
    expect(sheet().getByRole("alert")).toBeInTheDocument();
    await pressIn("Save preferences");
    expect(spy.notices).toHaveBeenLastCalledWith({ email: false, push: true });
    expect(toast.success).toHaveBeenCalledWith("Preferences saved");
  });

  it("changes the appearance", async () => {
    await open();
    await press(/^Appearance/);
    expect(sheet().getByRole("button", { name: "Light" })).toHaveAttribute("aria-pressed", "true");
    await pressIn("Dark");
    expect(mockTheme.setMode).toHaveBeenCalledWith("dark");
  });

  it("turns the assistant off, and says when that wasn't saved", async () => {
    await open({ ai_sharing_allowed: true });
    mockAuth.setAiSharing.mockRejectedValueOnce(new Error("down"));
    await press(/^AI Assistant/);
    await pressIn("Turn off");
    expect(sheet().getByRole("alert")).toBeInTheDocument();
    await pressIn("Turn off");
    expect(mockAuth.setAiSharing).toHaveBeenLastCalledWith(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("clears the unfinished trip before signing out", async () => {
    await open();
    spy.current.mockResolvedValue({ trip_id: "d1" } as never);
    await press(/^Switch account/);
    expect(sheet().getByText("Change accounts?")).toBeInTheDocument();
    await pressIn("Continue");
    expect(spy.discard).toHaveBeenCalledWith("d1");
    expect(mockAuth.logout).toHaveBeenCalledTimes(1);
  });

  it("signs out though the draft can't be read, and says when signing out failed", async () => {
    await open();
    spy.current.mockRejectedValue(new Error("down"));
    mockAuth.logout.mockRejectedValueOnce(new Error("down"));
    await press(/^Sign out/);
    await pressIn("Continue");
    expect(toast.error).toHaveBeenCalledWith("Couldn't sign you out", expect.anything());
    await pressIn("Continue");
    expect(mockAuth.logout).toHaveBeenCalledTimes(2);
  });

  it("deletes the account only once DELETE is typed", async () => {
    await open();
    await press("Delete account");
    expect(sheet().getByText(/cancels your subscription/)).toBeInTheDocument();
    expect(sheet().getByRole("button", { name: "Delete account" })).toBeDisabled();
    fireEvent.submit(screen.getByLabelText("Type DELETE to confirm"));
    expect(spy.remove).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    spy.remove.mockRejectedValueOnce(Object.assign(new ApiError(503, "Busy", "Stripe didn't answer.")));
    await pressIn("Delete account");
    expect(redirectTo).not.toHaveBeenCalled();
    await pressIn("Delete account");
    expect(redirectTo).toHaveBeenCalledWith("/?signedout=1&deleted=1");
    await pressIn("Close");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("the assistant's permission", () => {
  const answer = jest.fn();
  beforeEach(() => answer.mockResolvedValue(undefined));

  it("asks by itself once, when the chat is first opened", async () => {
    const { rerender } = render(<AiOptional asked={false} onAnswer={answer} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(<AiOptional asked={false} shown onAnswer={answer} />);
    expect(sheet().getByText(/Groq/)).toBeInTheDocument();
    await pressIn("Not now");
    expect(answer).toHaveBeenCalledWith(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    rerender(<AiOptional asked={false} shown={false} onAnswer={answer} />);
    rerender(<AiOptional asked={false} shown onAnswer={answer} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("waits to be asked after a no", async () => {
    render(<AiOptional asked shown onAnswer={answer} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await press("Review AI permissions");
    await pressIn("Allow AI Assistant");
    expect(answer).toHaveBeenCalledWith(true);
  });

  it("keeps the button in use in view when saving fails, and leaves focus alone", async () => {
    const scrolled = jest.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    answer.mockRejectedValue(new Error("offline"));
    render(<AiOptional asked={false} shown onAnswer={answer} />);
    const button = (name: string) => sheet().getByRole("button", { name });
    const fail = async (name: string) => {
      scrolled.mockClear();
      await pressIn(name);
      expect(sheet().getByRole("alert")).toBeInTheDocument();
    };
    button("Not now").focus();
    await fail("Not now");
    expect(scrolled.mock.contexts).toEqual([button("Not now")]);
    expect(button("Not now")).toHaveFocus();
    // Safari leaves focus on the sheet when a button is tapped.
    screen.getByRole("dialog").focus();
    await fail("Allow AI Assistant");
    expect(scrolled.mock.contexts).toEqual([button("Allow AI Assistant")]);
    // Moved to the other answer while the first one was being saved: that is the one to keep in view.
    button("Not now").focus();
    await fail("Allow AI Assistant");
    expect(scrolled.mock.contexts).toEqual([button("Not now")]);
    // Someone who has moved out of the answers is left where they are.
    button("Close").focus();
    await fail("Not now");
    expect(scrolled).not.toHaveBeenCalled();
    expect(button("Close")).toHaveFocus();
    scrolled.mockRestore();
  });
});

describe("signed out", () => {
  const open = async (path: string, journeys_v2 = true, apple = true) => {
    globalThis.history.replaceState(null, "", path);
    jest.spyOn(api.auth, "options").mockResolvedValue({ apple, review: false, journeys_v2 } as never);
    await act(async () => void render(<HomePage />));
  };

  it("offers Apple only where the server has it", async () => {
    await open("/", true, false);
    expect(screen.queryByText("Sign in with Apple")).toBeNull();
    expect(screen.getByText("Sign in with Google")).toBeInTheDocument();
    expect(screen.getByText("May 26–Jun 2 · 2 adults")).toBeInTheDocument();
  });

  it("says a sign-in didn't work", async () => {
    await open("/?error=google");
    expect(screen.getByRole("alert")).toHaveTextContent("The sign-in didn't work");
    expect(screen.getByText("Sign in with Apple")).toBeInTheDocument();
  });

  it("confirms a deleted account, then returns to signing in", async () => {
    await open("/?signedout=1&deleted=1");
    expect(screen.getByRole("heading", { name: "Account deleted" })).toHaveFocus();
    await press("Return to sign-in");
    expect(globalThis.location.search).toBe("");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Know when your trip gets cheaper.");
  });
});
