import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
let mockQuery = "";
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(mockQuery),
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
const mockUser = { id: "u1", email_notifications_enabled: true, push_notifications_enabled: false };
const mockRefreshUser = jest.fn();
jest.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: mockUser, refreshUser: mockRefreshUser }) }));
const mockFeatures = { journeysV2: true, compareWeeks: true, multiCityTrips: true, ready: true };
jest.mock("@/context/FeaturesContext", () => ({ useFeatures: () => mockFeatures }));
jest.mock("@/components/ui/theme-toggle", () => ({ ThemeToggle: () => null }));
jest.mock("@/components/chat/chat-panel-with-forms", () => ({ ChatPanelWithForms: () => null }));
jest.mock("@/lib/chat-provider", () => ({ ChatProvider: ({ children }: { children: React.ReactNode }) => children }));
let mockSse: { onPriceUpdate?: () => void } = {};
jest.mock("@/hooks/use-sse", () => ({
  useSSE: (options: object) => {
    mockSse = options;
    return {};
  },
}));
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
      drafts: group("current", "create", "update", "check", "discard", "track", "useCheapest"),
      trips: group("list", "getDetails", "pickFlight", "pickHotel", "setLegGrouping", "update", "updateStatus", "delete", "refresh", "refreshAll", "getRefreshStatus"),
      comparisons: group("newest", "cost", "start"),
      insights: group("get"),
      billing: group("plan"),
      users: group("setNotifications"),
    },
  };
});

import { toast } from "sonner";
import NewTripRoute from "@/app/trips/new/page";
import TripsListPage from "@/app/trips/page";
import ReviewPricesPage from "@/app/trips/review/page";
import { ApiError, api } from "@/lib/api";
import { addDays } from "@/lib/compare";
import { emptyTrip, type NewTrip, REVIEW_POLL_MS } from "@/lib/new-trip";
import { forgetForms, savedForm, saveForm } from "@/lib/trip-form-store";
import { keepWayBack, wayBackFrom } from "@/lib/way-back";

const MAP = "https://pinpoints.ethanasm.me/?fly=BOS";

type Mocks = Record<string, jest.Mock>;
const drafts = api.drafts as unknown as Mocks;
const trips = api.trips as unknown as Mocks;
const comparisons = api.comparisons as unknown as Mocks;
const insights = api.insights as unknown as Mocks;
const billing = api.billing as unknown as Mocks;
const users = api.users as unknown as Mocks;

const now = new Date();
const TODAY = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
const GO = addDays(TODAY, 60);
const LANDS = addDays(GO, 1);
const BACK = addDays(GO, 8);

const draft = (over = {}) => ({
  trip_id: "d1", name: "Munich", source: "vpt", origin_airport: "SFO", destination_code: "MUC", depart_date: GO, return_date: BACK,
  track_flights: true, track_hotels: true, created_at: `${TODAY}T00:00:00Z`, expires_at: new Date(now.getTime() + 86_400_000).toISOString(), check: "done", ...over,
});
const option = (label: string, day: string, price: string, lands = day) => ({
  key: label, label, price, price_kind: "from", departure_time: `${day}T09:15:00`, arrival_time: `${lands}T16:50:00`, duration_minutes: 455,
  stops: 0, stop_airports: [], carriers: [label.slice(0, 2)], segments: [],
});
const leg = (id: string, from: string, to: string, day: string, picked: string | null, options: unknown[]) => ({
  id, position: id === "l1" ? 0 : 1, origin: from, destination: to, depart_date: day, ticket_id: "k1", picked_key: picked, picked_label: picked,
  board: { created_at: `${TODAY}T00:00:00Z`, stale: false, assumes_label: null, options },
});
const hotel = (name: string, price: string) => ({ id: name, name, price, rating: 4, review_rating: 4.5, address: "Altstadt", stable_key: `h2:${name}` });
const HOTELS = [hotel("Hof", "1850"), hotel("Platzl Hotel", "1990")];
const snapshot = { id: "s1", created_at: `${TODAY}T00:00:00Z`, flight_price: "1820", hotel_price: "1850", total_price: "3670", flight_basis_key: "k", flight_offers: [], hotel_offers: HOTELS };
const saved = (over = {}) => ({
  id: "d1", name: "d-1", origin_airport: "SFO", destination_code: "MUC", depart_date: GO, return_date: BACK, status: "draft", is_round_trip: true, adults: 2,
  track_flights: true, track_hotels: true, current_flight_price: "1820", current_hotel_price: "1850", total_price: "3670", purchases: [], alert: null, picked_hotel: null,
  flight_prefs: { airlines: [], stops_mode: "any", cabin: "economy" }, hotel_prefs: { rooms: 1, adults_per_room: 2, city: "Munich", check_in: LANDS, check_out: BACK },
  excluded_offers: [], receipt: null,
  tickets: [{ id: "k1", position: 0, kind: "round_trip", leg_ids: ["l1", "l2"], price: "1820", provider: "searchapi", priced_at: `${TODAY}T00:00:00Z`, status: "ok", fare: null }],
  legs: [
    leg("l1", "SFO", "MUC", GO, null, [option("UA194", GO, "1820", LANDS), option("LH459", GO, "1910", LANDS)]),
    leg("l2", "MUC", "SFO", BACK, null, [option("UA195", BACK, "1820")]),
  ],
  ...over,
});
const detail = (over = {}, history: unknown[] = [snapshot]) => ({ trip: saved(over), price_history: history });
const listed = (over = {}) => ({
  id: "t1", name: "Lisbon", origin_airport: "SFO", destination_code: "LIS", depart_date: GO, return_date: BACK, status: "active", is_round_trip: true,
  track_flights: true, track_hotels: true, current_flight_price: "1000", current_hotel_price: "500", total_price: "1500", last_refreshed: now.toISOString(),
  purchases: [], receipt: null, alert: { threshold_type: "trip_total", threshold_value: "0", notify_without_threshold: true }, legs: [], ...over,
});
const problem = (status: number, title = "No", extra: Record<string, unknown> = {}) => Object.assign(new ApiError(status, title, `${title}.`), extra);
const form = (over: Partial<NewTrip> = {}): NewTrip => ({
  ...emptyTrip(TODAY), origin: "SFO", destination: "MUC", city: "Munich", depart: GO, back: BACK, checkIn: GO, checkOut: BACK, ...over,
});

