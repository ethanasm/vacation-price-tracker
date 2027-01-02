import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Suspense } from "react";

jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { ai_sharing_allowed: true }, setAiSharing: jest.fn() }),
}));
jest.mock("@/components/shell/app-header", () => ({ AppHeader: () => null }));
const mockPush = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/components/ui/theme-toggle", () => ({ ThemeToggle: () => null }));
const mockSse = { priceUpdates: [], muteTripToasts: jest.fn() };
jest.mock("@/lib/sse-provider", () => ({ useSSEContextOptional: () => mockSse }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
const mockFeatures = {
  multiCityTrips: true,
  tripDetailV2: true,
  cancellationReminders: true,
  compareWeeks: false,
  chat: true,
  manualRefresh: true,
  ready: true,
  failed: false,
  refresh: jest.fn().mockResolvedValue(undefined),
};
jest.mock("@/context/FeaturesContext", () => ({ useFeatures: () => mockFeatures }));
jest.mock("@/lib/api", () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
      public detail = message,
      public type?: string,
    ) {
      super(message);
    }
  }
  const trips = Object.fromEntries(
    ["getDetails", "pickFlight", "pickHotel", "setLegGrouping", "update", "updateStatus", "delete", "excludeOffer", "refresh", "getRefreshStatus", "markBought", "undoPurchase", "saveCancellation", "removeCancellation", "comparedOptions", "addCompared", "removeCompared", "trackCompared"].map(
      (name) => [name, jest.fn()],
    ),
  );
  return { ApiError, api: { trips } };
});

import TripDetailPage from "@/app/trips/[tripId]/page";
import { ApiError, api } from "@/lib/api";
import { SLOW_PRICING_MS, SLOW_PRICING_TEXT } from "@/lib/leg-board";
import { forgetWaysBack, keepWayBack } from "@/lib/way-back";
import { toast } from "sonner";

const calls = api.trips as unknown as Record<string, jest.Mock>;

const flight = (code: string, day: string, price: string, over = {}) => ({
  key: code,
  label: code,
  price,
  price_kind: "from",
  departure_time: `${day}T09:15:00`,
  arrival_time: `${day}T16:50:00`,
  duration_minutes: 455,
  stops: 0,
  stop_airports: [],
  carriers: [code.slice(0, 2)],
  segments: [],
  ...over,
});
const connection = flight("LH99", "2027-09-26", "1780", {
  label: "LH99 + LH454",
  stops: 1,
  stop_airports: ["FRA"],
  segments: [
    { flight_number: "LH99", departure_airport: "MUC", arrival_airport: "FRA", departure_time: "2027-09-26T07:15:00", arrival_time: "2027-09-26T08:20:00" },
    { flight_number: "LH454", departure_airport: "FRA", arrival_airport: "SFO", departure_time: "2027-09-26T10:05:00", arrival_time: "2027-09-26T12:40:00" },
  ],
});
const hotel = (name: string, price: string, score: number, breakfast: string) => ({
  id: name,
  name,
  price,
  rating: 4,
  review_rating: score,
  breakfast,
  address: "Altstadt",
  stable_key: `h2:${name}`,
});
const HOTELS = [hotel("Hof", "1850", 4.7, "included"), hotel("Motel One", "1420", 4.4, "extra")];

const check = (day: string, flights: number | null, stay: number | null, key = "k1") => ({
  id: day,
  created_at: `2027-07-${day}T13:00:00Z`,
  flight_price: flights === null ? null : String(flights),
  hotel_price: stay === null ? null : String(stay),
  total_price: flights === null || stay === null ? null : String(flights + stay),
  flight_basis_key: key,
  flight_offers: [],
  hotel_offers: HOTELS,
});

const leg = (id: string, position: number, from: string, to: string, day: string, key: string | null, options: unknown[]) => ({
  id,
  position,
  origin: from,
  destination: to,
  depart_date: day,
  ticket_id: "t1",
  picked_key: key,
  picked_label: key,
  board: { created_at: "2027-07-15T13:00:00Z", stale: false, assumes_label: position ? "UA194" : null, options },
});

function detail(over: Record<string, unknown> = {}, ticket: Record<string, unknown> = {}, history = [check("15", 1820, 1850), check("12", 1860, 1750)]) {
  return {
    trip: {
      id: "t1",
      name: "Munich",
      origin_airport: "SFO",
      destination_code: "MUC",
      depart_date: "2027-09-18",
      return_date: "2027-09-26",
      status: "active",
      is_round_trip: true,
      adults: 2,
      track_flights: true,
      track_hotels: true,
      current_flight_price: "1820",
      current_hotel_price: "1850",
      total_price: "3670",
      last_refreshed: "2027-07-15T13:00:00Z",
      purchases: [],
      alert: { threshold_type: "trip_total", threshold_value: "3600" },
      picked_hotel: { key: "h2:Hof", name: "Hof" },
      flight_prefs: { airlines: [], stops_mode: "any", max_stops: null, cabin: "economy" },
      hotel_prefs: { rooms: 1, adults_per_room: 2, city: "Munich", check_in: "2027-09-19", check_out: "2027-09-26" },
      notification_prefs: { threshold_type: "trip_total", threshold_value: "3600", notify_without_threshold: false, email_enabled: true },
      excluded_offers: [],
      flight_basis_key: "k1",
      flight_series_since: "2027-06-15T13:00:00Z",
      receipt: null,
      tickets: [
        {
          id: "t1",
          position: 0,
          kind: "round_trip",
          leg_ids: ["l1", "l2"],
          price: "1820",
          provider: "searchapi",
          priced_at: "2027-07-15T13:00:00Z",
          status: "ok",
          fare: { seller: "United", name: "Economy", seat: "free", basic: false, sold_by_airline: true },
          ...ticket,
        },
      ],
      legs: [
        leg("l1", 0, "SFO", "MUC", "2027-09-18", "UA194", [flight("UA194", "2027-09-18", "1820"), flight("KL606", "2027-09-18", "1640", { stops: 1, stop_airports: ["AMS"] })]),
        leg("l2", 1, "MUC", "SFO", "2027-09-26", "UA195", [flight("UA195", "2027-09-26", "1820"), connection]),
      ],
      ...over,
    },
    price_history: history,
  };
}

