import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
let mockQuery = "";
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/trips/new",
  useSearchParams: () => new URLSearchParams(mockQuery),
}));
const mockUser: { id: string; email: string; locked?: boolean } = { id: "u1", email: "sam@example.com" };
jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: mockUser, signedOut: null, lockedEarly: false, logout: jest.fn(), refreshUser: jest.fn() }),
}));
jest.mock("@/context/FeaturesContext", () => ({
  useFeatures: () => ({ journeysV2: true, compareWeeks: false, multiCityTrips: true, ready: true }),
}));
let mockOptions = { apple: true, journeysV2: true };
jest.mock("@/hooks/use-sign-in-options", () => ({ useSignInOptions: () => mockOptions }));
jest.mock("@/hooks/use-sse", () => ({ useSSE: () => ({}) }));
jest.mock("@/components/ui/theme-toggle", () => ({ ThemeToggle: () => null }));
jest.mock("@/components/chat/chat-panel-with-forms", () => ({ ChatPanelWithForms: () => null }));
jest.mock("@/components/landing/departures-board", () => ({ DeparturesBoard: () => null }));
jest.mock("@/components/billing/thank-you", () => ({ ThankYou: () => null }));
jest.mock("@/lib/chat-provider", () => ({ ChatProvider: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("@/lib/navigation", () => ({ redirectTo: jest.fn(), leaveApp: jest.fn() }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn() } }));
jest.mock("@/lib/telemetry", () => ({ ...jest.requireActual("@/lib/telemetry"), logClientEvent: jest.fn() }));
jest.mock("@/components/trip-form/airport-autocomplete", () => ({
  AirportAutocomplete: ({ id, value, onChange }: { id: string; value: string; onChange: (code: string) => void }) => (
    <input id={id} value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));
jest.mock("@/lib/api", () => {
  const actual = jest.requireActual("@/lib/api");
  const group = (...names: string[]) => Object.fromEntries(names.map((name) => [name, jest.fn()]));
  return {
    ...actual,
    api: {
      ...actual.api,
      drafts: group("current", "create", "discard"),
      trips: group("list", "getDetails"),
      comparisons: group("newest"),
      insights: group("get"),
      billing: group("plan"),
    },
  };
});

import { toast } from "sonner";
import HomePage from "@/app/home-page";
import TripsLayout from "@/app/trips/layout";
import NewTripRoute from "@/app/trips/new/page";
import TripsListPage from "@/app/trips/page";
import { ApiError, api } from "@/lib/api";
import { emptyTrip } from "@/lib/new-trip";
import { redirectTo } from "@/lib/navigation";
import { arrived, readRoute, WAIT_MS, type Waiting } from "@/lib/pinpoints";
import { keepRoute, rereadRoute, waitingRoute } from "@/lib/pinpoints-store";
import { forgetForms, savedForm, saveForm } from "@/lib/trip-form-store";
import { wayBackFrom } from "@/lib/way-back";

type Mocks = Record<string, jest.Mock>;
const drafts = api.drafts as unknown as Mocks;
const trips = api.trips as unknown as Mocks;
const billing = api.billing as unknown as Mocks;

const BACK = "https://pinpoints.ethanasm.me/?fly=BOS";
const LINK = `from=pinpoints&origin=BOS&dest=DEN&alliance=STAR_ALLIANCE&nonstop=1&return_to=${encodeURIComponent(BACK)}`;
const now = new Date();
const TODAY = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
const waits = (over: Partial<Waiting> = {}, query = LINK): Waiting => {
  const route = readRoute(new URLSearchParams(query), (code) => code);
  if (!route) throw new Error("no route");
  return { ...arrived(route, Date.now()), ...over };
};
const open = (path: string) => {
  globalThis.history.replaceState(null, "", path);
  mockQuery = path.split("?")[1] ?? "";
};
const show = async (page: React.ReactElement) => {
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(page);
  });
  return view as ReturnType<typeof render>;
};
const press = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const heading = (name: string) => screen.findByRole("heading", { name });
const MINE = { ...emptyTrip(TODAY), origin: "SFO", destination: "MUC", city: "Munich" };

beforeEach(() => {
  jest.resetAllMocks();
  forgetForms();
  keepRoute(null);
  sessionStorage.clear();
  open("/");
  mockOptions = { apple: true, journeysV2: true };
  mockUser.locked = false;
  drafts.current.mockResolvedValue(null);
  drafts.discard.mockResolvedValue(undefined);
  trips.list.mockResolvedValue({ data: [] });
  (api.insights as unknown as Mocks).get.mockResolvedValue({ data: { trips: [] } });
  (api.comparisons as unknown as Mocks).newest.mockResolvedValue(null);
  billing.plan.mockResolvedValue({ subscriptions_enabled: true, state: "trial", trips_allowed: 1, until: null });
});

describe("before signing in", () => {
  it("shows the route, keeps it out of the address and through a reload", async () => {
    open(`/?${LINK}`);
    const page = await show(<HomePage />);
    await heading("Your Pinpoints trip");
    expect(screen.getByTestId("pinpoints-route").textContent).toContain("BOS → DEN");
    expect(screen.getByText(/Star Alliance is a hint/)).toBeTruthy();
    expect(globalThis.location.search).toBe("");
    const { until } = waitingRoute() as Waiting;
    page.unmount();
    rereadRoute();
    await show(<HomePage />);
    await heading("Your Pinpoints trip");
    expect(waitingRoute()?.until).toBe(until);
    await press("Sign in with Apple");
    expect(waitingRoute()?.stage).toBe("accepted");
    expect(redirectTo).toHaveBeenCalledWith(expect.stringContaining("apple"));
  });

  it("does nothing with the switch off", async () => {
    mockOptions = { apple: true, journeysV2: false };
    open(`/?${LINK}`);
    await show(<HomePage />);
    expect(screen.queryByText("Your Pinpoints trip")).toBeNull();
    expect(waitingRoute()).toBeNull();
  });

  it("takes another origin, and only a real one", async () => {
    keepRoute(waits());
    await show(<HomePage />);
    await press("Change origin");
    const sheet = within(screen.getByRole("dialog"));
    for (const [code, said] of [["XXX", /from the list/], ["DEN", /where you're going/]] as const) {
      fireEvent.change(sheet.getByLabelText("From"), { target: { value: code } });
      await press("Save");
      expect(sheet.getByRole("alert").textContent).toMatch(said);
    }
    fireEvent.change(sheet.getByLabelText("From"), { target: { value: "sfo" } });
    await press("Save");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("pinpoints-route").textContent).toContain("SFO → DEN");
  });

  it("waits for later, comes back, and can be dropped", async () => {
    keepRoute(waits());
    await show(<HomePage />);
    await press("Finish later");
    await heading("Resume your trip");
    await press("Resume draft");
    expect(document.activeElement).toBe(await heading("Your Pinpoints trip"));
    await press("Finish later");
    await press("Discard draft");
    await heading("Know when your trip gets cheaper.");
    act(() => keepRoute(waits()));
    await press("Cancel");
    expect(waitingRoute()).toBeNull();
  });

  it("says that a sign-in failed without losing the route", async () => {
    keepRoute(waits({ stage: "accepted" }));
    open("/?error=google");
    await show(<HomePage />);
    expect(screen.getByRole("alert").textContent).toMatch(/didn't work/);
  });

  it("offers the app to someone from the Pinpoints app", async () => {
    keepRoute(waits({}, LINK.replace("pinpoints", "pinpoints_ios")));
    await show(<HomePage />);
    await press("Open in the iPhone app");
    await heading("Continue on iPhone");
    expect(screen.getByRole("link", { name: "Open app" }).getAttribute("href")).toMatch(/^vpt:\/\/trip\/new\?from=pinpoints_ios&.*dest=DEN/);
    expect(screen.getByRole("link", { name: "Return to Pinpoints" }).getAttribute("href")).toBe(BACK);
    await press("Back to preview");
    expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeTruthy();
  });

  it("starts again once the half hour is over", async () => {
    keepRoute(waits({ until: Date.now() - 1 }));
    await show(<HomePage />);
    await heading("Start again from Pinpoints");
    expect(screen.getByRole("link", { name: "Return to saved routes" }).getAttribute("href")).toBe(BACK);
    await press("Start without a draft");
    await heading("Know when your trip gets cheaper.");
  });
});

describe("signed in", () => {
  it("fills in the form once it was reviewed, and the link is used up", async () => {
    open(`/trips/new?${LINK}`);
    const page = await show(<NewTripRoute />);
    await heading("Your Pinpoints trip");
    expect(globalThis.location.search).toBe("?pinpoints=1");
    await press("Review trip details");
    expect(mockRouter.replace).toHaveBeenCalledWith("/trips/new?continue=1");
    expect(toast.success).toHaveBeenCalled();
    const kept = savedForm("u1", TODAY);
    expect(kept?.form).toMatchObject({ origin: "BOS", destination: "DEN", stops: "nonstop", airlines: [] });
    expect(kept?.arrival).toMatchObject({ source: "pinpoints", back: BACK });
    page.unmount();
    open("/trips/new?pinpoints=1");
    await show(<NewTripRoute />);
    await heading("Start again from Pinpoints");
    await press("Continue to Tracker");
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/trips");
  });

  it("goes on by itself when it was reviewed before signing in", async () => {
    keepRoute(waits({ stage: "accepted" }));
    const list = await show(<TripsListPage />);
    expect(mockRouter.replace).toHaveBeenCalledWith("/trips/new?pinpoints=1");
    list.unmount();
    open("/trips/new?pinpoints=1");
    await show(<NewTripRoute />);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenLastCalledWith("/trips/new?continue=1"));
  });

  it("asks before it takes an unfinished trip's place", async () => {
    drafts.current.mockResolvedValue({ trip_id: "d1", name: "Munich" });
    drafts.discard.mockRejectedValueOnce(new ApiError(500, "No", "Try later.")).mockRejectedValueOnce(new ApiError(404, "Gone"));
    keepRoute(waits());
    open("/trips/new?pinpoints=1");
    await show(<NewTripRoute />);
    await press("Review trip details");
    expect(screen.getByRole("dialog").textContent).toContain("Replace your draft?");
    await press("Use saved route");
    expect(toast.error).toHaveBeenCalledWith("Try later.");
    expect(waitingRoute()).not.toBeNull();
    await press("Use saved route");
    expect(drafts.discard).toHaveBeenCalledTimes(2);
    expect(savedForm("u1", TODAY)?.form.destination).toBe("DEN");
  });

  it.each([
    ["the form left here", "/trips/new?continue=1"],
    ["the trip being reviewed", "/trips/review"],
  ])("keeps %s when asked to", async (what, to) => {
    if (to.includes("continue")) saveForm("u1", { form: MINE, draftId: null });
    else drafts.current.mockResolvedValue({ trip_id: "d1", name: "Munich" });
    keepRoute(waits());
    open("/trips/new?pinpoints=1");
    await show(<NewTripRoute />);
    await press("Review trip details");
    await press("Keep my draft");
    expect(what && mockRouter.replace).toHaveBeenCalledWith(to);
    expect(waitingRoute()).toBeNull();
    expect(drafts.discard).not.toHaveBeenCalled();
  });

  it("leaves it for later in the trips list, or for good", async () => {
    keepRoute(waits());
    open("/trips/new?pinpoints=1");
    const page = await show(<NewTripRoute />);
    await press("Finish later");
    expect(mockRouter.replace).toHaveBeenCalledWith("/trips");
    page.unmount();
    const list = await show(<TripsListPage />);
    expect(screen.getByRole("link", { name: /Continue your Pinpoints draft/ }).textContent).toContain("BOS → DEN");
    list.unmount();
    await show(<NewTripRoute />);
    await press("Cancel");
    expect(waitingRoute()).toBeNull();
  });

  it("stays up when the drafts can't be read", async () => {
    drafts.current.mockRejectedValue(new ApiError(503, "No", "Try later."));
    keepRoute(waits({ stage: "accepted" }));
    open("/trips/new?pinpoints=1");
    await show(<NewTripRoute />);
    expect(toast.error).toHaveBeenCalledWith("Try later.");
    expect(drafts.current).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Review trip details" })).toBeTruthy();
  });

  it("gives no account another one's route", async () => {
    keepRoute(waits({ owner: "u2" }));
    open("/trips/new?pinpoints=1");
    await show(<NewTripRoute />);
    await heading("Start again from Pinpoints");
    forgetForms();
    expect(waitingRoute()).toBeNull();
    // Nobody's yet: it still waits for whoever signs in next.
    keepRoute(waits());
    forgetForms();
    expect(waitingRoute()).not.toBeNull();
  });

  it("waits while the plan is being chosen", async () => {
    mockUser.locked = true;
    billing.plan.mockResolvedValue({
      subscriptions_enabled: true, state: "new", trips_allowed: 0, until: null, checkout_open: true, sold_here: true, trial_available: true,
      price: 4.99, currency: "usd", subscriber_trips: 3, trial_days: 14, subscriptions: [], payment_failed: false, store: null,
    }); // prettier-ignore
    open(`/trips/new?${LINK}`);
    await show(<TripsLayout>page</TripsLayout>);
    expect(await screen.findByText("Your draft will wait while you confirm access.")).toBeTruthy();
    expect(waitingRoute()?.route.dest).toBe("DEN");
    // It is this account's from here on: whoever signs in next doesn't get it.
    forgetForms();
    expect(waitingRoute()).toBeNull();
  });

  it("discards nothing for a route that ended while the question was up", async () => {
    saveForm("u1", { form: MINE, draftId: null });
    drafts.current.mockResolvedValue({ trip_id: "d1", name: "Munich" });
    keepRoute(waits({ until: Date.now() + 400 }));
    open("/trips/new?pinpoints=1");
    await show(<NewTripRoute />);
    await press("Review trip details");
    const use = screen.getByRole("button", { name: "Use saved route" });
    // The clock has passed it, the page hasn't noticed yet.
    const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    await act(async () => void fireEvent.click(use));
    clock.mockRestore();
    expect(drafts.discard).not.toHaveBeenCalled();
    expect(savedForm("u1", TODAY)?.form.destination).toBe("MUC");
    // And without a press, the page says so by itself.
    await heading("Start again from Pinpoints");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["Cancel", "Finish later"])("doesn't come back after %s while the drafts load", async (name) => {
    let answer: (draft: null) => void = () => undefined;
    drafts.current.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    keepRoute(waits());
    open("/trips/new?pinpoints=1");
    await show(<NewTripRoute />);
    await press("Review trip details");
    await press(name);
    await act(async () => answer(null));
    expect(mockRouter.replace.mock.calls).toEqual([["/trips"]]);
    expect(savedForm("u1", TODAY)).toBeNull();
    expect(waitingRoute()?.stage).toBe(name === "Cancel" ? undefined : "later");
  });

  it("isn't stopped by an older route's form that ended", async () => {
    saveForm("u1", { form: MINE, draftId: null, arrival: { source: "pinpoints", until: 1, back: BACK } });
    keepRoute(waits({ stage: "later" }));
    open("/trips/new?pinpoints=1");
    await show(<NewTripRoute />);
    await press("Review trip details");
    expect(savedForm("u1", TODAY)?.form.destination).toBe("DEN");
  });

  it("fills in the form where the browser stores nothing", async () => {
    const full = jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    keepRoute(waits());
    open("/trips/new?pinpoints=1");
    await show(<NewTripRoute />);
    await press("Review trip details");
    full.mockRestore();
    expect(savedForm("u1", TODAY)?.form.destination).toBe("DEN");
  });
});

describe("the form it became", () => {
  const until = () => Date.now() + WAIT_MS;
  const opened = async (ends: number) => {
    saveForm("u1", { form: MINE, draftId: null, arrival: { source: "pinpoints", until: ends, back: BACK } });
    open("/trips/new?continue=1");
    await show(<NewTripRoute />);
  };

  it("is priced as a Pinpoints draft that ends when the link does", async () => {
    const end = until();
    await opened(end);
    drafts.create.mockResolvedValue({ trip_id: "d1" });
    await press(/See prices/);
    expect(drafts.create).toHaveBeenCalledWith(
      expect.objectContaining({ source: "pinpoints", expires_at: new Date(end).toISOString(), destination_code: "MUC" }),
      expect.any(String),
    );
    expect(drafts.create.mock.calls[0][0]).not.toHaveProperty("continues");
    // The draft is the trip it becomes, so that trip's page can lead back to the map.
    expect(wayBackFrom("d1")).toBe(BACK);
    expect(mockRouter.push).toHaveBeenCalledWith("/trips/review");
  });

  it.each([
    ["expired", 410, "https://x/draft-expired"],
    ["was confirmed already", 409, "https://x/draft-confirmation-used"],
  ])("starts again when it %s", async (_how, status, type) => {
    await opened(until());
    drafts.create.mockRejectedValue(new ApiError(status, "No", "No.", type));
    await press(/See prices/);
    await heading("Start again from Pinpoints");
    expect(savedForm("u1", TODAY)).toBeNull();
    await press("Continue to Tracker");
    expect(mockRouter.push).toHaveBeenCalledWith("/trips");
  });

  it("can be sent again after any other failure, edits and all", async () => {
    await opened(until());
    drafts.create.mockRejectedValue(new ApiError(500, "No", "Try later."));
    fireEvent.change(screen.getByLabelText("Adults"), { target: { value: "3" } });
    await press(/See prices/);
    expect(screen.getByRole("dialog").textContent).toContain("Try later.");
    expect(savedForm("u1", TODAY)).toMatchObject({ form: { adults: "3" }, arrival: { source: "pinpoints" } });
  });

  it("is over when opened after the half hour", async () => {
    await opened(Date.now() - 1);
    await heading("Start again from Pinpoints");
    expect(savedForm("u1", TODAY)).toBeNull();
  });

  it("doesn't stand in the way of a new trip after the half hour", async () => {
    saveForm("u1", { form: MINE, draftId: null, arrival: { source: "pinpoints", until: 1, back: BACK } });
    open("/trips/new");
    await show(<NewTripRoute />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { name: "New trip" })).toBeTruthy();
  });

  it("keeps a route with only a hotel through an edit, a reload and leaving", async () => {
    keepRoute(waits({}, "from=pinpoints&hotel_city=Denver&airline=ZZ"));
    open("/trips/new?pinpoints=1");
    const start = await show(<NewTripRoute />);
    expect(screen.queryByRole("button", { name: /leave from/ })).toBeNull();
    await press("Review trip details");
    start.unmount();
    open("/trips/new?continue=1");
    const page = await show(<NewTripRoute />);
    fireEvent.change(screen.getByLabelText("Adults"), { target: { value: "3" } });
    await press("Cancel");
    expect(screen.getByRole("dialog")).toBeTruthy();
    page.unmount();
    expect(savedForm("u1", TODAY)).toMatchObject({ form: { kind: "hotel", city: "Denver", adults: "3" }, arrival: { source: "pinpoints" } });
    await show(<TripsListPage />);
    expect(screen.getByRole("link", { name: /Continue your Pinpoints draft/ }).textContent).toContain("Denver");
  });

  it("shows an airline that it has no name for", async () => {
    saveForm("u1", { form: { ...MINE, airlines: ["ZZ"] }, draftId: null });
    open("/trips/new?continue=1");
    await show(<NewTripRoute />);
    expect(screen.getByRole("option", { name: "Only ZZ", selected: true })).toBeTruthy();
  });
});
