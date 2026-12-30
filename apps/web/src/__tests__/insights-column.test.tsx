import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InsightsColumn } from "@/components/insights/insights-column";
import { INSIGHTS_REFETCH_DEBOUNCE_MS } from "@/hooks/use-insights";
import { api, ApiError, type InsightsSummary, type SideInsight, type TripInsight } from "@/lib/api";
import { logClientEvent } from "@/lib/telemetry";

jest.mock("@/lib/api", () => ({
  api: { insights: { get: jest.fn(), summary: jest.fn() } },
  ApiError: class ApiError extends Error {
    status: number;
    detail: string;
    constructor(status: number, message: string, detail?: string) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.detail = detail ?? message;
    }
  },
}));

jest.mock("@/lib/telemetry", () => ({
  logClientEvent: jest.fn(),
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

const mockGet = api.insights.get as jest.Mock;
const mockSummary = api.insights.summary as jest.Mock;
const mockLog = logClientEvent as jest.Mock;

// Decimals arrive as strings; the card renders the API's own copy, never reformats them.
function side(overrides: Partial<SideInsight> = {}): SideInsight {
  return {
    kind: "flight",
    picked: false,
    action: "buy_now",
    chip: "Buy now",
    line: "Lowest in 21 days",
    detail: "Falling since Tue · Route fares low · usually $480–$720 · via Google",
    current: "412.00",
    low: "412.00",
    high: "655.50",
    paid: null,
    low_on: "2026-12-10",
    counted_days: 21,
    days_tracked: 21,
    trend: "down",
    trend_since: "2026-12-08",
    stale: false,
    last_priced_at: "2026-12-10T06:00:00Z",
    points: [
      { day: "2026-12-08", price: 655.5 },
      { day: "2026-12-09", price: 530 },
      { day: "2026-12-10", price: 412 },
    ],
    spark_label: "Cheapest flights, last 3 days: low $412, high $655.50, now $412",
    route: { price_level: "low", typical_low: 480, typical_high: 720 },
    ...overrides,
  };
}

function trip(overrides: Partial<TripInsight> = {}): TripInsight {
  return {
    trip_id: "t1",
    name: "Maui",
    origin_airport: "SFO",
    destination_code: "OGG",
    depart_date: "2027-02-14",
    return_date: "2027-02-21",
    all_booked: false,
    cheapest_now: "1900.00",
    paid_total: null,
    headline: "Cheapest now $1,900",
    flights: side(),
    hotels: side({
      kind: "hotel",
      action: "wait",
      chip: "Wait",
      line: "$120 above the Dec 3 low of $1,368",
      detail: "Rising since Dec 1",
      current: "1488.00",
      low: "1368.00",
      points: [
        { day: "2026-12-09", price: 1368 },
        { day: "2026-12-10", price: 1488 },
      ],
      spark_label: "Cheapest hotel, last 2 days: low $1,368, high $1,488, now $1,488",
      route: null,
    }),
    ...overrides,
  };
}

const cards = (trips: TripInsight[]) => ({ data: { trips, generated_at: "2026-12-11T06:00:00Z" }, meta: null });
const summaryOf = (data: Partial<InsightsSummary> = {}) => ({
  data: {
    text: "Maui flights are at their lowest in 21 days.",
    source: "ai" as const,
    generated_at: "2026-12-11T06:00:00Z",
    ...data,
  },
  meta: null,
});

/** A promise the test resolves or rejects when it wants. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => {});
  mockGet.mockResolvedValue(cards([trip()]));
  mockSummary.mockResolvedValue(summaryOf());
});

afterEach(() => {
  jest.useRealTimers();
  (console.error as jest.Mock).mockRestore();
});

describe("InsightsColumn", () => {
  it("shows only the cards of trips still in the list", async () => {
    mockGet.mockResolvedValue(cards([trip(), trip({ trip_id: "t2", name: "Tokyo" })]));
    render(<InsightsColumn version={0} listState="ready" tripIds={["t2"]} />);

    expect(await screen.findByTestId("insight-card-t2")).toBeInTheDocument();
    expect(screen.queryByTestId("insight-card-t1")).not.toBeInTheDocument();
  });

  it("shows every card while the trip list is still loading", async () => {
    render(<InsightsColumn version={0} listState="loading" tripIds={[]} />);

    expect(await screen.findByTestId("insight-card-t1")).toBeInTheDocument();
  });

  it("shows skeletons while the cards load, with the heading", () => {
    mockGet.mockReturnValue(new Promise(() => {}));
    render(<InsightsColumn version={0} listState="loading" />);

    const column = screen.getByTestId("insights");
    expect(within(column).getByRole("heading", { name: "Insights" })).toBeInTheDocument();
    expect(screen.getByTestId("insights-summary")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByTestId("insight-card-t1")).not.toBeInTheDocument();
    expect(mockSummary).not.toHaveBeenCalled();
  });

  it("renders the cards before the summary arrives, the summary as a skeleton", async () => {
    const pending = deferred<ReturnType<typeof summaryOf>>();
    mockSummary.mockReturnValue(pending.promise);
    render(<InsightsColumn version={0} listState="ready" />);

    expect(await screen.findByTestId("insight-card-t1")).toBeInTheDocument();
    expect(screen.getByTestId("insights-summary")).toHaveAttribute("aria-busy", "true");

    await act(async () => pending.resolve(summaryOf()));
    expect(screen.getByTestId("insights-summary")).toHaveAttribute("aria-busy", "false");
    expect(screen.getByText("Maui flights are at their lowest in 21 days.")).toBeInTheDocument();
  });

  it.each([
    ["ai", "AI summary"],
    ["fallback", "Summary"],
  ] as const)("labels a %s summary %s", async (source, kicker) => {
    mockSummary.mockResolvedValue(summaryOf({ source, text: "Good prices now: Maui flights." }));
    render(<InsightsColumn version={0} listState="ready" />);

    const block = await screen.findByText("Good prices now: Maui flights.");
    expect(within(screen.getByTestId("insights-summary")).getByText(kicker)).toBeInTheDocument();
    expect(block).toBeInTheDocument();
  });

  it("hides only the summary when its request fails", async () => {
    mockSummary.mockRejectedValue(new ApiError(500, "boom"));
    render(<InsightsColumn version={0} listState="ready" />);

    await screen.findByTestId("insight-card-t1");
    await waitFor(() => expect(screen.queryByTestId("insights-summary")).not.toBeInTheDocument());
    expect(screen.queryByText("Couldn't load insights.")).not.toBeInTheDocument();
    expect(mockLog).not.toHaveBeenCalled();
  });

  it("renders a card: header, a row per side with chip, line, detail and sparkline, linking to the trip", async () => {
    render(<InsightsColumn version={0} listState="ready" />);
    const card = await screen.findByTestId("insight-card-t1");

    expect(within(card).getByRole("heading", { name: "Maui" })).toBeInTheDocument();
    expect(within(card).getByText("Feb 14 – Feb 21")).toBeInTheDocument();
    expect(within(card).getByText("Cheapest now $1,900")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "Maui" })).toHaveAttribute("href", "/trips/t1");

    const flights = screen.getByTestId("insight-side-flight-t1");
    expect(within(flights).getByText("Cheapest flights")).toBeInTheDocument();
    expect(within(flights).getByText("Buy now")).toBeInTheDocument();
    expect(within(flights).getByText("Lowest in 21 days")).toBeInTheDocument();
    expect(
      within(flights).getByText("Falling since Tue · Route fares low · usually $480–$720 · via Google")
    ).toBeInTheDocument();
    const spark = screen.getByTestId("insight-sparkline-flight-t1");
    expect(spark).toHaveAttribute("role", "img");
    expect(spark).toHaveAccessibleName("Cheapest flights, last 3 days: low $412, high $655.50, now $412");

    const hotel = screen.getByTestId("insight-side-hotel-t1");
    expect(within(hotel).getByText("Cheapest hotel")).toBeInTheDocument();
    expect(within(hotel).getByText("Wait")).toBeInTheDocument();
    expect(within(hotel).getByText("$120 above the Dec 3 low of $1,368")).toBeInTheDocument();
    expect(screen.getByTestId("insight-sparkline-hotel-t1")).toBeInTheDocument();
  });

  it("shows only the dates it has for a one-way trip", async () => {
    mockGet.mockResolvedValue(cards([trip({ return_date: null })]));
    render(<InsightsColumn version={0} listState="ready" />);
    const card = await screen.findByTestId("insight-card-t1");
    expect(within(card).getByText("Feb 14")).toBeInTheDocument();
  });

  it("gives the chip its tone", async () => {
    render(<InsightsColumn version={0} listState="ready" />);
    expect(await screen.findByText("Buy now")).toHaveClass("toneGood");
    expect(screen.getByText("Wait")).toHaveClass("toneWarn");
  });

  it("renders a learning side neutral, without a sparkline when it has no label", async () => {
    mockGet.mockResolvedValue(
      cards([
        trip({
          flights: side({
            action: "learning",
            chip: "Still learning",
            line: "Tracking for 1 day",
            detail: null,
            points: [{ day: "2026-12-10", price: 412 }],
            spark_label: null,
          }),
          hotels: null,
        }),
      ])
    );
    render(<InsightsColumn version={0} listState="ready" />);

    expect(await screen.findByText("Still learning")).toHaveClass("toneNeutral");
    expect(screen.getByText("Tracking for 1 day")).toBeInTheDocument();
    expect(screen.queryByTestId("insight-sparkline-flight-t1")).not.toBeInTheDocument();
  });

  it("draws no sparkline from a single point even when it has a label", async () => {
    mockGet.mockResolvedValue(
      cards([trip({ flights: side({ points: [{ day: "2026-12-10", price: 412 }] }), hotels: null })])
    );
    render(<InsightsColumn version={0} listState="ready" />);

    await screen.findByTestId("insight-side-flight-t1");
    expect(screen.queryByTestId("insight-sparkline-flight-t1")).not.toBeInTheDocument();
  });

  it("shows a booked row with no chip or sparkline, and leaves out a never-tracked side", async () => {
    mockGet.mockResolvedValue(
      cards([
        trip({
          headline: "Cheapest now $1,488",
          flights: side({
            action: "booked",
            chip: null,
            line: "Booked · $512",
            detail: null,
            paid: "512.00",
            points: [],
            spark_label: null,
            route: null,
          }),
          hotels: null,
        }),
      ])
    );
    render(<InsightsColumn version={0} listState="ready" />);

    const row = await screen.findByTestId("insight-side-flight-t1");
    expect(within(row).getByText("Booked · $512")).toBeInTheDocument();
    expect(within(row).queryByText(/buy now|wait|good price|still learning|above its low/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId("insight-sparkline-flight-t1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("insight-side-hotel-t1")).not.toBeInTheDocument();
  });

  it("shows a fully booked card with its headline and no side rows", async () => {
    mockGet.mockResolvedValue(
      cards([
        trip({
          all_booked: true,
          cheapest_now: null,
          paid_total: "1512.50",
          headline: "Everything's booked · $1,512.50 paid",
          flights: null,
          hotels: null,
        }),
      ])
    );
    render(<InsightsColumn version={0} listState="ready" />);

    const card = await screen.findByTestId("insight-card-t1");
    expect(within(card).getByText("Everything's booked · $1,512.50 paid")).toBeInTheDocument();
    expect(screen.queryByTestId("insight-side-flight-t1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("insight-side-hotel-t1")).not.toBeInTheDocument();
  });

  it("renders API strings as text, never as HTML", async () => {
    mockGet.mockResolvedValue(cards([trip({ name: "<b>Bold</b>", headline: "<img src=x onerror=alert(1)>" })]));
    mockSummary.mockResolvedValue(summaryOf({ text: "<script>alert(1)</script>" }));
    render(<InsightsColumn version={0} listState="ready" />);

    const card = await screen.findByTestId("insight-card-t1");
    expect(within(card).getByText("<b>Bold</b>")).toBeInTheDocument();
    expect(within(card).getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(card.querySelector("b, img")).toBeNull();
    expect(await screen.findByText("<script>alert(1)</script>")).toBeInTheDocument();
  });

  it("shows the footnote under the cards", async () => {
    render(<InsightsColumn version={0} listState="ready" />);
    await screen.findByTestId("insight-card-t1");
    expect(
      screen.getByText(
        "Reads come from your own price history and Google's route fares. They describe the trend, not a forecast."
      )
    ).toBeInTheDocument();
  });

  it("passes the page's class to the column", async () => {
    render(<InsightsColumn version={0} listState="ready" className="insightsArea" />);
    expect(screen.getByTestId("insights")).toHaveClass("insightsArea");
    expect(screen.getByTestId("insights")).not.toHaveClass("withChat");
  });

  it("marks the section when the chat column is open, so expanded lays it out as a band", async () => {
    render(<InsightsColumn version={0} listState="ready" chatOpen />);
    expect(screen.getByTestId("insights")).toHaveClass("withChat");
  });

  describe("hidden", () => {
    it.each(["empty", "error"] as const)("renders nothing once the list has loaded %s", (listState) => {
      render(<InsightsColumn version={0} listState={listState} />);
      expect(screen.queryByTestId("insights")).not.toBeInTheDocument();
    });

    it("renders nothing and asks for no summary when no trip has a card (all paused or past)", async () => {
      mockGet.mockResolvedValue(cards([]));
      render(<InsightsColumn version={0} listState="ready" />);

      await waitFor(() => expect(screen.queryByTestId("insights")).not.toBeInTheDocument());
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(mockSummary).not.toHaveBeenCalled();
      expect(screen.queryByText(/nothing is at a good price/i)).not.toBeInTheDocument();
    });
  });

  describe("errors", () => {
    it("shows the error and logs insights.load_failed with the status only, the list unaffected", async () => {
      mockGet.mockRejectedValue(new ApiError(503, "Service unavailable"));
      render(<InsightsColumn version={0} listState="ready" />);

      expect(await screen.findByText("Couldn't load insights.")).toBeInTheDocument();
      expect(screen.getByTestId("insights-retry")).toHaveTextContent("Try again");
      expect(screen.queryByTestId("insights-summary")).not.toBeInTheDocument();
      expect(mockSummary).not.toHaveBeenCalled();
      expect(mockLog).toHaveBeenCalledWith("insights.load_failed", {
        message: "Couldn't load insights",
        level: "error",
        context: { status: 503 },
      });
    });

    it("logs no status for a failure that isn't an HTTP error", async () => {
      mockGet.mockRejectedValue(new TypeError("Failed to fetch"));
      render(<InsightsColumn version={0} listState="ready" />);

      await screen.findByText("Couldn't load insights.");
      expect(mockLog).toHaveBeenCalledWith("insights.load_failed", expect.objectContaining({ context: { status: undefined } }));
    });

    it("tries again: skeleton, then the cards and the summary", async () => {
      mockGet.mockRejectedValueOnce(new ApiError(500, "boom"));
      render(<InsightsColumn version={0} listState="ready" />);
      await screen.findByText("Couldn't load insights.");

      await userEvent.click(screen.getByTestId("insights-retry"));

      expect(await screen.findByTestId("insight-card-t1")).toBeInTheDocument();
      expect(await screen.findByText("Maui flights are at their lowest in 21 days.")).toBeInTheDocument();
      expect(screen.queryByText("Couldn't load insights.")).not.toBeInTheDocument();
      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  });

  describe("refetching", () => {
    it("refetches once for two version bumps within the debounce window", async () => {
      jest.useFakeTimers();
      const { rerender } = render(<InsightsColumn version={0} listState="ready" />);
      await act(async () => {});
      expect(mockGet).toHaveBeenCalledTimes(1);

      rerender(<InsightsColumn version={1} listState="ready" />);
      await act(async () => {
        jest.advanceTimersByTime(INSIGHTS_REFETCH_DEBOUNCE_MS - 500);
      });
      rerender(<InsightsColumn version={2} listState="ready" />);
      await act(async () => {
        jest.advanceTimersByTime(INSIGHTS_REFETCH_DEBOUNCE_MS - 1);
      });
      expect(mockGet).toHaveBeenCalledTimes(1);

      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(mockSummary).toHaveBeenCalledTimes(2);

      await act(async () => {
        jest.advanceTimersByTime(INSIGHTS_REFETCH_DEBOUNCE_MS * 3);
      });
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it("does not refetch on mount for the starting version", async () => {
      jest.useFakeTimers();
      render(<InsightsColumn version={5} listState="loading" />);
      await act(async () => {
        jest.advanceTimersByTime(INSIGHTS_REFETCH_DEBOUNCE_MS * 2);
      });
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it("swaps in the new cards and keeps the old summary until the new one arrives", async () => {
      jest.useFakeTimers();
      const { rerender } = render(<InsightsColumn version={0} listState="ready" />);
      await act(async () => {});
      expect(screen.getByText("Maui flights are at their lowest in 21 days.")).toBeInTheDocument();

      const nextSummary = deferred<ReturnType<typeof summaryOf>>();
      mockGet.mockResolvedValue(cards([trip({ headline: "Cheapest now $1,700" })]));
      mockSummary.mockReturnValue(nextSummary.promise);
      rerender(<InsightsColumn version={1} listState="ready" />);
      await act(async () => {
        jest.advanceTimersByTime(INSIGHTS_REFETCH_DEBOUNCE_MS);
      });

      expect(screen.getByText("Cheapest now $1,700")).toBeInTheDocument();
      expect(screen.getByText("Maui flights are at their lowest in 21 days.")).toBeInTheDocument();
      await act(async () => nextSummary.resolve(summaryOf({ text: "Maui hotel is above its low." })));
      expect(screen.getByText("Maui hotel is above its low.")).toBeInTheDocument();
    });

    it("keeps the cards on screen when a background refetch fails, and logs it", async () => {
      jest.useFakeTimers();
      const { rerender } = render(<InsightsColumn version={0} listState="ready" />);
      await act(async () => {});

      mockGet.mockRejectedValue(new ApiError(502, "Bad gateway"));
      rerender(<InsightsColumn version={1} listState="ready" />);
      await act(async () => {
        jest.advanceTimersByTime(INSIGHTS_REFETCH_DEBOUNCE_MS);
      });

      expect(screen.getByTestId("insight-card-t1")).toBeInTheDocument();
      expect(screen.queryByText("Couldn't load insights.")).not.toBeInTheDocument();
      expect(mockLog).toHaveBeenCalledWith("insights.load_failed", expect.objectContaining({ context: { status: 502 } }));
    });

    it("hides the column when a refetch finds no trips left to read", async () => {
      jest.useFakeTimers();
      const { rerender } = render(<InsightsColumn version={0} listState="ready" />);
      await act(async () => {});
      expect(screen.getByTestId("insights")).toBeInTheDocument();

      mockGet.mockResolvedValue(cards([]));
      rerender(<InsightsColumn version={1} listState="ready" />);
      await act(async () => {
        jest.advanceTimersByTime(INSIGHTS_REFETCH_DEBOUNCE_MS);
      });

      expect(screen.queryByTestId("insights")).not.toBeInTheDocument();
      expect(mockSummary).toHaveBeenCalledTimes(1);
    });

    it("drops an older answer that lands after a newer one", async () => {
      jest.useFakeTimers();
      const slow = deferred<ReturnType<typeof cards>>();
      mockGet.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(cards([trip({ headline: "Newest" })]));
      const { rerender } = render(<InsightsColumn version={0} listState="ready" />);

      rerender(<InsightsColumn version={1} listState="ready" />);
      await act(async () => {
        jest.advanceTimersByTime(INSIGHTS_REFETCH_DEBOUNCE_MS);
      });
      expect(screen.getByText("Newest")).toBeInTheDocument();

      await act(async () => slow.resolve(cards([trip({ headline: "Stale" })])));
      expect(screen.queryByText("Stale")).not.toBeInTheDocument();
      expect(screen.getByText("Newest")).toBeInTheDocument();
    });

    it("ignores answers that arrive after unmount", async () => {
      const cardsReq = deferred<ReturnType<typeof cards>>();
      mockGet.mockReturnValue(cardsReq.promise);
      const { unmount } = render(<InsightsColumn version={0} listState="ready" />);
      unmount();
      await act(async () => cardsReq.resolve(cards([trip()])));
      expect(mockSummary).not.toHaveBeenCalled();
    });

    it("ignores a summary that arrives after unmount, and a failing one too", async () => {
      const summaryReq = deferred<ReturnType<typeof summaryOf>>();
      mockSummary.mockReturnValue(summaryReq.promise);
      const { unmount } = render(<InsightsColumn version={0} listState="ready" />);
      await screen.findByTestId("insight-card-t1");
      unmount();
      await act(async () => summaryReq.reject(new Error("late")));
      expect(mockLog).not.toHaveBeenCalled();
    });

    it("ignores a cards failure that arrives after unmount", async () => {
      const cardsReq = deferred<ReturnType<typeof cards>>();
      mockGet.mockReturnValue(cardsReq.promise);
      const { unmount } = render(<InsightsColumn version={0} listState="ready" />);
      unmount();
      await act(async () => cardsReq.reject(new ApiError(500, "late")));
      expect(mockLog).not.toHaveBeenCalled();
    });
  });
});