const show = async (page: React.ReactElement) => {
  await act(async () => {
    render(page);
  });
};
const press = async (name: string | RegExp, where: HTMLElement = document.body) => {
  await act(async () => {
    fireEvent.click(within(where).getByRole("button", { name }));
  });
};
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sheet = () => screen.getByRole("dialog");

beforeEach(() => {
  jest.resetAllMocks();
  forgetForms();
  sessionStorage.clear();
  mockQuery = "";
  Object.assign(mockFeatures, { journeysV2: true, compareWeeks: true, multiCityTrips: true, ready: true });
  drafts.current.mockResolvedValue(null);
  drafts.discard.mockResolvedValue(undefined);
  trips.list.mockResolvedValue({ data: [] });
  trips.getDetails.mockResolvedValue({ data: detail() });
  comparisons.newest.mockResolvedValue(null);
  comparisons.cost.mockResolvedValue({ days: 15, repeat: null, blocked: null, comparisons: { used: 0, left: 2, resets_at: BACK } });
  insights.get.mockResolvedValue({ data: { trips: [] } });
  billing.plan.mockResolvedValue({ subscriptions_enabled: true, state: "trial", trips_allowed: 1, until: null });
});
afterEach(() => jest.useRealTimers());

describe("the switch", () => {
  it("keeps the new pages away while it is off, or not known yet", async () => {
    mockFeatures.ready = false;
    await show(<><TripsListPage /><NewTripRoute /><ReviewPricesPage /></>);
    expect(trips.list).not.toHaveBeenCalled();
    cleanup();
    Object.assign(mockFeatures, { ready: true, journeysV2: false });
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<ReviewPricesPage />)).toThrow("NOT_FOUND");
    quiet.mockRestore();
  });
});

