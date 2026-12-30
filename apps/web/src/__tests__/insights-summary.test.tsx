import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InsightsSummary, type InsightsListState } from "@/components/insights/insights-summary";
import { INSIGHTS_REFETCH_DEBOUNCE_MS, useInsights } from "@/hooks/use-insights";
import { api, ApiError, type InsightsSummary as Summary, type TripInsight } from "@/lib/api";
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

const trip = (overrides: Partial<TripInsight> = {}) => ({ trip_id: "t1", name: "Maui", ...overrides }) as TripInsight;

const cards = (trips: TripInsight[]) => ({ data: { trips, generated_at: "2026-12-11T06:00:00Z" }, meta: null });
const summaryOf = (data: Partial<Summary> = {}) => ({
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

/** The trips page's own wiring: it loads the insights and shows the summary above the rows. */
function Home({ version = 0, listState = "ready" }: { version?: number; listState?: InsightsListState }) {
  const { retry, ...insights } = useInsights(version);
  return (
    <>
      <InsightsSummary insights={insights} onRetry={retry} listState={listState} className="band" />
      <ul>{insights.trips?.map((t) => <li key={t.trip_id}>{t.name}</li>)}</ul>
    </>
  );
}

describe("InsightsSummary", () => {
  it("holds the summary's place while the verdicts load, and asks for it only after them", () => {
    mockGet.mockReturnValue(new Promise(() => {}));
    render(<Home listState="loading" />);
    expect(screen.getByTestId("insights")).toHaveClass("band");
    expect(screen.getByTestId("insights-summary")).toHaveAttribute("aria-busy", "true");
    expect(mockSummary).not.toHaveBeenCalled();
  });

  it("gives the verdicts to the rows before the summary arrives", async () => {
    const pending = deferred<ReturnType<typeof summaryOf>>();
    mockSummary.mockReturnValue(pending.promise);
    render(<Home />);
    expect(await screen.findByText("Maui")).toBeInTheDocument();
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
    render(<Home />);
    expect(await screen.findByText("Good prices now: Maui flights.")).toBeInTheDocument();
    expect(within(screen.getByTestId("insights-summary")).getByText(kicker)).toBeInTheDocument();
  });

  it("shows nothing when the summary fails, and logs nothing", async () => {
    mockSummary.mockRejectedValue(new ApiError(500, "boom"));
    render(<Home />);
    await screen.findByText("Maui");
    await waitFor(() => expect(screen.queryByTestId("insights")).not.toBeInTheDocument());
    expect(mockLog).not.toHaveBeenCalled();
  });

  it("renders the summary as text, never as HTML", async () => {
    mockSummary.mockResolvedValue(summaryOf({ text: "<script>alert(1)</script>" }));
    render(<Home />);
    expect(await screen.findByText("<script>alert(1)</script>")).toBeInTheDocument();
  });

  describe("hidden", () => {
    it.each(["empty", "error"] as const)("renders nothing once the list has loaded %s", (listState) => {
      render(<Home listState={listState} />);
      expect(screen.queryByTestId("insights")).not.toBeInTheDocument();
    });

    it("renders nothing and asks for no summary when no trip has a card (all paused or past)", async () => {
      mockGet.mockResolvedValue(cards([]));
      render(<Home listState="ready" />);

      await waitFor(() => expect(screen.queryByTestId("insights")).not.toBeInTheDocument());
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(mockSummary).not.toHaveBeenCalled();
      expect(screen.queryByText(/nothing is at a good price/i)).not.toBeInTheDocument();
    });
  });

  describe("errors", () => {
    it("shows the error and logs insights.load_failed with the status only, the list unaffected", async () => {
      mockGet.mockRejectedValue(new ApiError(503, "Service unavailable"));
      render(<Home listState="ready" />);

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
      render(<Home listState="ready" />);

      await screen.findByText("Couldn't load insights.");
      expect(mockLog).toHaveBeenCalledWith("insights.load_failed", expect.objectContaining({ context: { status: undefined } }));
    });

    it("tries again: skeleton, then the cards and the summary", async () => {
      mockGet.mockRejectedValueOnce(new ApiError(500, "boom"));
      render(<Home listState="ready" />);
      await screen.findByText("Couldn't load insights.");

      await userEvent.click(screen.getByTestId("insights-retry"));

      expect(await screen.findByText("Maui")).toBeInTheDocument();
      expect(await screen.findByText("Maui flights are at their lowest in 21 days.")).toBeInTheDocument();
      expect(screen.queryByText("Couldn't load insights.")).not.toBeInTheDocument();
      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  });

  describe("refetching", () => {
    it("refetches once for two version bumps within the debounce window", async () => {
      jest.useFakeTimers();
      const { rerender } = render(<Home listState="ready" />);
      await act(async () => {});
      expect(mockGet).toHaveBeenCalledTimes(1);

      rerender(<Home version={1} listState="ready" />);
      await act(async () => {
        jest.advanceTimersByTime(INSIGHTS_REFETCH_DEBOUNCE_MS - 500);
      });
      rerender(<Home version={2} listState="ready" />);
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
      render(<Home version={5} listState="loading" />);
      await act(async () => {
        jest.advanceTimersByTime(INSIGHTS_REFETCH_DEBOUNCE_MS * 2);
      });
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it("swaps in the new cards and keeps the old summary until the new one arrives", async () => {
      jest.useFakeTimers();
      const { rerender } = render(<Home listState="ready" />);
      await act(async () => {});
      expect(screen.getByText("Maui flights are at their lowest in 21 days.")).toBeInTheDocument();

      const nextSummary = deferred<ReturnType<typeof summaryOf>>();
      mockGet.mockResolvedValue(cards([trip({ name: "Cheapest now $1,700" })]));
      mockSummary.mockReturnValue(nextSummary.promise);
      rerender(<Home version={1} listState="ready" />);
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
      const { rerender } = render(<Home listState="ready" />);
      await act(async () => {});

      mockGet.mockRejectedValue(new ApiError(502, "Bad gateway"));
      rerender(<Home version={1} listState="ready" />);
      await act(async () => {
        jest.advanceTimersByTime(INSIGHTS_REFETCH_DEBOUNCE_MS);
      });

      expect(screen.getByText("Maui")).toBeInTheDocument();
      expect(screen.queryByText("Couldn't load insights.")).not.toBeInTheDocument();
      expect(mockLog).toHaveBeenCalledWith("insights.load_failed", expect.objectContaining({ context: { status: 502 } }));
    });

    it("hides the column when a refetch finds no trips left to read", async () => {
      jest.useFakeTimers();
      const { rerender } = render(<Home listState="ready" />);
      await act(async () => {});
      expect(screen.getByTestId("insights")).toBeInTheDocument();

      mockGet.mockResolvedValue(cards([]));
      rerender(<Home version={1} listState="ready" />);
      await act(async () => {
        jest.advanceTimersByTime(INSIGHTS_REFETCH_DEBOUNCE_MS);
      });

      expect(screen.queryByTestId("insights")).not.toBeInTheDocument();
      expect(mockSummary).toHaveBeenCalledTimes(1);
    });

    it("drops an older answer that lands after a newer one", async () => {
      jest.useFakeTimers();
      const slow = deferred<ReturnType<typeof cards>>();
      mockGet.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(cards([trip({ name: "Newest" })]));
      const { rerender } = render(<Home listState="ready" />);

      rerender(<Home version={1} listState="ready" />);
      await act(async () => {
        jest.advanceTimersByTime(INSIGHTS_REFETCH_DEBOUNCE_MS);
      });
      expect(screen.getByText("Newest")).toBeInTheDocument();

      await act(async () => slow.resolve(cards([trip({ name: "Stale" })])));
      expect(screen.queryByText("Stale")).not.toBeInTheDocument();
      expect(screen.getByText("Newest")).toBeInTheDocument();
    });

    it("ignores answers that arrive after unmount", async () => {
      const cardsReq = deferred<ReturnType<typeof cards>>();
      mockGet.mockReturnValue(cardsReq.promise);
      const { unmount } = render(<Home listState="ready" />);
      unmount();
      await act(async () => cardsReq.resolve(cards([trip()])));
      expect(mockSummary).not.toHaveBeenCalled();
    });

    it("ignores a summary that arrives after unmount, and a failing one too", async () => {
      const summaryReq = deferred<ReturnType<typeof summaryOf>>();
      mockSummary.mockReturnValue(summaryReq.promise);
      const { unmount } = render(<Home listState="ready" />);
      await screen.findByText("Maui");
      unmount();
      await act(async () => summaryReq.reject(new Error("late")));
      expect(mockLog).not.toHaveBeenCalled();
    });

    it("ignores a cards failure that arrives after unmount", async () => {
      const cardsReq = deferred<ReturnType<typeof cards>>();
      mockGet.mockReturnValue(cardsReq.promise);
      const { unmount } = render(<Home listState="ready" />);
      unmount();
      await act(async () => cardsReq.reject(new ApiError(500, "late")));
      expect(mockLog).not.toHaveBeenCalled();
    });
  });
});
