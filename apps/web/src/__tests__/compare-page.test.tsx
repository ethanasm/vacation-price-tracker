import { keepWayBack, wayBackFrom } from "@/lib/way-back";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import NearbyDatesPage from "@/app/trips/[tripId]/nearby/page";
import BestWeekPage from "@/app/trips/compare/page";
import { DepartureCalendar } from "@/components/compare/calendar";
import { CompareGate } from "@/components/compare/compare-gate";
import { type ComparisonSearch, POLL_MS } from "@/lib/compare";
import { logClientEvent } from "@/lib/telemetry";

const push = jest.fn();
const notFound = jest.fn(() => {
  throw new Error("NOT_FOUND");
});
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  notFound: () => notFound(),
}));
const mockFeatures = { compareWeeks: true, ready: true };
jest.mock("@/context/FeaturesContext", () => ({
  useFeatures: () => mockFeatures,
}));
jest.mock("@/components/ui/theme-toggle", () => ({ ThemeToggle: () => null }));
jest.mock("@/components/chat/chat-panel-with-forms", () => ({
  ChatPanelWithForms: () => null,
}));
jest.mock("@/lib/chat-provider", () => ({
  ChatProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@/lib/telemetry", () => ({
  ...jest.requireActual("@/lib/telemetry"),
  logClientEvent: jest.fn(),
}));

const calls = {
  newest: jest.fn(),
  get: jest.fn(),
  nearby: jest.fn(),
  cost: jest.fn(),
  start: jest.fn(),
  track: jest.fn(),
  list: jest.fn(),
  updateStatus: jest.fn(),
};
jest.mock("@/lib/api", () => {
  const actual = jest.requireActual("@/lib/api");
  const pass =
    (name: string) =>
    (...args: unknown[]) =>
      (calls as unknown as Record<string, jest.Mock>)[name](...args);
  return {
    ...actual,
    api: {
      ...actual.api,
      comparisons: {
        newest: pass("newest"),
        get: pass("get"),
        nearby: pass("nearby"),
        cost: pass("cost"),
        start: pass("start"),
        track: pass("track"),
      },
      trips: {
        ...actual.api.trips,
        list: pass("list"),
        updateStatus: pass("updateStatus"),
      },
    },
  };
});
const { ApiError } = jest.requireActual("@/lib/api");

const SEARCH = {
  origin: "SFO",
  destination: "MUC",
  first_day: "2027-09-11",
  last_day: "2027-09-14",
  nights: 8,
  adults: 2,
  flight_prefs: {
    airlines: [],
    stops_mode: "any",
    cabin: "economy",
    include_basic_fares: false,
    include_agency_fares: false,
  },
  hotel: {
    city: "Munich",
    token: "t",
    name: "Hof",
    rooms: 1,
    adults_per_room: 2,
    min_stars: null,
  },
};
const back = (day: string) => `2027-09-${Number(day.slice(8)) + 8}`;
const week = (depart: string, total: string | null, status = "verified") => ({
  depart,
  back: back(depart),
  status,
  flights: "1390",
  total,
  legs: [{ label: "UA194", stops: 0 }],
  fare: {
    seller: "United",
    name: "Economy",
    seat: "free",
    sold_by_airline: true,
  },
  hotel: {
    token: "t",
    name: "Hof",
    check_in: back(depart),
    check_out: back(depart),
    nights: 7,
    rooms: 1,
    seller: "Booking",
    total: "1850",
  },
  checked_at: "2027-01-01T12:00:00Z",
});
const made = (
  over: Record<string, unknown> = {},
  weeks = [week("2027-09-12", "3240"), week("2027-09-14", "3300")],
) => ({
  id: "c1",
  status: "done",
  search: SEARCH,
  result: {
    days: ["11", "12", "13", "14"].map((day, i) => ({
      depart: `2027-09-${day}`,
      back: back(`2027-09-${day}`),
      total: String(3100 + i * 300),
      status: "estimated",
    })),
    weeks,
    stopped: null,
  },
  trips: {},
  comparisons: { used: 1, left: 1, resets_at: "2027-04-01T12:00:00Z" },
  ...over,
});
const START = {
  trip_id: "t1",
  name: "Munich",
  depart: "2027-09-13",
  back: "2027-09-21",
  search: SEARCH,
  tracked: { total: "3670", nights: 7, checked_at: "2027-03-01T13:00:00Z" },
};
const COST = {
  days: 4,
  repeat: null,
  blocked: null,
  comparisons: { used: 0, left: 2, resets_at: "2027-04-01T12:00:00Z" },
};