describe("New trip", () => {
  it("prices a round trip, and keeps the form until it is saved", async () => {
    await show(<NewTripRoute />);
    await press("See prices");
    expect(screen.getByRole("alert")).toHaveTextContent("Choose both airports.");
    type("From", "sfo");
    type("To", "MUC");
    expect(screen.getByLabelText("Hotel city")).toHaveValue("Munich");
    type("Depart", GO);
    type("Return", BACK);
    type("Check-in", LANDS);
    type("Check-out", BACK);
    type("Hotel stars", "4");
    type("Cabin", "business");
    type("Stops", "nonstop");
    type("Airline", "UA");
    type("Adults", "3");
    type("Rooms", "2");
    fireEvent.click(screen.getByLabelText(/basic/i));
    fireEvent.click(screen.getByLabelText(/agenc/i));
    expect(savedForm("u1", TODAY)?.form).toMatchObject({ origin: "SFO", cabin: "business" });
    drafts.create.mockResolvedValue(draft());
    await press("See prices");
    expect(drafts.create).toHaveBeenCalledWith(expect.objectContaining({
      source: "vpt", name: "Munich", adults: 3,
      flight_prefs: { airlines: ["UA"], stops_mode: "nonstop", cabin: "business", include_basic_fares: true, include_agency_fares: true },
      hotel_prefs: expect.objectContaining({ check_in: LANDS, min_star_rating: 4, rooms: 2 }),
    }), expect.any(String));
    expect(mockRouter.push).toHaveBeenCalledWith("/trips/review");
    expect(savedForm("u1", TODAY)).toBeNull();
  });

  it("fills in several flights, one way and a hotel", async () => {
    await show(<NewTripRoute />);
    await press("Multi-city");
    const flight = (index: number) => within(screen.getByRole("region", { name: `Flight ${index}` }));
    const set = (index: number, label: string, value: string) => fireEvent.change(flight(index).getByLabelText(label), { target: { value } });
    set(1, "From", "SFO");
    set(1, "To", "VIE");
    expect(flight(2).getByLabelText("From")).toHaveValue("VIE");
    set(2, "To", "LHR");
    await press("Add another flight");
    set(3, "To", "SFO");
    set(3, "Departure", BACK);
    await press("Remove flight 3");
    expect(screen.queryByRole("region", { name: "Flight 3" })).not.toBeInTheDocument();
    await press("One way");
    expect(screen.queryByLabelText("Return")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Include a hotel/));
    expect(screen.queryByLabelText("Hotel city")).not.toBeInTheDocument();
    await press("Hotel");
    expect(screen.getByLabelText("Stay in")).toHaveValue("VIE");
    expect(screen.queryByText(/Flight preferences/)).not.toBeInTheDocument();
  });

  it("compares a window of dates, and explains it where it doesn't apply", async () => {
    mockQuery = "continue=1";
    // A review that ended, of a trip from Pinpoints.
    saveForm("u1", { form: form({ first: GO, last: addDays(GO, 20) }), draftId: "ended" });
    await show(<NewTripRoute />);
    await press("Flexible window");
    expect(screen.queryByRole("button", { name: "See prices" })).not.toBeInTheDocument();
    type("First departure", addDays(GO, 1));
    type("Last departure", addDays(GO, 15));
    type("Nights away", "7");
    await waitFor(() => expect(comparisons.cost).toHaveBeenCalled());
    comparisons.start.mockResolvedValue({ id: "c1" });
    keepWayBack("ended", MAP);
    const start = await screen.findByRole("button", { name: "Compare dates" });
    await act(async () => {
      fireEvent.click(start);
    });
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/trips/compare"));
    expect(wayBackFrom("c1")).toBe(MAP);
    await press("One way");
    expect(screen.getByText(/Flexible dates are available for round trips/)).toBeInTheDocument();
  });

  it("leaves only after asking, with the draft kept or discarded", async () => {
    await show(<NewTripRoute />);
    await press("Cancel");
    expect(mockRouter.push).toHaveBeenCalledWith("/trips");
    type("To", "MUC");
    await press("Cancel");
    await press("Keep editing", sheet());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await press("Cancel");
    await press("Save draft and leave", sheet());
    expect(savedForm("u1", TODAY)?.form.destination).toBe("MUC");
    await press("Discard draft", sheet());
    expect(savedForm("u1", TODAY)).toBeNull();
  });

  it("asks about a trip left unfinished", async () => {
    saveForm("u1", { form: form(), draftId: null });
    await show(<NewTripRoute />);
    await press("Continue Munich", sheet());
    expect(mockRouter.replace).toHaveBeenCalledWith("/trips/new?continue=1");
    cleanup();
    forgetForms();
    drafts.current.mockResolvedValue(draft());
    await show(<NewTripRoute />);
    await press("Continue Munich", sheet());
    expect(mockRouter.replace).toHaveBeenCalledWith("/trips/review");
    drafts.discard.mockRejectedValueOnce(problem(500, "Down"));
    await press("Start a new trip", sheet());
    expect(toast.error).toHaveBeenCalled();
    drafts.discard.mockRejectedValueOnce(problem(404));
    await press("Start a new trip", sheet());
    expect(screen.getByLabelText("To")).toHaveValue("");
  });

  it("edits the trip being reviewed, and starts again when it ended meanwhile", async () => {
    mockQuery = "draft=1";
    drafts.current.mockResolvedValue(draft());
    trips.getDetails.mockResolvedValue({ data: detail({ picked_hotel: { key: "h2:Platzl Hotel", name: "Platzl Hotel" } }) });
    await show(<NewTripRoute />);
    expect(screen.getByRole("heading", { name: "Edit trip" })).toBeInTheDocument();
    expect(screen.getByLabelText("Check-in")).toHaveValue(LANDS);
    drafts.update.mockRejectedValueOnce(problem(500, "Down"));
    await press("See prices");
    expect(sheet()).toHaveTextContent("Your trip is saved as a draft.");
    drafts.update.mockRejectedValueOnce(problem(410));
    drafts.create.mockResolvedValue(draft({ trip_id: "d2" }));
    drafts.create.mockReset().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValueOnce(problem(409, "Used")).mockResolvedValueOnce(draft({ trip_id: "d2" }));
    drafts.update.mockRejectedValue(problem(410));
    keepWayBack("d1", MAP);
    for (const again of [1, 2, 3]) {
      await press("Try again", sheet());
      expect(drafts.create).toHaveBeenCalledTimes(again);
    }
    // The ended review goes on with its picks. Without an answer the same confirmation is sent again; after a no, a new one.
    expect(drafts.create).toHaveBeenLastCalledWith(expect.objectContaining({ continues: "d1" }), expect.any(String));
    const keys = drafts.create.mock.calls.map(([, key]) => key);
    expect([keys[0] === keys[1], keys[1] === keys[2]]).toEqual([true, false]);
    expect(wayBackFrom("d2")).toBe(MAP);
    expect(mockRouter.push).toHaveBeenCalledWith("/trips/review");
  });

  it("closes a failure to edit, and discards the draft it was editing", async () => {
    mockQuery = "draft=1";
    drafts.current.mockResolvedValue(draft());
    await show(<NewTripRoute />);
    drafts.update.mockRejectedValue(problem(500, "Down"));
    await press("See prices");
    await press("Edit trip", sheet());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await press("Cancel");
    drafts.discard.mockRejectedValueOnce(problem(500, "Down"));
    await press("Discard draft", sheet());
    expect(toast.error).toHaveBeenCalled();
  });

  it("says when the draft can't be read, and doesn't need the server for a local one", async () => {
    drafts.current.mockRejectedValueOnce(problem(500, "Down"));
    await show(<NewTripRoute />);
    expect(screen.getByRole("alert")).toHaveTextContent("Down");
    await press("Try again");
    expect(screen.getByLabelText("To")).toHaveValue("");
    cleanup();
    mockQuery = "continue=1";
    saveForm("u1", { form: form(), draftId: null });
    drafts.current.mockRejectedValueOnce(problem(500, "Down"));
    await show(<NewTripRoute />);
    expect(screen.getByLabelText("To")).toHaveValue("MUC");
  });

  it("opens the form left here, not the draft, unless the form was the draft's", async () => {
    mockQuery = "continue=1";
    drafts.current.mockResolvedValue(draft());
    saveForm("u1", { form: form({ destination: "VIE" }), draftId: null });
    await show(<NewTripRoute />);
    expect(screen.getByRole("heading", { name: "New trip" })).toBeInTheDocument();
    cleanup();
    saveForm("u1", { form: form({ adults: "4" }), draftId: "d1" });
    await show(<NewTripRoute />);
    expect(screen.getByRole("heading", { name: "Edit trip" })).toBeInTheDocument();
    expect(screen.getByLabelText("Adults")).toHaveValue(4);
  });
});

