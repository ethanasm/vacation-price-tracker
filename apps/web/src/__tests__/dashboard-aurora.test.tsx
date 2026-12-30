import { render, screen, waitFor } from "@testing-library/react";
import DashboardPage from "@/app/trips/page";

// The sign band draws the app header, which needs auth/theme providers these tests do not mount.
// The assistant is allowed; ai-permission.test.tsx covers asking for it.
jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { ai_sharing_allowed: true }, setAiSharing: jest.fn() }),
}));

jest.mock("@/components/shell/app-header", () => ({ AppHeader: () => null }));

// next/navigation router (used by trip-row-actions and elsewhere)
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

// sonner toasts (avoid side effects)
jest.mock("sonner", () => ({
  toast: {
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
    info: jest.fn(),
  },
}));

// SSE hook — real module path is @/hooks/use-sse exporting useSSE returning { isConnected }
jest.mock("@/hooks/use-sse", () => ({
  useSSE: () => ({
    connectionState: "connected",
    isConnected: true,
    priceUpdates: [],
    error: null,
    connect: jest.fn(),
    disconnect: jest.fn(),
    clearUpdates: jest.fn(),
  }),
}));

// Chat provider / panel — avoid network calls
jest.mock("@/lib/chat-provider", () => ({
  ChatProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useChatContext: () => ({
    threadId: "mock-thread-id",
    pendingElicitation: null,
    setPendingElicitation: jest.fn(),
    processElicitationResponse: jest.fn(),
    messages: [],
    isLoading: false,
    error: null,
    pendingRefreshIds: new Set(),
    sendMessage: jest.fn(),
    clearMessages: jest.fn(),
    retryLastMessage: jest.fn(),
    switchThread: jest.fn(),
    startNewThread: jest.fn(),
  }),
}));

jest.mock("@/components/chat/chat-panel", () => ({
  ChatPanel: () => <div data-testid="chat-panel">Assistant</div>,
}));

jest.mock("@/components/chat/elicitation-drawer", () => ({
  ElicitationDrawer: () => null,
}));

jest.mock("@/components/dashboard/chat-toggle", () => ({
  useChatExpanded: (defaultValue = false) => ({
    isExpanded: defaultValue,
    setExpanded: jest.fn(),
    isHydrated: true,
  }),
  ChatToggle: () => null,
  FloatingChatToggle: () => null,
}));

jest.mock("@/lib/api", () => ({
  ApiError: class ApiError extends Error {
    status = 0;
    detail = "";
  },
  api: {
    insights: {
      // The column needs an answer; these tests are about the trip list.
      get: () => Promise.resolve({ data: { trips: [], generated_at: "2026-01-01T00:00:00Z" }, meta: null }),
      summary: () => new Promise(() => {}),
    },
    trips: {
      list: jest.fn().mockResolvedValue({
        data: [
          {
            id: "1",
            name: "Test 2",
            origin_airport: "SFO",
            destination_code: "RDM",
            depart_date: "2025-08-22",
            return_date: "2025-08-26",
            status: "active",
            current_flight_price: "177",
            current_hotel_price: "612",
            total_price: "789",
            last_refreshed: "2025-08-01T00:00:00Z",
          },
          {
            id: "2",
            name: "Tokyo",
            origin_airport: "LAX",
            destination_code: "HND",
            depart_date: "2026-03-20",
            return_date: "2026-03-28",
            status: "paused",
            current_flight_price: "842",
            current_hotel_price: "1180",
            total_price: "2022",
            last_refreshed: "2025-08-01T00:00:00Z",
          },
        ],
      }),
    },
  },
}));

describe("Dashboard (Aurora)", () => {
  it("renders the five trip columns, an amber chip only for the paused trip, and the pinned footer", async () => {
    render(<DashboardPage />);
    await waitFor(() => expect(screen.getByText("Test 2")).toBeInTheDocument());
    const headers = screen
      .getAllByRole("columnheader")
      .map((th) => th.textContent?.trim());
    expect(headers).toEqual(["Trip", "Route", "Dates", "Total", "Actions", "Verdict"]);
    // Active is the normal state, so it gets no chip; paused calls attention.
    expect(screen.queryByText("ACTIVE")).not.toBeInTheDocument();
    expect(screen.getByText("Paused")).toHaveClass("bg-[var(--wf-soft)]", "text-[var(--wf-muted)]");
    expect(screen.getByText("$789")).toBeInTheDocument();
    expect(screen.getByText(/^2 trips$/)).toBeInTheDocument();
    expect(screen.getByText(/Last refreshed .* · daily at 6:00 AM/i)).toBeInTheDocument();
  });

  describe("with a matching media query (narrow widths)", () => {
    beforeEach(() => {
      // The rows keep one layout at every width, reflowed by CSS alone; a
      // matching media query must not swap them for another view.
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: (query: string) => ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
          addListener: jest.fn(),
          removeListener: jest.fn(),
          dispatchEvent: jest.fn(),
        }),
      });
    });

    afterEach(() => {
      // Restore desktop default so the table-path test is unaffected by order.
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: undefined,
      });
    });

    it("renders the same rows with the total only and a chip only for non-active trips", async () => {
      render(<DashboardPage />);
      await waitFor(() =>
        expect(screen.getByText("Test 2")).toBeInTheDocument(),
      );

      expect(screen.getByRole("table", { name: "Trips" })).toBeInTheDocument();
      expect(screen.queryByText("ACTIVE")).not.toBeInTheDocument();
      expect(screen.getByText("Paused")).toHaveClass("bg-[var(--wf-soft)]", "text-[var(--wf-muted)]");
      // The Flight/Hotel breakdown lives on the trip page now…
      expect(screen.queryByText("Flight")).not.toBeInTheDocument();
      expect(screen.queryByText("Hotel")).not.toBeInTheDocument();
      // …each row keeps just the per-trip total.
      expect(screen.getByText("$789")).toBeInTheDocument();
      expect(screen.getByText("$2,022")).toBeInTheDocument();
    });
  });
});