const open = async (tripId?: string) => {
  await act(async () => {
    render(<CompareGate tripId={tripId} />);
  });
};
const card = () => screen.getByTestId("week-card");
const press = (name: string | RegExp, where: HTMLElement = document.body) =>
  act(async () => {
    fireEvent.click(within(where).getByRole("button", { name }));
  });

afterEach(() => jest.useRealTimers());
beforeEach(() => {
  jest.useFakeTimers({
    now: new Date("2027-03-01T12:00:00"),
    advanceTimers: true,
  });
  jest.clearAllMocks();
  sessionStorage.clear();
  Object.assign(mockFeatures, { compareWeeks: true, ready: true });
  calls.newest.mockResolvedValue(made());
  calls.nearby.mockResolvedValue(START);
  calls.cost.mockResolvedValue(COST);
  calls.list.mockResolvedValue({
    data: [
      {
        id: "t9",
        name: "Rome",
        depart_date: "2027-05-01",
        return_date: "2027-05-08",
      },
    ],
  });
  calls.updateStatus.mockResolvedValue(undefined);
});

describe("the Best Week Finder", () => {
  it("doesn't exist while the switch is off, and asks for nothing", async () => {
    mockFeatures.compareWeeks = false;
    jest.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<CompareGate />)).toThrow("NOT_FOUND");
    expect(calls.newest).not.toHaveBeenCalled();
  });

  it("opens on the last comparison, its cheapest verified dates first", async () => {
    await open();
    expect(card()).toHaveTextContent("Sep 12–20");
    expect(card()).toHaveTextContent("Verified$3,240");
    expect(card()).toHaveTextContent("Round trip$1,390");
    expect(screen.getByTestId("top-options")).toHaveTextContent(
      "2 verifiedSep 12–20Lowest$3,240Sep 14–22$3,300",
    );
    expect(
      screen.getByText("1 comparison left · Resets Apr 1, 2027"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/tracked price/)).toBeNull();
  });

  it("offers no tracking from an estimate, only the way back to verified dates", async () => {
    await open();
    await press("Sep 11, Estimate, $3,100, lower estimate");
    expect(card()).toHaveTextContent("Only verified dates can be tracked.");
    expect(within(card()).queryByRole("button", { name: /^Track/ })).toBeNull();
    await press("Back to best verified dates");
    expect(card()).toHaveTextContent("Sep 12–20");
  });

  it("saves the shown dates as a trip and opens it", async () => {
    calls.track.mockResolvedValue({ trip_id: "t7", created: true });
    await open();
    keepWayBack("c1", "https://pinpoints.ethanasm.me/?fly=BOS");
    await press("Track Sep 12–20");
    expect(wayBackFrom("t7")).toBe("https://pinpoints.ethanasm.me/?fly=BOS");
    expect(calls.track).toHaveBeenCalledWith(
      "c1",
      expect.objectContaining({
        depart: "2027-09-12",
        name: "Munich · Sep 12–20",
      }),
    );
    expect(push).toHaveBeenCalledWith("/trips/t7");
  });

  it("links to dates already saved", async () => {
    calls.newest.mockResolvedValue(made({ trips: { "2027-09-12": "t7" } }));
    await open();
    expect(
      within(card()).getByRole("link", { name: /View saved trip/ }),
    ).toHaveAttribute("href", "/trips/t7");
  });

  it("makes room in a full plan without losing the comparison", async () => {
    calls.track
      .mockRejectedValueOnce(
        new ApiError(
          409,
          "Full",
          "You can track up to 3 trips at once.",
          undefined,
          { pausingHelps: true },
        ),
      )
      .mockResolvedValueOnce({ trip_id: "t7", created: true });
    await open();
    await press("Track Sep 12–20");
    const sheet = await screen.findByRole("dialog", {
      name: "Make room for this trip",
    });
    expect(sheet).toHaveTextContent("You can track up to 3 trips at once.");
    await press(/Rome/, sheet);
    expect(calls.updateStatus).toHaveBeenCalledWith("t9", "paused");
    await waitFor(() => expect(push).toHaveBeenCalledWith("/trips/t7"));
  });

  it("closes each sheet and leaves the comparison as it was", async () => {
    calls.track.mockRejectedValue(
      new ApiError(409, "Full", "Full.", undefined, { pausingHelps: true }),
    );
    await open();
    for (const name of [
      "Edit search",
      "Price details",
      "How it works",
      "Track Sep 12–20",
    ]) {
      await press(name);
      await press("Close", await screen.findByRole("dialog"));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    expect(card()).toHaveTextContent("Sep 12–20");
    expect(push).not.toHaveBeenCalled();
  });

  it("says why other dates couldn't be saved", async () => {
    calls.track.mockRejectedValue(
      new ApiError(
        404,
        "Gone",
        "This comparison isn't here any more. Compare the dates again.",
      ),
    );
    await open();
    await press("Track Sep 12–20");
    expect(screen.getByRole("alert")).toHaveTextContent("isn't here any more");
    expect(logClientEvent).toHaveBeenCalledWith(
      "compare.track.failed",
      expect.objectContaining({ level: "warn", context: { status: 404 } }),
    );
    expect(
      screen.getByRole("button", { name: "Track Sep 12–20" }),
    ).toBeEnabled();
  });

  it("shows what a price is made of, and how comparisons are counted", async () => {
    await open();
    await press("Price details");
    const details = screen.getByRole("dialog", { name: "Price details" });
    expect(details).toHaveTextContent(
      "Direct from United, Economy · Seat selection included",
    );
    expect(details).toHaveTextContent("Sold by Booking");
    await press("Done", details);
    await press("How it works");
    expect(
      screen.getByRole("dialog", { name: "Comparisons" }),
    ).toHaveTextContent("counts only if at least one date is verified");
  });

  it("says what a search uses before anything starts", async () => {
    calls.start.mockResolvedValue(
      made({ id: "c2", status: "running" }, [
        week("2027-09-12", null, "checking"),
      ]),
    );
    keepWayBack("c1", "https://pinpoints.ethanasm.me/?fly=BOS");
    await open();
    await press("Edit search");
    await waitFor(() =>
      expect(screen.getByTestId("compare-cost")).toHaveTextContent(
        "4 departures · Uses 1 comparison2 comparisons left",
      ),
    );
    expect(calls.start).not.toHaveBeenCalled();
    await press("Compare dates");
    expect(calls.start).toHaveBeenCalledWith(
      expect.objectContaining({ first_day: "2027-09-11", hotel: SEARCH.hotel }),
    );
    expect(card()).toHaveTextContent("Checking…");
    expect(screen.getByTestId("top-options")).toHaveTextContent(
      "Checking options",
    );
    expect(wayBackFrom("c2")).toBe("https://pinpoints.ethanasm.me/?fly=BOS");
  });

  it("is no longer the trip from Pinpoints once it goes somewhere else", async () => {
    calls.start.mockResolvedValue(made({ id: "c3", search: { ...SEARCH, destination: "LIS" } }));
    keepWayBack("c1", "https://pinpoints.ethanasm.me/?fly=BOS");
    await open();
    await press("Edit search");
    await waitFor(() => expect(screen.getByRole("button", { name: "Compare dates" })).toBeEnabled());
    await press("Compare dates");
    expect(calls.start).toHaveBeenCalled();
    expect(wayBackFrom("c3")).toBeNull();
  });

  it("can't start a search that is refused or not filled in", async () => {
    calls.cost.mockResolvedValue({
      ...COST,
      blocked: "You've used all the date comparisons in your plan for now.",
    });
    await open();
    await press("Edit search");
    await waitFor(() =>
      expect(screen.getByTestId("compare-cost")).toHaveTextContent(
        "You've used all",
      ),
    );
    expect(
      screen.getByRole("button", { name: "Compare dates" }),
    ).toBeDisabled();
    const asked = calls.cost.mock.calls.length;
    await press("Check again");
    await waitFor(() => expect(calls.cost).toHaveBeenCalledTimes(asked + 1));
    fireEvent.change(screen.getByLabelText("Nights away"), {
      target: { value: "2" },
    });
    expect(screen.getByTestId("compare-cost")).toHaveTextContent(
      "Choose 3–14 nights away.",
    );
  });

  it("sends every choice in the form, and keeps the days when dates turn exact", async () => {
    calls.start.mockRejectedValue(
      new ApiError(409, "Busy", "You're already comparing dates."),
    );
    await open();
    await press("Edit search");
    const change = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    change("Last departure", "2027-09-20");
    change("Nights away", "9");
    change("Adults", "3");
    change("Hotel", "sample");
    change("Hotel city", "Dachau");
    change("Rooms", "2");
    change("Cabin", "business");
    change("Stops", "nonstop");
    fireEvent.click(screen.getByLabelText("Include basic fares"));
    fireEvent.click(screen.getByLabelText("Include travel agencies"));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Compare dates" }),
      ).toBeEnabled(),
    );
    await press("Compare dates");
    expect(calls.start).toHaveBeenCalledWith(
      expect.objectContaining({
        last_day: "2027-09-20",
        nights: 9,
        adults: 3,
        // No name or token: it is a sample of the city's hotels now.
        hotel: { city: "Dachau", rooms: 2, adults_per_room: 2 },
        flight_prefs: expect.objectContaining({
          cabin: "business",
          stops_mode: "nonstop",
          include_basic_fares: true,
          include_agency_fares: true,
        }),
      }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("already comparing");
    await press("Exact dates");
    expect(screen.getByLabelText("Depart")).toHaveValue("2027-09-11");
    expect(screen.getByLabelText("Return")).toHaveValue("2027-09-20");
    change("Hotel", "off");
    expect(screen.queryByLabelText("Rooms")).toBeNull();
  });

  it("leaves a named hotel behind when the city changes", async () => {
    await open();
    await press("Edit search");
    expect(screen.getByLabelText("Hotel")).toHaveDisplayValue("Hof");
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "VIE" } });
    fireEvent.blur(screen.getByLabelText("To"));
    await waitFor(() =>
      expect(screen.getByLabelText("Hotel")).toHaveDisplayValue(
        "Sample up to 3 hotels",
      ),
    );
  });

  it("offers another try when what a search uses can't be read", async () => {
    calls.cost.mockRejectedValueOnce(new TypeError("down"));
    await open();
    await press("Edit search");
    await waitFor(() =>
      expect(screen.getByTestId("compare-cost")).toHaveTextContent(
        "Check your connection",
      ),
    );
    await press("Try again");
    await waitFor(() =>
      expect(screen.getByTestId("compare-cost")).toHaveTextContent(
        "Uses 1 comparison",
      ),
    );
  });

  it("turns the calendar a month at a time, and back to the picked day's month", async () => {
    const two = made();
    two.result.days.push({
      depart: "2027-10-02",
      back: "2027-10-10",
      total: "3000",
      status: "estimated",
    });
    calls.newest.mockResolvedValue(two);
    await open();
    await press("Departure calendar");
    expect(
      screen.getByRole("button", { name: "Departure calendar" }),
    ).toHaveAttribute("aria-expanded", "true");
    await press("Next month");
    expect(screen.getByText("October 2027")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next month" })).toBeDisabled();
    await press("Previous month");
    expect(screen.getByText("September 2027")).toBeInTheDocument();
  });

  it("shows a trip's airlines and stars, and lets go of them", async () => {
    calls.newest.mockResolvedValue(
      made({
        search: {
          ...SEARCH,
          flight_prefs: { ...SEARCH.flight_prefs, airlines: ["UA"] },
          hotel: { city: "Munich", rooms: 1, adults_per_room: 2, min_stars: 5 },
        },
      }),
    );
    await open();
    await press("Edit search");
    expect(
      screen.getByText("Flight preferences · Economy · Only United"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Hotel stars")).toHaveDisplayValue(
      "5★ or higher",
    );
    for (const label of ["Airlines", "Hotel stars"])
      fireEvent.change(screen.getByLabelText(label), {
        target: { value: "any" },
      });
    await waitFor(() =>
      expect(calls.cost).toHaveBeenLastCalledWith(
        expect.objectContaining({
          flight_prefs: expect.objectContaining({ airlines: [] }),
          hotel: { city: "Munich", rooms: 1, adults_per_room: 2 },
        }),
      ),
    );
  });

  it("keeps the focus on a working arrow at the first and last month", async () => {
    const three = made();
    for (const depart of ["2027-10-02", "2027-11-02"])
      three.result.days.push({
        depart,
        back: depart.replace("-02", "-10"),
        total: "3000",
        status: "estimated",
      });
    calls.newest.mockResolvedValue(three);
    await open();
    await press("Departure calendar");
    const arrow = (name: string) => screen.getByRole("button", { name });
    arrow("Next month").focus();
    await press("Next month");
    expect(arrow("Next month")).toHaveFocus();
    await press("Next month");
    expect(arrow("Next month")).toBeDisabled();
    expect(arrow("Previous month")).toHaveFocus();
    await press("Previous month");
    await press("Previous month");
    expect(arrow("Next month")).toHaveFocus();
    // A press that never had the focus, as in Safari, doesn't take it.
    act(() => arrow("Next month").blur());
    await press("Next month");
    await press("Next month");
    expect(document.body).toHaveFocus();
    // A held key turns one month only.
    expect(
      fireEvent.keyDown(arrow("Previous month"), {
        key: "Enter",
        repeat: true,
      }),
    ).toBe(false);
    expect(fireEvent.keyDown(arrow("Previous month"), { key: "Enter" })).toBe(
      true,
    );
  });

  it("keeps the focus when new prices move the pick to the last month", () => {
    const { search } = made();
    const days = ["2027-09-10", "2027-10-02"].map((depart) => ({
      depart,
      back: depart,
      total: 3000,
      state: "estimate" as const,
      week: null,
    }));
    const calendar = (selected: string) => (
      <DepartureCalendar
        days={days}
        search={search as ComparisonSearch}
        selected={selected}
        onPick={jest.fn()}
      />
    );
    const { rerender } = render(calendar("2027-09-10"));
    screen.getByRole("button", { name: "Next month" }).focus();
    rerender(calendar("2027-10-02"));
    expect(
      screen.getByRole("button", { name: "Previous month" }),
    ).toHaveFocus();
  });

  it("scrolls the days, not the page, until a day reached by keyboard or picked shows whole", async () => {
    await open();
    await press("Departure calendar");
    const day = screen.getByRole("button", { name: /^Sep 11, Estimate/ });
    const days = day.closest(".scroller") as HTMLElement;
    const box = (left: number, right: number) => () =>
      ({ left, right }) as DOMRect;
    days.getBoundingClientRect = box(12, 308);
    days.scrollLeft = 0;
    day.getBoundingClientRect = box(304, 348);
    const visible = jest.spyOn(day, "matches").mockReturnValue(false);
    fireEvent.focus(day);
    expect(days.scrollLeft).toBe(0);
    visible.mockReturnValue(true);
    fireEvent.focus(day);
    expect(days.scrollLeft).toBe(46);
    day.getBoundingClientRect = box(-10, 34);
    await act(async () => fireEvent.click(day));
    expect(days.scrollLeft).toBe(18);
  });

  it("starts with the question when there is no comparison", async () => {
    calls.newest.mockResolvedValue(null);
    await open();
    expect(
      screen.getByRole("dialog", { name: "Find your best week" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("compare-cost")).toHaveTextContent(
      "Choose both airports.",
    );
    expect(calls.cost).not.toHaveBeenCalled();
  });

  it("offers another try when the page can't load", async () => {
    calls.newest.mockRejectedValueOnce(new TypeError("down"));
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Check your connection",
    );
    expect(logClientEvent).toHaveBeenCalledWith(
      "compare.load.failed",
      expect.objectContaining({ level: "warn" }),
    );
    await press("Try again");
    expect(card()).toHaveTextContent("Sep 12–20");
  });
});

describe("while it runs", () => {
  const wait = (ms: number) =>
    act(async () => void (await jest.advanceTimersByTimeAsync(ms)));

  it("catches up by itself, keeps the dates picked, and says when it is done", async () => {
    calls.newest.mockResolvedValue(
      made({ status: "running" }, [week("2027-09-12", null, "checking")]),
    );
    calls.get
      .mockRejectedValueOnce(new Error("x"))
      .mockRejectedValueOnce(new Error("x"))
      .mockResolvedValue(made());
    await open();
    await press("Sep 13, Estimate, $3,700");
    await wait(POLL_MS * 3);
    expect(screen.getByText(/Can't get the latest prices/)).toBeInTheDocument();
    await wait(POLL_MS * 4);
    expect(screen.queryByText(/Can't get the latest prices/)).toBeNull();
    expect(screen.getByText("2 options verified.")).toBeInTheDocument();
    expect(card()).toHaveTextContent("Sep 13–21");
    const asked = calls.get.mock.calls.length;
    await wait(POLL_MS * 10);
    expect(calls.get).toHaveBeenCalledTimes(asked);
  });

  it("goes on asking when the same comparison is opened again during a question", async () => {
    const going = made({ status: "running" }, [
      week("2027-09-12", null, "checking"),
    ]);
    calls.newest.mockResolvedValue(going);
    calls.cost.mockResolvedValue({ ...COST, repeat: "c1" });
    let answer: (value: unknown) => void = () => {};
    calls.get.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await open();
    await wait(POLL_MS);
    await press("Edit search");
    await wait(300);
    calls.get.mockResolvedValueOnce(going).mockResolvedValue(made());
    await press("View recent results");
    expect(calls.start).not.toHaveBeenCalled();
    await act(async () => answer(made({}, [])));
    expect(screen.getByTestId("week-card")).toHaveTextContent("Checking…");
    await wait(POLL_MS * 2);
    expect(card()).toHaveTextContent("Verified$3,240");
  });

  it("says so when its day ends while it is watched", async () => {
    calls.newest.mockResolvedValue(
      made({ status: "running" }, [week("2027-09-12", null, "checking")]),
    );
    calls.get.mockRejectedValue(
      new ApiError(404, "Gone", "This comparison isn't here any more."),
    );
    await open();
    await wait(POLL_MS * 2);
    expect(screen.getByRole("alert")).toHaveTextContent("isn't here any more");
  });
});

describe("Nearby dates", () => {
  it("has its own address, and so has the Best Week Finder", async () => {
    await act(async () => {
      render(
        await NearbyDatesPage({ params: Promise.resolve({ tripId: "t1" }) }),
      );
    });
    expect(calls.nearby).toHaveBeenCalledWith("t1");
    cleanup();
    calls.nearby.mockClear();
    await act(async () => {
      render(<BestWeekPage />);
    });
    expect(calls.nearby).not.toHaveBeenCalled();
    expect(card()).toBeInTheDocument();
  });

  it("compares with the trip's own price and leaves its days alone", async () => {
    await open("t1");
    expect(screen.getByRole("link", { name: "Original trip" })).toHaveAttribute(
      "href",
      "/trips/t1",
    );
    expect(screen.getByText(/\$3,670 tracked/)).toBeInTheDocument();
    expect(card()).toHaveTextContent("$430 less than your tracked price");
    await press(/^Sep 13, Original, \$3,670/);
    expect(card()).toHaveTextContent("Your original dates stay tracked.");
    expect(within(card()).queryByRole("button")).toBeNull();
  });

  it("asks before spending when the last comparison was of something else", async () => {
    calls.newest.mockResolvedValue(made({ search: { ...SEARCH, adults: 1 } }));
    calls.start.mockResolvedValue(made({ id: "near" }));
    keepWayBack("t1", "https://pinpoints.ethanasm.me/?fly=BOS");
    await open("t1");
    const sheet = screen.getByRole("dialog", { name: "Compare nearby dates" });
    expect(sheet).toHaveTextContent(
      "Keep your 8-night trip, travelers and hotel.",
    );
    await waitFor(() => expect(sheet).toHaveTextContent("Uses 1 comparison"));
    fireEvent.change(screen.getByLabelText("Last departure"), {
      target: { value: "2027-09-13" },
    });
    await waitFor(() =>
      expect(calls.cost).toHaveBeenLastCalledWith({
        ...SEARCH,
        last_day: "2027-09-13",
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Compare dates" }),
      ).toBeEnabled(),
    );
    await press("Compare dates");
    expect(calls.start).toHaveBeenCalledWith({
      ...SEARCH,
      last_day: "2027-09-13",
    });
    expect(card()).toBeInTheDocument();
    expect(wayBackFrom("near")).toBe("https://pinpoints.ethanasm.me/?fly=BOS");
  });

  it("says why a trip can't be compared", async () => {
    calls.nearby.mockRejectedValue(
      new ApiError(422, "No", "Only round trips can be compared."),
    );
    await open("t1");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Only round trips can be compared.",
    );
    expect(
      screen.queryByRole("dialog", { name: "Compare nearby dates" }),
    ).toBeNull();
  });
});