describe("Review prices", () => {
  const review = async (over = {}, trip = {}, history?: unknown[]) => {
    drafts.current.mockResolvedValue(draft(over));
    trips.getDetails.mockResolvedValue({ data: detail(trip, history) });
    await show(<ReviewPricesPage />);
  };
  const total = () => screen.getByTestId("trip-total");

  it("waits for the first prices, then shows them", async () => {
    jest.useFakeTimers();
    await review({ check: "running" }, { current_flight_price: null, current_hotel_price: null, total_price: null }, []);
    expect(screen.getByText(/usually takes under a minute/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Track Munich" })).toHaveAttribute("aria-disabled", "true");
    drafts.current.mockRejectedValueOnce(problem(500)).mockRejectedValueOnce(problem(500));
    for (const wait of [1, 2]) await act(async () => jest.advanceTimersByTimeAsync(REVIEW_POLL_MS * wait + 10));
    expect(screen.getByText(/catches up by itself/)).toBeInTheDocument();
    drafts.current.mockResolvedValue(draft());
    trips.getDetails.mockResolvedValue({ data: detail() });
    await act(async () => jest.advanceTimersByTimeAsync(REVIEW_POLL_MS * 5));
    expect(total()).toHaveTextContent("$3,670");
  });

  it("tracks the trip", async () => {
    await review();
    drafts.track.mockResolvedValue({ trip_id: "d1", name: "Munich", created: true, paused: null });
    await press("Track Munich");
    expect(drafts.track).toHaveBeenCalledWith("d1", undefined);
    expect(mockRouter.replace).toHaveBeenCalledWith("/trips/d1");
    expect(toast.success).toHaveBeenCalledWith("Tracking Munich");
  });

  it("keeps the other trip tracked until this one is, whatever goes wrong", async () => {
    await review();
    trips.list.mockResolvedValue({ data: [listed(), listed({ id: "t2", name: "Oslo", status: "paused" })] });
    drafts.track.mockRejectedValueOnce(problem(400, "Full", { pausingHelps: true }));
    await press("Track Munich");
    expect(sheet()).toHaveTextContent("Your trial includes one active trip.");
    expect(sheet()).not.toHaveTextContent("Oslo");
    expect(trips.updateStatus).not.toHaveBeenCalled();
    drafts.track.mockRejectedValueOnce(problem(400, "No"));
    await press(/Lisbon/, sheet());
    expect(sheet()).toHaveTextContent("Lisbon is still tracked.");
    // No answer at all: it may have been saved.
    drafts.track.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await press(/Lisbon/, sheet());
    expect(sheet()).toHaveTextContent("We don't know if Lisbon was paused.");
    drafts.track.mockResolvedValueOnce({ trip_id: "d1", name: "Munich", created: true, paused: { id: "t1", name: "Lisbon" } });
    await press(/Lisbon/, sheet());
    expect(drafts.track).toHaveBeenLastCalledWith("d1", "t1");
    expect(toast.success).toHaveBeenCalledWith("Tracking Munich. Lisbon is paused.");
  });

  it("looks again after a save without an answer, and stays put while one is under way", async () => {
    await review();
    trips.list.mockResolvedValue({ data: [listed()] });
    let fail: (error: Error) => void = () => {};
    drafts.track
      .mockRejectedValueOnce(problem(400, "Full", { pausingHelps: true }))
      .mockReturnValueOnce(new Promise((_, reject) => {
        fail = reject;
      }));
    await press("Track Munich");
    await press(/Lisbon/, sheet());
    await press("Keep my trips", sheet());
    await act(async () => fail(new TypeError("Failed to fetch")));
    drafts.current.mockResolvedValue(null);
    await press("Keep my trips", sheet());
    expect(screen.getByText("No trip to review")).toBeInTheDocument();
    expect(screen.queryByText(/Nothing was saved or paused/)).not.toBeInTheDocument();
  });

  it("doesn't claim anything about the other trip when the draft is simply gone", async () => {
    await review();
    trips.list.mockResolvedValue({ data: [listed()] });
    drafts.track.mockRejectedValueOnce(problem(400, "Full", { pausingHelps: true })).mockRejectedValueOnce(problem(404));
    await press("Track Munich");
    await press(/Lisbon/, sheet());
    expect(screen.getByText("No trip to review")).toBeInTheDocument();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("says that the review ended while deciding, and starts again with the same trip", async () => {
    await review();
    trips.list.mockResolvedValue({ data: [listed()] });
    drafts.track.mockRejectedValueOnce(problem(400, "Full", { pausingHelps: true })).mockRejectedValueOnce(problem(410));
    await press("Track Munich");
    await press(/Lisbon/, sheet());
    expect(screen.getByRole("alert")).toHaveTextContent("Nothing was saved or paused.");
    expect(toast.info).toHaveBeenCalledWith("Lisbon is still tracked.");
    await press("Check prices again");
    expect(savedForm("u1", TODAY)).toMatchObject({ form: { destination: "MUC" }, draftId: "d1" });
    expect(mockRouter.push).toHaveBeenCalledWith("/trips/new?continue=1");
    cleanup();
    mockQuery = "continue=1";
    drafts.current.mockResolvedValue(null);
    drafts.create.mockResolvedValue(draft());
    await show(<NewTripRoute />);
    await press("See prices");
    expect(drafts.create).toHaveBeenCalledWith(expect.objectContaining({ continues: "d1" }), expect.any(String));
  });

  it("offers another try after a save that failed, and after trips that didn't load", async () => {
    await review();
    drafts.track.mockRejectedValueOnce(problem(500, "Down"));
    await press("Track Munich");
    expect(sheet()).toHaveTextContent("Your choices are still here.");
    drafts.track.mockRejectedValueOnce(problem(400, "Full", { pausingHelps: true }));
    trips.list.mockRejectedValueOnce(problem(500, "Down"));
    await press("Retry save", sheet());
    trips.list.mockResolvedValue({ data: [listed()] });
    await press("Try again", sheet());
    expect(sheet()).toHaveTextContent("Lisbon");
    await press("Keep my trips", sheet());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("picks a flight and a hotel", async () => {
    await review();
    const picked = detail({ legs: [{ ...saved().legs[0], picked_key: "LH459", picked_label: "LH459" }, saved().legs[1]] });
    await press(/Compare 2 ?, MUC|Compare 2 ?, SFO/);
    trips.pickFlight.mockResolvedValue(picked);
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("compare-picker")).getAllByRole("button", { name: /LH 459/ })[0]);
    });
    expect(trips.pickFlight).toHaveBeenCalledWith("d1", "l1", "LH459");
    await press(/Compare 2 ?, hotels/);
    trips.pickHotel.mockRejectedValueOnce(problem(500, "Down"));
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("compare-picker")).getAllByRole("button", { name: /Platzl/ })[0]);
    });
    expect(trips.pickHotel).toHaveBeenCalledWith("d1", "h2:Platzl Hotel");
    expect(toast.error).toHaveBeenCalled();
  });

  it("names a pick that is gone, and takes the cheapest only when told to", async () => {
    await review({}, {
      picked_hotel: { key: "h2:Gone", name: "Gone Hotel" }, current_hotel_price: null, total_price: null,
      tickets: [{ ...saved().tickets[0], status: "pick_not_found", price: null }], current_flight_price: null,
      legs: [{ ...saved().legs[0], picked_key: "LH1", picked_label: "LH1" }, saved().legs[1]],
    });
    expect(screen.getByRole("button", { name: "Track Munich" })).toHaveAttribute("aria-disabled", "true");
    await press("Track Munich");
    expect(drafts.track).not.toHaveBeenCalled();
    const notices = screen.getAllByRole("alert");
    expect(notices.map(({ textContent }) => textContent).join()).toMatch(/LH 1 unavailable.*Gone Hotel unavailable/);
    trips.pickFlight.mockResolvedValue(detail());
    await press("Use the cheapest", notices[0]);
    expect(trips.pickFlight).toHaveBeenCalledWith("d1", "l1", null);
  });

  it("names what an edit let go until each has its answer", async () => {
    const lost = [{ leg_id: "l1", label: "LH459" }, { leg_id: null, label: "Platzl Hotel" }];
    await review({ dropped_picks: lost });
    expect(screen.getByRole("alert")).toHaveTextContent("LH459 and Platzl Hotel don't fit your changes.");
    expect(screen.getByRole("button", { name: "Track Munich" })).toHaveAttribute("aria-disabled", "true");
    // Choosing a flight answers for that flight only.
    await press(/Compare 2 ?, MUC|Compare 2 ?, SFO/);
    trips.pickFlight.mockResolvedValue(detail());
    drafts.current.mockResolvedValue(draft({ dropped_picks: lost.slice(1) }));
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("compare-picker")).getAllByRole("button", { name: /LH 459/ })[0]);
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Platzl Hotel doesn't fit your changes.");
    drafts.useCheapest.mockRejectedValueOnce(problem(500, "Down"));
    drafts.current.mockResolvedValue(draft({ dropped_picks: lost.slice(1) }));
    await press("Use the cheapest");
    expect(toast.error).toHaveBeenCalled();
    drafts.useCheapest.mockResolvedValue(draft());
    await press("Use the cheapest");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Track Munich" })).not.toHaveAttribute("aria-disabled", "true");
  });

  it("asks about a flight that came with another one, and takes choosing it as the answer", async () => {
    const picked = { ...saved().legs[0], picked_key: "LH459", picked_label: "LH459" };
    await review({ dropped_picks: [{ leg_id: "l1", label: "UA194", filled_with: "LH459" }] }, { legs: [picked, saved().legs[1]] });
    expect(screen.getByRole("alert")).toHaveTextContent("LH459 came with the other flight you chose.");
    expect(screen.getByRole("button", { name: "Keep it" })).toBeInTheDocument();
    await press(/Compare 2 ?, MUC|Compare 2 ?, SFO/);
    trips.pickFlight.mockResolvedValue(detail({ legs: [picked, saved().legs[1]] }));
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("compare-picker")).getAllByRole("button", { name: /LH 459/ })[0]);
    });
    expect(trips.pickFlight).toHaveBeenCalledWith("d1", "l1", "LH459");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers to check in on the day the flight lands", async () => {
    await review({}, { hotel_prefs: { rooms: 1, adults_per_room: 2, city: "Munich", check_in: null, check_out: null } });
    drafts.update.mockRejectedValueOnce(problem(500, "Down"));
    await press(/^Check in /);
    expect(toast.error).toHaveBeenCalled();
    drafts.update.mockResolvedValue(draft());
    trips.getDetails.mockResolvedValue({ data: detail() });
    await press(/^Check in /);
    expect(drafts.update).toHaveBeenLastCalledWith("d1", expect.objectContaining({ hotel_prefs: expect.objectContaining({ check_in: LANDS }) }));
    expect(screen.queryByText(/but the hotel starts/)).not.toBeInTheDocument();
  });

  it("checks again after a check that failed", async () => {
    await review({ check: "failed" });
    drafts.check.mockRejectedValueOnce(problem(500, "Down"));
    await press("Try again");
    expect(toast.error).toHaveBeenCalled();
    drafts.check.mockResolvedValue(draft());
    await press("Try again");
    expect(screen.queryByText("Prices unavailable")).not.toBeInTheDocument();
  });

  it("splits a ticket", async () => {
    await review();
    fireEvent.click(screen.getByTestId("row-l2"));
    trips.setLegGrouping.mockRejectedValue(problem(500, "Down"));
    await press("Book this flight separately");
    expect(trips.setLegGrouping).toHaveBeenCalledWith("d1", "l2", true);
    expect(toast.error).toHaveBeenCalled();
  });

  it("has nothing to review, or can't say", async () => {
    await show(<ReviewPricesPage />);
    expect(screen.getByText("No trip to review")).toBeInTheDocument();
    cleanup();
    drafts.current.mockRejectedValueOnce(problem(500, "Down"));
    await show(<ReviewPricesPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("Down");
    await press("Try again");
    expect(screen.getByText("No trip to review")).toBeInTheDocument();
  });
});