const open = async (data = detail()) => {
  calls.getDetails.mockResolvedValue({ data });
  const params = Promise.resolve({ tripId: "t1" });
  await act(async () => {
    render(
      <Suspense>
        <TripDetailPage params={params} />
      </Suspense>,
    );
  });
  await screen.findByTestId("trip-board");
};
const press = (name: string | RegExp, within_: HTMLElement = document.body) =>
  fireEvent.click(within(within_).getByRole("button", { name }));
const total = () => screen.getByTestId("trip-total").querySelector(".sr-only")?.textContent;

beforeEach(() => {
  jest.clearAllMocks();
  Element.prototype.scrollIntoView = jest.fn();
  window.history.replaceState(null, "");
});

describe("the redesigned trip page", () => {
  it("shows one tracked price, its change and the itinerary it is for", async () => {
    await open();
    expect(total()).toBe("$3,670");
    const board = screen.getByTestId("price-board");
    expect(board).toHaveTextContent("↑ $60");
    expect(board).toHaveTextContent("since Jul 12");
    expect(board).toHaveTextContent("30-day low $3,610");
    expect(board).toHaveTextContent("$70 above $3,600 target");
    const list = screen.getByTestId("itinerary");
    expect(list).toHaveTextContent("Round-trip flights$1,820↓ $40");
    expect(list).toHaveTextContent("Hotel$1,850↑ $100");
    expect(list).toHaveTextContent("United UA 194 · Nonstop · 7h 35m");
    expect(list).toHaveTextContent("Sep 19–26 · 7 nights · ≈$264/night");
  });

  it("stays on the old page while the switch is off", async () => {
    mockFeatures.tripDetailV2 = false;
    try {
      calls.getDetails.mockResolvedValue({ data: detail() });
      await act(async () => {
        render(
          <Suspense>
            <TripDetailPage params={Promise.resolve({ tripId: "t1" })} />
          </Suspense>,
        );
      });
      expect((await screen.findAllByText("Munich")).length).toBeGreaterThan(0);
      expect(screen.queryByTestId("trip-board")).not.toBeInTheDocument();
    } finally {
      mockFeatures.tripDetailV2 = true;
    }
  });

  it("never draws the old page while the switches are unknown", async () => {
    calls.getDetails.mockResolvedValue({ data: detail() });
    const params = Promise.resolve({ tripId: "t1" });
    const page = () => (
      <Suspense>
        <TripDetailPage params={params} />
      </Suspense>
    );
    Object.assign(mockFeatures, { tripDetailV2: false, ready: false });
    try {
      let view: ReturnType<typeof render> | undefined;
      await act(async () => {
        view = render(page());
      });
      expect(calls.getDetails).toHaveBeenCalled();
      expect(screen.getByTestId("page-wait")).toHaveTextContent("Loading…");
      expect(screen.queryByText("Munich")).not.toBeInTheDocument();

      mockFeatures.failed = true;
      await act(async () => view?.rerender(page()));
      press("Try again");
      expect(mockFeatures.refresh).toHaveBeenCalledTimes(1);

      Object.assign(mockFeatures, { tripDetailV2: true, ready: true, failed: false });
      await act(async () => view?.rerender(page()));
      expect(screen.getByTestId("trip-board")).toBeInTheDocument();
    } finally {
      Object.assign(mockFeatures, { tripDetailV2: true, ready: true, failed: false });
    }
  });

  it("says in the new design that a trip couldn't be read", async () => {
    calls.getDetails.mockRejectedValue(new Error("down"));
    await act(async () => {
      render(
        <Suspense>
          <TripDetailPage params={Promise.resolve({ tripId: "t1" })} />
        </Suspense>,
      );
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Go back to your trips and try again.");
    press("Back to trips");
  });

  it("offers nearby dates only while that switch is on", async () => {
    const soon = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    const ahead = detail({
      depart_date: soon(60),
      return_date: soon(68),
      legs: [
        { id: "l1", origin: "SFO", destination: "MUC", depart_date: soon(60) },
        { id: "l2", origin: "MUC", destination: "SFO", depart_date: soon(68) },
      ],
    });
    await open(ahead);
    expect(screen.queryByText("Compare nearby dates")).not.toBeInTheDocument();
    cleanup();
    mockFeatures.compareWeeks = true;
    try {
      await open(ahead);
      // One for a phone and one for wider screens; CSS shows one of them.
      for (const link of screen.getAllByRole("link", { name: "Compare nearby dates" }))
        expect(link).toHaveAttribute("href", "/trips/t1/nearby");
    } finally {
      mockFeatures.compareWeeks = false;
    }
  });

  it("opens a row for the fare, and a hotel for its stay", async () => {
    await open();
    fireEvent.click(screen.getByTestId("row-l1"));
    expect(screen.getByTestId("fare-l1")).toHaveTextContent("United Economy, seat selection included");
    fireEvent.click(screen.getByRole("button", { name: /^Hof/, expanded: false }));
    expect(screen.getByText("Breakfast included")).toBeInTheDocument();
  });

  it("picks a flight from the list, then gives focus back to the row", async () => {
    await open();
    press(/Compare 2 ?, MUC/);
    const list = screen.getByTestId("compare-picker");
    expect(list).toHaveTextContent("With UA 194");
    press(/Show connection details/, list);
    expect(list).toHaveTextContent("1h 45m");
    calls.pickFlight.mockResolvedValue(
      detail({ current_flight_price: "1720", total_price: "3570", flight_basis_key: "k2" }, { price: "1720" }, [check("15", 1720, 1850, "k2")]),
    );
    await act(async () => fireEvent.click(within(list).getAllByRole("button", { name: /LH 99 \+ LH 454/ })[0]));
    expect(calls.pickFlight).toHaveBeenCalledWith("t1", "l2", "LH99");
    await waitFor(() => expect(total()).toBe("$3,570"));
    expect(screen.queryByTestId("compare-picker")).not.toBeInTheDocument();
    expect(screen.getByTestId("price-board")).toHaveTextContent("$30 below $3,600 target");
  });

  it("won't track the cheapest from a filtered list, and says why", async () => {
    await open();
    press(/Compare 2 ?, SFO/);
    const list = screen.getByTestId("compare-picker");
    press("Jump to pick", list);
    expect(document.activeElement).toHaveAttribute("aria-pressed", "true");
    press("Nonstop only", list);
    press("Track cheapest", list);
    expect(calls.pickFlight).not.toHaveBeenCalled();
    expect(screen.getByTestId("narrowed")).toHaveTextContent("1 of 2 shown. Clear filters to track the cheapest");
    fireEvent.change(within(list).getByRole("searchbox"), { target: { value: "zzz" } });
    expect(list).toHaveTextContent("No flights match your filters");
    press("Clear all filters", list);
    fireEvent.change(within(list).getByRole("combobox"), { target: { value: "duration" } });
    calls.pickFlight.mockResolvedValue(detail());
    await act(async () => press("Track cheapest", list));
    expect(calls.pickFlight).toHaveBeenCalledWith("t1", "l1", null);
  });

  it("compares hotels", async () => {
    await open();
    press(/Compare 2 ?, hotels/);
    const list = screen.getByTestId("compare-picker");
    expect(list).toHaveTextContent("Tracking Hof ($1,850)");
    press("Breakfast included", list);
    expect(list).not.toHaveTextContent("Motel One");
    press("Clear filters", list);
    fireEvent.change(within(list).getByRole("combobox"), { target: { value: "rating" } });
    calls.pickHotel.mockResolvedValue(detail({ picked_hotel: { key: "h2:Motel One", name: "Motel One" }, current_hotel_price: "1420", total_price: "3240" }));
    await act(async () => press(/Motel One/, list));
    expect(calls.pickHotel).toHaveBeenCalledWith("t1", "h2:Motel One");
  });

  it("keeps one history entry for an open list, and takes it away on closing", async () => {
    await open();
    press(/Compare 2 ?, SFO/);
    expect(window.history.state).toEqual({ vptCompare: "l1" });
    const back = jest.spyOn(window.history, "back");
    press("Back");
    expect(back).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("compare-picker")).not.toBeInTheDocument();
    await waitFor(() => expect(window.history.state).toBeNull());
    // The browser's own Back closes it too.
    press(/Compare 2 ?, hotels/);
    await act(async () => {
      window.history.back();
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(screen.queryByTestId("compare-picker")).not.toBeInTheDocument();
    back.mockRestore();
  });

  it("keeps the option being read on screen when the tablet turns", async () => {
    await open();
    press(/Compare 2 ?, SFO/);
    const list = screen.getByTestId("compare-picker");
    press("Jump to pick", list);
    const scroll = Element.prototype.scrollIntoView as jest.Mock;
    scroll.mockClear();
    const width = window.innerWidth;
    await act(async () => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width - 300 });
      fireEvent(window, new Event("resize"));
      await new Promise((done) => requestAnimationFrame(done));
    });
    expect(scroll).toHaveBeenCalledWith({ block: "center" });
    expect(scroll.mock.contexts[0]).toHaveAttribute("data-option", "UA194");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  });

  it("names a flight that is gone, and what the alert is waiting for", async () => {
    const gone = detail({ total_price: null, current_flight_price: null }, { status: "pick_not_found", price: null }, [check("15", null, 1850)]);
    gone.trip.legs[1] = leg("l2", 1, "MUC", "SFO", "2027-09-26", "BA949 + BA285", [connection]);
    await open(gone);
    expect(screen.getByTestId("trip-total")).toHaveTextContent("No total");
    expect(screen.getByTestId("itinerary")).toHaveTextContent("BA 949 + BA 285 unavailable");
    expect(screen.getByRole("button", { name: /Choose return/ })).toBeInTheDocument();
  });

  it("offers another try when a fare couldn't be checked", async () => {
    await open(detail({ total_price: null, current_flight_price: null }, { status: "failed", price: null }, [check("15", null, 1850)]));
    calls.refresh.mockResolvedValue({ refresh_group_id: "g" });
    calls.getRefreshStatus.mockResolvedValue({ status: "completed" });
    await act(async () => press("Try again"));
    expect(calls.refresh).toHaveBeenCalledWith("t1");
  });

  it("splits a ticket from the row's details", async () => {
    await open();
    fireEvent.click(screen.getByTestId("row-l2"));
    calls.setLegGrouping.mockResolvedValue(detail());
    await act(async () => press("Book this flight separately"));
    expect(calls.setLegGrouping).toHaveBeenCalledWith("t1", "l2", true);
  });

  it("edits the alert without losing what is typed when a price lands", async () => {
    await open();
    press(/edit price alert/);
    const field = screen.getByLabelText("Alert me at or below");
    fireEvent.change(field, { target: { value: "0" } });
    press("Save alert");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a price above $0");
    fireEvent.change(field, { target: { value: "100000000" } });
    press("Save alert");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a price up to $99,999,999");
    fireEvent.change(field, { target: { value: "1,850,25" } });
    press("Save alert");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a price like 185.25 or 185,25");
    fireEvent.change(field, { target: { value: "3550" } });
    expect(field).toHaveValue("3550");
    calls.update.mockResolvedValue({ data: detail().trip });
    await act(async () => press("Save alert"));
    expect(calls.update).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ notification_prefs: expect.objectContaining({ threshold_value: 3550 }) }),
    );
  });

  it.each(["Alert on any drop instead", "Turn off"])("has the alert choice: %s", async (choice) => {
    await open();
    press(/edit price alert/);
    calls.update.mockResolvedValue({ data: detail().trip });
    await act(async () => press(choice));
    expect(calls.update).toHaveBeenCalledTimes(1);
  });

  it("keeps the cents of the target on the chart", async () => {
    const alert = { threshold_type: "trip_total", threshold_value: "3600.25" };
    await open(detail({ alert, notification_prefs: { ...alert, notify_without_threshold: false, email_enabled: true } }));
    expect(screen.getByText("Target $3,600.25")).toBeInTheDocument();
  });

  const receipt = (over = {}) => ({ sides: [], extra_costs: [{ id: "e", label: "Airport train", amount: "80" }], tracked_total: "3670", paid_total: "0", extra_costs_total: "80", estimated_total: "3750", ...over });

  const chart = () => {
    const graph = screen.getByTestId("price-history").querySelector("svg") as SVGSVGElement;
    graph.getBoundingClientRect = () => ({ left: 0, width: 342 }) as DOMRect;
    return graph;
  };
  const point = (graph: Element, type: string, clientX: number, pointerType: string) =>
    fireEvent(graph, Object.assign(new MouseEvent(type, { bubbles: true, clientX }), { pointerType }));

  it("reads one day at a time on the chart with the keyboard", async () => {
    await open();
    const slider = screen.getByRole("slider", { name: "Price history, last 30 days" });
    fireEvent.focus(slider);
    expect(screen.getByTestId("reading")).toHaveTextContent("$3,670");
    fireEvent.change(slider, { target: { value: "0" } });
    expect(screen.getByTestId("reading")).toHaveTextContent("$3,610");
    expect(slider).toHaveAttribute("aria-valuetext", expect.stringMatching(/, \$3,610$/));
    fireEvent.blur(slider);
    expect(screen.queryByTestId("reading")).not.toBeInTheDocument();
  });

  it("keeps the keyboard's day while the pointer comes and goes", async () => {
    await open();
    const slider = screen.getByRole("slider", { name: "Price history, last 30 days" });
    fireEvent.focus(slider);
    fireEvent.change(slider, { target: { value: "0" } });
    const graph = chart();
    point(graph, "pointermove", 330, "mouse");
    expect(screen.getByTestId("reading")).toHaveTextContent("$3,670");
    point(graph, "pointerout", 330, "mouse");
    expect(screen.getByTestId("reading")).toHaveTextContent("$3,610");
    point(graph, "pointerdown", 330, "touch");
    fireEvent.blur(slider);
    expect(screen.getByTestId("reading")).toHaveTextContent("$3,670");
  });

  it("holds the estimate back while a hotel pick is saved", async () => {
    await open(detail({ receipt: receipt() }));
    press(/Compare 2 ?, hotels/);
    calls.pickHotel.mockReturnValue(new Promise(() => {}));
    await act(async () => press("Track cheapest"));
    expect(screen.getByTestId("budget")).not.toHaveTextContent("Estimated total");
  });

  it("dates the 30-day low, names the cabin, and has no dialog for either price", async () => {
    await open();
    expect(screen.getByTestId("price-board")).toHaveTextContent(/30-day low \$3,610 [A-Z][a-z]{2} \d+/);
    expect(screen.getByTestId("trip-board")).toHaveTextContent("2 adults · Economy");
    expect(screen.queryByRole("button", { name: /history|breakdown/i })).not.toBeInTheDocument();
    press("Trip actions");
    expect(screen.getByRole("dialog")).not.toHaveTextContent("Price breakdown");
  });

  it("lists added costs under the tracked price, and what it all comes to", async () => {
    await open(detail({ receipt: receipt() }));
    expect(total()).toBe("$3,670");
    expect(screen.getByTestId("budget")).toHaveTextContent(/^Airport train\$80Estimated total\$3,750Costs you added don't change the tracked price or your alert\.$/);
  });

  it("has no estimate while a price is missing, and no extra rows without extra costs", async () => {
    await open(detail({ receipt: receipt(), total_price: null, current_flight_price: null }, { status: "failed", price: null }));
    expect(screen.getByTestId("budget")).toHaveTextContent(/^Airport train\$80Costs you added/);
    cleanup();
    await open(detail({ receipt: receipt({ extra_costs: [], estimated_total: "3670" }) }));
    expect(screen.queryByTestId("budget")).not.toBeInTheDocument();
  });

  describe("the trip menu", () => {
    const menu = async (entry: string, data = detail()) => {
      await open(data);
      press("Trip actions");
      await act(async () => press(entry, screen.getByRole("dialog")));
    };

    it("pauses, and resumes a paused trip", async () => {
      calls.updateStatus.mockResolvedValue({ data: { ...detail().trip, status: "paused" } });
      await menu("Pause tracking");
      expect(calls.updateStatus).toHaveBeenCalledWith("t1", "paused");
    });

    it("asks before deleting", async () => {
      await menu("Delete trip");
      expect(calls.delete).not.toHaveBeenCalled();
      calls.delete.mockResolvedValue({});
      await act(async () => press("Delete trip", screen.getByRole("dialog")));
      expect(calls.delete).toHaveBeenCalledWith("t1");
    });

    it("leads to editing, and has no second way to rename or refresh", async () => {
      await menu("Edit trip");
      expect(mockPush).toHaveBeenCalledWith("/trips/t1/edit");
      press("Trip actions");
      expect(screen.getByRole("dialog")).not.toHaveTextContent(/rename|refresh|schedule/i);
    });
  });

  it("says paused first", async () => {
    await open(detail({ status: "paused" }));
    expect(screen.getByTestId("price-board")).toHaveTextContent("Paused · Flights + hotel");
    expect(screen.getByTestId("price-board")).toHaveTextContent("Alert paused");
  });

  it("prices a trip that tracks only a hotel", async () => {
    await open(
      detail({ track_flights: false, legs: [], tickets: [], current_flight_price: null, total_price: "1850", alert: null }, {}, [check("15", null, 1850), check("12", null, 1750)]),
    );
    expect(total()).toBe("$1,850");
    expect(screen.getByTestId("itinerary")).not.toHaveTextContent("flights");
    expect(screen.getByTestId("price-board")).toHaveTextContent("Set a price alert");
  });

  it("waits for a first price in place of the board", async () => {
    await open(detail({ total_price: null, current_flight_price: null, current_hotel_price: null, last_refreshed: null, picked_hotel: null, legs: [leg("l1", 0, "SFO", "MUC", "2027-09-18", null, [])] }, { status: "pending", price: null }, []));
    expect(screen.queryByTestId("price-board")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Refresh prices" })).toHaveLength(1);
  });

  it("keeps a phone's refresh while a paused trip has no price yet", async () => {
    await open(detail({ status: "paused", total_price: null, current_flight_price: null, current_hotel_price: null, last_refreshed: null, picked_hotel: null, legs: [leg("l1", 0, "SFO", "MUC", "2027-09-18", null, [])] }, { status: "pending", price: null }, []));
    expect(screen.queryByTestId("price-board")).not.toBeInTheDocument();
    // One in the header, which a phone hides, and one at the foot.
    expect(screen.getAllByRole("button", { name: "Refresh prices" })).toHaveLength(2);
  });

  it("opens booking from the menu, and marking as bought from under each side", async () => {
    await open();
    press("Trip actions");
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Book flights" })).toBeInTheDocument();
    press("Close", screen.getByRole("dialog"));
    press("Mark flights as bought", screen.getByTestId("itinerary"));
    expect(screen.getByRole("dialog")).toHaveTextContent("Mark as boughtUnited UA 194 + UA 195Sep 18–26 · 2 adults · Economy");
  });

  it("tracks the cheapest of each until something is picked, and tells when the last check didn't start", async () => {
    const free = detail({ picked_hotel: null, status: "error", adults: 1, return_date: null });
    free.trip.legs = free.trip.legs.map((one) => ({ ...one, picked_key: null, picked_label: null }));
    await open(free);
    expect(screen.getByTestId("trip-board")).toHaveTextContent("The last check didn't start. We'll check again in the morning.");
    expect(screen.getByTestId("trip-board")).toHaveTextContent("1 adult");
    press(/Compare 2 ?, SFO/);
    expect(screen.getByTestId("compare-picker")).toHaveTextContent("Tracking the cheapest: United UA 194");
    expect(within(screen.getByTestId("compare-picker")).queryByRole("button", { name: "Track cheapest" })).not.toBeInTheDocument();
    press("Back");
    press(/Compare 2 ?, hotels/);
    expect(screen.getByTestId("compare-picker")).toHaveTextContent("Tracking the cheapest: Motel One");
  });

  it("says when the saved hotel wasn't listed, and lets go of it", async () => {
    await open(detail({ picked_hotel: { key: "h2:Gone", name: "Gone Inn" }, current_hotel_price: null, total_price: null }));
    expect(screen.getByTestId("trip-board")).toHaveTextContent("Gone Inn");
    expect(screen.getByTestId("trip-total")).toHaveTextContent("No total");
    press(/hotels/);
    expect(screen.getByTestId("compare-picker")).toHaveTextContent("Gone Inn");
  });

  const hotelBought = {
    id: "p1",
    kind: "hotel",
    price: "1850",
    purchased_on: "2027-07-14",
    label: "Hof",
    cancellation_revision: null,
    created_at: "2027-07-14T10:00:00Z",
  };
  const oneBought = {
    track_hotels: false,
    total_price: "1820",
    current_hotel_price: null,
    picked_hotel: null,
    purchases: [hotelBought],
    alert: { threshold_type: "flight_total", threshold_value: "1750" },
    alert_adjustment: { threshold_type: "flight_total", threshold_value: "1750", notify_without_threshold: false, reason: "Now watching flights under $1,750." },
  };

  // The server leaves a bought side out of every check it sends.
  const flightsOnly = [check("15", 1820, null), check("12", 1860, null)].map((one) => ({ ...one, hotel_offers: [] }));

  it("buys the hotel, keeps the flights' alert in sight, and gives focus to Undo", async () => {
    await open();
    press("Mark hotel as bought", screen.getByTestId("itinerary"));
    fireEvent.change(screen.getByLabelText("Total paid · USD"), { target: { value: "1850.00" } });
    calls.markBought.mockResolvedValue({});
    calls.getDetails.mockResolvedValue({ data: detail(oneBought, {}, flightsOnly) });
    await act(async () => press("Mark hotel as bought", screen.getByRole("dialog")));
    expect(calls.markBought).toHaveBeenCalledWith("t1", expect.objectContaining({ kind: "hotel", price: "1850.00", label: "Hof", offer_key: "h2:Hof" }));
    expect(toast.success).toHaveBeenCalledWith("Hotel marked as bought", { description: "Now watching flights under $1,750." });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const board = screen.getByTestId("price-board");
    expect(total()).toBe("$1,820");
    expect(board).toHaveTextContent("Already paid$1,850Trip budget$3,600");
    expect(board).toHaveTextContent("Flights under $1,750");
    expect(screen.getByTestId("bought-hotel")).toHaveTextContent("Bought Jul 14 · $1,850");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Undo hotel purchase" })));
  });

  it("shows what everything came to once both are bought, and undoes one", async () => {
    keepWayBack("t1", "https://pinpoints.ethanasm.me/?fly=BOS");
    await open(
      detail({
        ...oneBought,
        track_flights: false,
        total_price: null,
        current_flight_price: null,
        alert: null,
        purchases: [hotelBought, { ...hotelBought, id: "p2", kind: "flight", price: "1820.50", label: "UA194 / UA195" }],
      }),
    );
    expect(total()).toBe("$3,670.50");
    expect(screen.getByTestId("paid-board")).toHaveTextContent("Paid · 2 adults");
    expect(screen.getByRole("link", { name: "Return to Pinpoints" })).toBeInTheDocument();
    forgetWaysBack();
    expect(screen.getByTestId("paid-board")).toHaveTextContent("All bought · Price checks stopped");
    expect(screen.getByTestId("bought-flight")).toHaveTextContent("SFO to MUC · Sep 18MUC to SFO · Sep 26UA 194 / UA 195");
    expect(screen.queryByTestId("budget")).not.toBeInTheDocument();
    press("Undo flights purchase");
    expect(screen.getByRole("dialog")).toHaveTextContent("This removes the flights receipt. Price checks resume.");
    calls.undoPurchase.mockResolvedValue(undefined);
    calls.getDetails.mockResolvedValue({ data: detail(oneBought, {}, flightsOnly) });
    await act(async () => press("Undo purchase", screen.getByRole("dialog")));
    expect(calls.undoPurchase).toHaveBeenCalledWith("t1", "p2");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Mark flights as bought" })));
  });

  it("closes a sheet or a list on Escape", async () => {
    await open();
    press(/edit price alert/);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    press(/Compare 2 ?, SFO/);
    fireEvent.keyDown(screen.getByTestId("compare-picker"), { key: "Escape" });
    expect(screen.queryByTestId("compare-picker")).not.toBeInTheDocument();
  });

  it("refreshes from beside the time of the last check, once at a time", async () => {
    await open();
    expect(screen.getByTestId("trip-board")).toHaveTextContent(/Checked Jul 15 at [\d:]+ [AP]M/);
    let answer = (_: unknown) => {};
    calls.refresh.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    calls.getRefreshStatus.mockResolvedValue({ status: "completed" });
    await act(async () => fireEvent.click(screen.getAllByRole("button", { name: "Refresh prices" })[0]));
    expect(calls.refresh).toHaveBeenCalledWith("t1");
    const busy = screen.getAllByRole("button", { name: "Checking…" })[0];
    expect(busy).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(busy);
    expect(calls.refresh).toHaveBeenCalledTimes(1);
    await act(async () => answer({ refresh_group_id: "g" }));
  });

  it("opens the chat from the band and from the phone's bar", async () => {
    await open();
    const [band, bar] = screen.getAllByRole("button", { name: "Chat" });
    fireEvent.click(band);
    expect(bar).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(bar);
    expect(band).toHaveAttribute("aria-expanded", "false");
  });

  it("reads the day under the pointer on the chart, and stops when it leaves", async () => {
    await open();
    expect(screen.queryByTestId("reading")).not.toBeInTheDocument();
    const graph = chart();
    point(graph, "pointermove", 0, "mouse");
    expect(screen.getByTestId("reading")).toHaveTextContent("$3,610");
    point(graph, "pointermove", 330, "mouse");
    expect(screen.getByTestId("reading")).toHaveTextContent("$3,670");
    point(graph, "pointerout", 330, "mouse");
    expect(screen.queryByTestId("reading")).not.toBeInTheDocument();
  });

  it("keeps a tapped day's price for a moment, and drops it when the page scrolls", async () => {
    await open();
    const graph = chart();
    jest.useFakeTimers();
    point(graph, "pointerdown", 0, "touch");
    point(graph, "pointerout", 0, "touch");
    expect(screen.getByTestId("reading")).toHaveTextContent("$3,610");
    act(() => void jest.advanceTimersByTime(3000));
    expect(screen.queryByTestId("reading")).not.toBeInTheDocument();
    jest.useRealTimers();
    point(graph, "pointerdown", 0, "touch");
    point(graph, "pointercancel", 0, "touch");
    expect(screen.queryByTestId("reading")).not.toBeInTheDocument();
  });

  it("stops tracking a hotel from its details", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: /^Hof/, expanded: false }));
    await act(async () => press("Stop tracking this hotel"));
    expect(calls.excludeOffer).toHaveBeenCalledWith("t1", "hotel", "h2:Hof");
  });

  it("tracks the cheapest hotel again", async () => {
    await open();
    press(/Compare 2 ?, hotels/);
    calls.pickHotel.mockResolvedValue(detail({ picked_hotel: null }));
    await act(async () => press("Track cheapest"));
    expect(calls.pickHotel).toHaveBeenCalledWith("t1", null);
  });

  it("says so when a fare takes long to check", async () => {
    const real = globalThis.setTimeout;
    const timer = jest
      .spyOn(globalThis, "setTimeout")
      .mockImplementation(((run: () => void, ms?: number) => real(run, ms === SLOW_PRICING_MS ? 0 : ms)) as typeof setTimeout);
    await open(detail({ total_price: null, current_flight_price: null }, { status: "pricing", price: null }));
    expect(await screen.findByText(new RegExp(SLOW_PRICING_TEXT))).toBeInTheDocument();
    timer.mockRestore();
  });

  it("names the flight the price is for, not one listed from less", async () => {
    const data = detail();
    data.trip.legs[0] = leg("l1", 0, "SFO", "MUC", "2027-09-18", null, [
      flight("KL606", "2027-09-18", "1700"),
      flight("UA194", "2027-09-18", "1820", { priced: true }),
    ]);
    await open(data);
    press(/Compare 2 ?, SFO/);
    expect(screen.getByTestId("compare-picker")).toHaveTextContent("Tracking the cheapest: United UA 194");
  });

  it("keeps a ticket's price on its row while it is checked again", async () => {
    await open(detail({}, { status: "pricing" }));
    expect(screen.getByTestId("itinerary")).toHaveTextContent("Round-trip flights$1,820");
  });

  it("says nothing is watched once the trip's dates have passed", async () => {
    await open(detail({ status: "expired" }));
    expect(screen.getByTestId("price-board")).toHaveTextContent(/^Ended/);
    expect(screen.getByTestId("price-board")).toHaveTextContent("Alert ended");
    expect(screen.getByTestId("trip-board")).toHaveTextContent("dates have passed");
    expect(screen.queryByRole("button", { name: "Refresh prices" })).not.toBeInTheDocument();
  });

  it.each([
    ["1820.74", "$3,670.74", "Just below $3,670.75 target"],
    ["1820.75", "$3,670.75", "At target"],
    ["1820.76", "$3,670.76", "Just above $3,670.75 target"],
    ["1822.00", "$3,672", "$1 above $3,670.75 target"],
  ])("shows the total to the cent only beside an alert it nearly equals: flights $%s", async (flights, shown, status) => {
    await open(
      detail(
        { alert: { threshold_type: "trip_total", threshold_value: "3670.75" }, current_flight_price: flights, total_price: String(Number(flights) + 1850) },
        { price: flights },
      ),
    );
    expect(total()).toBe(shown);
    expect(screen.getByTestId("price-board")).toHaveTextContent(status);
    expect(screen.getByTestId("itinerary")).toHaveTextContent(/Hotel\$1,850↑/);
    expect(screen.getByTestId("itinerary")).toHaveTextContent(shown.includes(".") ? `$${Number(flights).toLocaleString("en-US")}` : "$1,822");
  });

  it.each([
    ["flight_total", "1820.75", "Flights just below $1,820.75 target", "Round-trip flights$1,820.74", "Hotel$1,850"],
    ["hotel_total", "1850.50", "Hotel just below $1,850.50 target", "Round-trip flights$1,821", "Hotel$1,850.49"],
  ])("shows the side a %s alert watches to the cent, not the trip's total", async (type, value, status, flights, stay) => {
    await open(
      detail(
        { alert: { threshold_type: type, threshold_value: value }, current_flight_price: "1820.74", total_price: "3671.23" },
        { price: "1820.74" },
        [{ ...check("15", 1820.74, 1850.49), hotel_offers: [hotel("Hof", "1850.49", 4.7, "included")] }],
      ),
    );
    expect(total()).toBe("$3,671");
    expect(screen.getByTestId("price-board")).toHaveTextContent(status);
    const list = screen.getByTestId("itinerary");
    expect(list).toHaveTextContent(flights);
    expect(list).toHaveTextContent(stay);
    expect(list).not.toHaveTextContent(type === "hotel_total" ? "$1,820.74" : "$1,850.49");
    press(/target/);
    expect(screen.getByRole("dialog")).toHaveTextContent(`Currently $${type === "hotel_total" ? "1,850.49" : "1,820.74"}`);
  });

  it("shows one tracked side to the cent on the board and its row", async () => {
    await open(
      detail(
        { track_hotels: false, picked_hotel: null, alert: { threshold_type: "flight_total", threshold_value: "1820.75" }, current_flight_price: "1820.74", current_hotel_price: null, total_price: "1820.74" },
        { price: "1820.74" },
        [{ ...check("15", 1820.74, null), hotel_offers: [] }],
      ),
    );
    expect(total()).toBe("$1,820.74");
    expect(screen.getByTestId("itinerary")).toHaveTextContent("Round-trip flights$1,820.74");
  });

  it("leads a trip that began in Pinpoints back to its map, and no other", async () => {
    const link = () => screen.queryByRole("link", { name: "Return to Pinpoints" });
    await open();
    expect(link()).toBeNull();
    cleanup();
    const back = "https://pinpoints.ethanasm.me/?fly=BOS";
    keepWayBack("t1", back);
    await open();
    expect(link()).toHaveAttribute("href", back);
    cleanup();
    // Its first prices aren't in yet.
    await open(detail({ current_flight_price: null, current_hotel_price: null, total_price: null, last_refreshed: null }, {}, []));
    expect(link()).toHaveAttribute("href", back);
    forgetWaysBack();
  });

  it("says what an alert on one side is for", async () => {
    await open(detail({ alert: { threshold_type: "flight_total", threshold_value: "1700" } }));
    press(/target/);
    expect(screen.getByRole("dialog")).toHaveTextContent("Flights for your group.");
  });

  describe("comparing flights on the chart", () => {
    const named = (leg_id: string, key: string) => ({
      leg_id,
      key,
      label: key,
      departure_time: "2027-09-18T07:00:00",
      arrival_time: "2027-09-18T17:30:00",
      stops: 1,
      carriers: ["KL"],
    });
    const set = (id: string, slot: number, prices: Record<string, string>, back = "KL607") => ({
      id,
      slot,
      flights: [named("l1", "KL606"), named("l2", back)],
      prices,
    });
    const withSets = (...sets: unknown[]) => detail({ compared_flights: sets });
    const found = {
      legs: [
        { leg_id: "l1", flights: [named("l1", "KL606")] },
        { leg_id: "l2", flights: ["KL607", "KL609"].map((key) => named("l2", key)) },
      ],
      options: ["KL607", "KL609", "KL1", "KL2", "KL3", "KL4"].map((back, i) => ({
        keys: ["KL606", back],
        price: String(1640 + i),
        check_id: "15",
        priced_at: "2027-07-15T13:00:00Z",
        first_priced_at: "2027-07-12T13:00:00Z",
      })),
      more: false,
    };
    const rows = () => screen.getByTestId("compared-flights");
    beforeEach(() => calls.comparedOptions.mockResolvedValue(found));

    it("adds a set from the list, cheapest first, and narrows it by flight", async () => {
      await open();
      expect(screen.queryByTestId("compared-flights")).not.toBeInTheDocument();
      press("Add flights to the chart");
      const list = screen.getByTestId("add-flights");
      expect(list).toHaveTextContent("Loading flights…");
      await waitFor(() => expect(list).toHaveTextContent("KL 606 · KL 6077:00 AM out · 7:00 AM back$3,490"));
      expect(within(list).getAllByRole("listitem")).toHaveLength(5);
      press("Show all 6");
      expect(within(list).getAllByRole("listitem")).toHaveLength(6);

      await act(async () => {
        fireEvent.change(screen.getByLabelText("Back flight"), { target: { value: "KL609" } });
      });
      expect(calls.comparedOptions).toHaveBeenLastCalledWith("t1", { l2: "KL609" });
      calls.comparedOptions.mockResolvedValue({ ...found, options: [] });
      await act(async () => {
        fireEvent.change(screen.getByLabelText("Out flight"), { target: { value: "KL606" } });
      });
      expect(list).toHaveTextContent("No price found for these together.");
      calls.comparedOptions.mockResolvedValue(found);
      await act(async () => press("Show all flights"));

      calls.addCompared.mockResolvedValue(withSets(set("s1", 0, { 15: "1640", 12: "1700" })));
      await act(async () => press(/KL\s606 · KL\s607/, list));
      expect(calls.addCompared).toHaveBeenCalledWith("t1", [{ leg_id: "l1", key: "KL606" }, { leg_id: "l2", key: "KL607" }]);
      expect(rows()).toHaveTextContent("Prices on Jul 15UA 194 · UA 195Tracked · United$3,670AKL 606 · KL 607KLM$3,490$180 less");
      expect(within(list).getByRole("button", { name: /KL\s606 · KL\s607/ })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByTestId("price-board")).toHaveTextContent("Tracked low $3,610");

      press("Done");
      expect(screen.getByRole("button", { name: "Add more flights" })).toHaveFocus();
    });

    it("reads every line's price for the day pointed at", async () => {
      await open(withSets(set("s1", 0, { 15: "1640" })));
      expect(rows()).toHaveTextContent("KLM · since Jul 15");
      const slider = screen.getByLabelText("Price history, last 30 days");
      expect(slider).toHaveAttribute("aria-valuetext", "Jul 15, tracked $3,670, A $3,490");
      fireEvent.change(slider, { target: { value: "0" } });
      expect(screen.getByTestId("reading")).toHaveTextContent("Jul 12");
      expect(rows()).toHaveTextContent("Prices on Jul 12UA 194 · UA 195Tracked · United$3,610AKL 606 · KL 607KLM · since Jul 15No price");
      fireEvent.blur(slider);
      expect(rows()).toHaveTextContent("Prices on Jul 15");

      point(chart(), "pointermove", 10, "mouse");
      expect(rows()).toHaveTextContent("Prices on Jul 12");
      point(chart(), "pointerout", 10, "mouse");
      fireEvent.focus(slider);
      expect(screen.getByTestId("reading")).toHaveTextContent("Jul 15");
    });

    it("opens a row, and tracks its flights instead", async () => {
      await open(withSets(set("s1", 0, { 15: "1640", 12: "1700" })));
      press(/^A?\s*KL\s606/, rows());
      expect(rows()).toHaveTextContent("Out 7:00 AM to 5:30 PM · 1 stop");
      expect(rows()).toHaveTextContent("Lowest $3,450 on Jul 12");
      calls.trackCompared.mockResolvedValue(detail({}, { status: "pricing" }));
      await act(async () => press("Track these instead"));
      expect(calls.trackCompared).toHaveBeenCalledWith("t1", "s1");
    });

    it("removes one, holds at three and says why a change failed", async () => {
      const three = [set("s1", 0, { 15: "1640" }), set("s2", 1, { 15: "1650" }, "KL609"), set("s3", 2, { 15: "1660" }, "KL1")];
      await open(withSets(...three));
      expect(screen.getByTestId("price-board")).toHaveTextContent("Remove one to add another.");
      calls.removeCompared.mockRejectedValue(new ApiError(500, "no", "Try later"));
      await act(async () => press("Remove KL 606 · KL 607 from the chart"));
      expect(toast.error).toHaveBeenCalledWith("Try later");
      expect(within(rows()).getAllByRole("listitem")).toHaveLength(4);
      calls.removeCompared.mockResolvedValue(withSets(...three.slice(1)));
      await act(async () => press("Remove KL 606 · KL 607 from the chart"));
      expect(calls.removeCompared).toHaveBeenLastCalledWith("t1", "s1");
      expect(within(rows()).getAllByRole("listitem")).toHaveLength(3);
      expect(screen.getByRole("button", { name: "Add more flights" })).toHaveFocus();
    });

    it("blocks a fourth in the list", async () => {
      await open(withSets(set("s1", 0, {}), set("s2", 1, {}, "KL609")));
      await act(async () => press("Add more flights"));
      calls.addCompared.mockResolvedValue(withSets(set("s1", 0, {}), set("s2", 1, {}, "KL609"), set("s3", 2, {}, "KL1")));
      const list = screen.getByTestId("add-flights");
      await act(async () => press(/KL\s606 · KL\s1/, list));
      expect(list).toHaveTextContent("Three at most. Remove one to add another.");
      press(/KL\s606 · KL\s2/, list);
      expect(calls.addCompared).toHaveBeenCalledTimes(1);
      calls.removeCompared.mockResolvedValue(withSets(set("s1", 0, {}), set("s2", 1, {}, "KL609")));
      await act(async () => press(/KL\s606 · KL\s1/, list));
      expect(calls.removeCompared).toHaveBeenCalledWith("t1", "s3");
    });

    it("says when there is nothing to add, and tries a failed list again", async () => {
      calls.comparedOptions.mockRejectedValueOnce(new Error("down"));
      await open();
      await act(async () => press("Add flights to the chart"));
      expect(screen.getByTestId("add-flights")).toHaveTextContent("Couldn't load the flights.");
      calls.comparedOptions.mockResolvedValue({ legs: [], options: [] });
      await act(async () => press("Try again"));
      expect(screen.getByTestId("add-flights")).toHaveTextContent("No other prices yet.");
    });
  });
});