describe("the trips list", () => {
  const open = async (...rows: object[]) => {
    trips.list.mockResolvedValue({ data: rows });
    await show(<TripsListPage />);
  };
  const menu = async (entry: RegExp) => {
    await press(/^Actions for Lisbon/);
    await press(entry, sheet());
  };

  it("starts empty", async () => {
    await open();
    expect(screen.getByText("Your first trip starts here")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New trip" })).toHaveAttribute("href", "/trips/new");
  });

  it("lists the trips, the draft and the last comparison", async () => {
    drafts.current.mockResolvedValue(draft({ source: "pinpoints_ios" }));
    comparisons.newest.mockResolvedValue({ status: "done", search: { destination: "MUC", first_day: GO, last_day: BACK } });
    await open(listed());
    expect(screen.getByTestId("trip-entry")).toHaveTextContent("$1,500");
    expect(screen.getByText("1 of 1 active")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Continue your Pinpoints draft/ })).toHaveAttribute("href", "/trips/review");
    expect(screen.getByRole("link", { name: /Last date comparison/ })).toHaveAttribute("href", "/trips/compare");
    cleanup();
    saveForm("u1", { form: form({ kind: "multi_city", flights: [{ origin: "SFO", destination: "VIE", date: GO }] }), draftId: null });
    await open(listed());
    expect(screen.getByRole("link", { name: /Continue your draft/ })).toHaveTextContent("Vienna");
  });

  it("lists the trips when nothing beside them can be read", async () => {
    for (const read of [drafts.current, comparisons.newest, insights.get, billing.plan]) read.mockRejectedValue(problem(500, "Down"));
    await open(listed());
    expect(screen.getByTestId("trip-entry")).toHaveTextContent("$1,500");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("closes each of a trip's sheets without changing it", async () => {
    await open(listed());
    for (const entry of [/Price alerts/, /Price breakdown/, /Rename trip/, /Delete trip/]) {
      await menu(entry);
      await press("Close", sheet());
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    }
    expect(trips.update).not.toHaveBeenCalled();
    expect(trips.delete).not.toHaveBeenCalled();
  });

  it("names a hotel draft by its city alone", async () => {
    drafts.current.mockResolvedValue(draft({ track_flights: false }));
    await open(listed());
    expect(screen.getByRole("link", { name: /Continue your draft/ })).not.toHaveTextContent("→");
  });

  it("keeps the last list when a reload fails, and catches up when prices land", async () => {
    jest.useFakeTimers();
    await open(listed());
    trips.list.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    fireEvent(window, new Event("offline"));
    await act(async () => jest.advanceTimersByTimeAsync(2_000));
    expect(screen.getByRole("alert")).toHaveTextContent("You're offline");
    expect(screen.getByTestId("trip-entry")).toBeInTheDocument();
    mockSse.onPriceUpdate?.();
    await act(async () => jest.advanceTimersByTimeAsync(2_000));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers another try when the first load fails", async () => {
    trips.list.mockRejectedValueOnce(problem(500, "Down"));
    await show(<TripsListPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("Down");
    await press("Try again");
    expect(screen.getByText("Your first trip starts here")).toBeInTheDocument();
  });

  it.each([
    [{ status: "completed", total: 2, completed: 2, failed: 0 }, "success"],
    [{ status: "completed", total: 2, completed: 1, failed: 1 }, "warning"],
    [{ status: "failed", total: 2, completed: 0, failed: 2 }, "error"],
  ])("checks every trip and says how it went: %j", async (status, kind) => {
    jest.useFakeTimers();
    await open(listed());
    trips.refreshAll.mockResolvedValue({ data: { refresh_group_id: "g" } });
    trips.getRefreshStatus.mockResolvedValueOnce({ data: { status: "running", total: 2, completed: 0, failed: 0 } }).mockResolvedValue({ data: status });
    await press("Refresh trips");
    await press("Refresh trips");
    expect(trips.refreshAll).toHaveBeenCalledTimes(1);
    await act(async () => jest.advanceTimersByTimeAsync(5_000));
    expect((toast as unknown as Mocks)[kind]).toHaveBeenCalled();
  });

  it("checks one trip, and gives up quietly when nobody can say how it went", async () => {
    jest.useFakeTimers();
    await open(listed());
    trips.refresh.mockRejectedValueOnce(problem(500, "Down"));
    await menu(/Check again/);
    expect(toast.error).toHaveBeenCalledTimes(1);
    trips.refresh.mockResolvedValue({ data: { refresh_group_id: "g" } });
    trips.getRefreshStatus.mockRejectedValue(problem(500));
    await menu(/Check again/);
    await act(async () => jest.advanceTimersByTimeAsync(3_000));
    expect(toast.error).toHaveBeenCalledTimes(1);
    trips.getRefreshStatus.mockResolvedValue({ data: { status: "running", total: 1, completed: 0, failed: 0 } });
    await menu(/Check again/);
    await act(async () => jest.advanceTimersByTimeAsync(125_000));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("pauses, and resumes in another trip's place in one save", async () => {
    await open(listed());
    trips.updateStatus.mockResolvedValueOnce(undefined);
    await menu(/Pause tracking/);
    expect(trips.updateStatus).toHaveBeenCalledWith("t1", "paused", undefined);
    cleanup();
    await open(listed({ status: "paused" }), listed({ id: "t2", name: "Oslo" }));
    trips.updateStatus.mockRejectedValueOnce(problem(500, "Down"));
    await menu(/Resume tracking/);
    expect(toast.error).toHaveBeenCalled();
    await press("Close", sheet());
    trips.updateStatus.mockRejectedValueOnce(problem(400, "Full", { pausingHelps: true })).mockRejectedValueOnce(problem(400, "No")).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await menu(/Resume tracking/);
    await press(/Oslo/, sheet());
    expect(sheet()).toHaveTextContent("Oslo is still tracked.");
    await press(/Oslo/, sheet());
    expect(sheet()).toHaveTextContent("We don't know if Oslo was paused.");
    trips.updateStatus.mockResolvedValueOnce(true);
    await press(/Oslo/, sheet());
    expect(trips.updateStatus).toHaveBeenLastCalledWith("t1", "active", "t2");
    expect(toast.success).toHaveBeenLastCalledWith("Tracking Lisbon. Oslo is paused.");
    // Lisbon was tracked already, so the server left Oslo alone.
    cleanup();
    await open(listed({ status: "paused" }), listed({ id: "t2", name: "Oslo" }));
    trips.updateStatus.mockRejectedValueOnce(problem(400, "Full", { pausingHelps: true })).mockResolvedValueOnce(false);
    await menu(/Resume tracking/);
    await press(/Oslo/, sheet());
    expect(toast.success).toHaveBeenLastCalledWith("Tracking Lisbon");
  });

  it.each([
    ["near its trip alert", "trip", "3166.75", "active", "Flights$1,324.74Hotel$1,842.50", "$3,167.24"],
    ["near its flight alert", "flight", "1324.75", "active", "Flights$1,324.74Hotel$1,842.50", "$3,167.24"],
    ["near its hotel alert", "hotel", "1842.49", "active", "Flights$1,324.74Hotel$1,842.50", "$3,167.24"],
    ["far from its alert", "trip", "3000", "active", "Flights$1,325Hotel$1,843", "$3,167"],
    ["near its alert while paused", "trip", "3166.75", "paused", "Flights$1,325Hotel$1,843", "$3,167"],
  ])("breaks a price %s down as the trip page does", async (_, side, target, status, lines, total) => {
    const alert = { threshold_type: `${side}_total`, threshold_value: target, notify_without_threshold: false };
    await open(listed({ current_flight_price: "1324.74", current_hotel_price: "1842.50", total_price: "3167.24", alert, status }));
    await menu(/Price breakdown/);
    expect(sheet()).toHaveTextContent(lines);
    expect(within(sheet()).getByText(total)).toBeInTheDocument();
  });

  it("gives no total while a tracked price is missing", async () => {
    await open(listed({ current_flight_price: null, total_price: "500" }));
    await menu(/Price breakdown/);
    expect(sheet()).toHaveTextContent("FlightsNo priceHotel$500");
    expect(sheet()).toHaveTextContent("No total");
  });

  it("renames, deletes, breaks down the price and compares nearby dates", async () => {
    const legs = [{ origin: "SFO", destination: "LIS", depart_date: GO }, { origin: "LIS", destination: "SFO", depart_date: BACK }];
    await open(listed({ legs, purchases: [{ kind: "flight", price: "900", bought_on: TODAY }], receipt: { tracked_total: "500", estimated_total: "1480", extra_costs: [{ id: "e", label: "Train", amount: "80" }], next_check_at: null } }));
    await menu(/Price breakdown/);
    expect(sheet()).toHaveTextContent("Train$80");
    await press("Close", sheet());
    await menu(/Rename trip/);
    fireEvent.change(within(sheet()).getByRole("textbox"), { target: { value: "Porto" } });
    trips.update.mockRejectedValueOnce(problem(409, "Taken"));
    await press(/Save/, sheet());
    expect(toast.error).toHaveBeenCalled();
    trips.update.mockResolvedValueOnce({});
    await press(/Save/, sheet());
    expect(trips.update).toHaveBeenLastCalledWith("t1", { name: "Porto" });
    await menu(/Delete trip/);
    await press("Cancel", sheet());
    await menu(/Delete trip/);
    trips.delete.mockRejectedValueOnce(problem(500, "Down"));
    await press("Delete trip", sheet());
    await press("Delete trip", sheet());
    expect(toast.success).toHaveBeenLastCalledWith("Trip deleted");
  });

  it("opens nearby dates", async () => {
    const legs = [{ origin: "SFO", destination: "LIS", depart_date: GO }, { origin: "LIS", destination: "SFO", depart_date: BACK }];
    await open(listed({ legs }));
    await menu(/Compare nearby dates/);
    expect(mockRouter.push).toHaveBeenCalledWith("/trips/t1/nearby");
  });

  it.each([
    [{ status: "paused", alert: null, total_price: null, last_refreshed: null }, "Off"],
    [{ alert: { threshold_type: "trip_total", threshold_value: "1400" } }, "Trip budget $1,400"],
  ])("says in the menu what the alert is: %j", async (over, text) => {
    await open(listed(over));
    await press(/^Actions for Lisbon/);
    expect(sheet()).toHaveTextContent(text);
  });

  describe("alerts", () => {
    const alerts = async (trip = {}) => {
      await open(listed());
      trips.getDetails.mockResolvedValue({ data: detail({ id: "t1", alert: listed().alert, notification_prefs: { threshold_type: "trip_total", threshold_value: "0", notify_without_threshold: true, email_enabled: true }, ...trip }) });
      await menu(/Price alerts/);
    };

    it("saves a budget, and how to hear about it", async () => {
      await alerts();
      type("Notify me", "below");
      type(/Trip budget/, "0");
      await press("Save alerts", sheet());
      expect(sheet()).toHaveTextContent("Enter a price above $0");
      type(/Trip budget/, "1,400");
      fireEvent.click(screen.getByLabelText(/^Push notifications/));
      fireEvent.click(screen.getByLabelText(/^Email/));
      trips.update.mockResolvedValue({});
      await press("Save alerts", sheet());
      expect(trips.update).toHaveBeenCalledWith("t1", { notification_prefs: expect.objectContaining({ threshold_value: 1400, notify_without_threshold: false }) });
      expect(users.setNotifications).toHaveBeenCalledWith({ email: false, push: true });
      expect(mockRefreshUser).toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    });

    it("turns them off, and keeps what was typed when that fails", async () => {
      await alerts({ alert: { threshold_type: "flight_total", threshold_value: "800" }, notification_prefs: { threshold_type: "flight_total", threshold_value: "800", notify_without_threshold: false, email_enabled: true } });
      expect(screen.getByLabelText("Flights budget · USD")).toHaveValue("800");
      type("Notify me", "off");
      trips.update.mockRejectedValueOnce(problem(500, "Down"));
      await press("Save alerts", sheet());
      expect(sheet()).toHaveTextContent("Down");
      trips.update.mockResolvedValue({});
      await press("Save alerts", sheet());
      expect(users.setNotifications).not.toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledWith("Alerts are off");
    });

    it("says when the alert can't be read", async () => {
      await open(listed());
      trips.getDetails.mockRejectedValue(problem(500, "Down"));
      await menu(/Price alerts/);
      expect(sheet()).toHaveTextContent("Down");
      expect(screen.queryByRole("button", { name: "Save alerts" })).not.toBeInTheDocument();
    });
  });
});
