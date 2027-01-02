import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

const mockFeatures = { multiCityTrips: true, compareWeeks: false, ready: true };
jest.mock("@/context/FeaturesContext", () => ({ useFeatures: () => mockFeatures }));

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
  ChatPanel: ({ onClose }: { onClose?: () => void }) => (
    <div data-testid="chat-panel">
      <button type="button" onClick={onClose}>
        Close
      </button>
    </div>
  ),
}));

jest.mock("@/components/chat/elicitation-drawer", () => ({
  ElicitationDrawer: () => null,
}));


jest.mock("@/lib/api", () => ({
  ApiError: class ApiError extends Error {
    status = 0;
    detail = "";
  },
  api: {
    trips: { list: jest.fn() },
    insights: {
      get: () => Promise.resolve({ data: { trips: [], generated_at: "2026-01-01T00:00:00Z" }, meta: null }),
      summary: () => new Promise(() => {}),
    },
  },
}));

import { api } from "@/lib/api";

const LONG_NAME = "Lisbon with the whole extended family for the reunion weekend away, then Porto and the Douro valley.";

const trip = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  origin_airport: "SFO",
  destination_code: "LIS",
  depart_date: "2027-03-14",
  return_date: "2027-03-21",
  status: "active",
  track_flights: true,
  track_hotels: true,
  current_flight_price: "548",
  current_hotel_price: "980",
  total_price: "1528",
  last_refreshed: new Date().toISOString(),
  purchases: [],
  ...extra,
});

beforeEach(() => {
  sessionStorage.clear();
  (api.trips.list as jest.Mock).mockResolvedValue({
    data: [trip("1", LONG_NAME), trip("2", "Denver move", { status: "paused", return_date: null })],
  });
});

describe("Trips home rows", () => {
  it("gives every row a labelled Actions button, not a bare icon", async () => {
    render(<DashboardPage />);
    const table = await screen.findByRole("table", { name: "Trips" });
    const rows = within(table).getAllByRole("row").filter((r) => r.dataset.testid?.startsWith("trip-row-"));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(within(row).getByRole("button", { name: "Actions" })).toBeInTheDocument();
    }
  });

  it("opens the same menu as before: Refresh, Pause or Resume, Edit, Delete", async () => {
    const user = userEvent.setup();
    render(<DashboardPage />);
    const row = (await screen.findByText("Denver move")).closest('[role="row"]') as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Actions" }));
    const items = (await screen.findAllByRole("menuitem")).map((i) => i.textContent?.trim());
    expect(items).toEqual(["Refresh", "Resume", "Edit", "Delete"]);
  });

  it("keeps the full 100-character name as the row's link, wrapping rather than clipping", async () => {
    render(<DashboardPage />);
    const link = await screen.findByRole("link", { name: LONG_NAME });
    expect(LONG_NAME).toHaveLength(100);
    expect(link).toHaveAttribute("href", "/trips/1");
  });

  it("puts the summary line above the rows and Refresh all and New trip in the band", async () => {
    render(<DashboardPage />);
    expect(await screen.findByRole("heading", { name: "2 trips" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh all" })).toBeEnabled();
    // Deleting is one trip at a time, from its own Actions menu.
    expect(screen.queryByRole("button", { name: /delete all/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New trip" })).toHaveAttribute("href", "/trips/new");
  });

  it("shows Best Week Finder only while its switch is on", async () => {
    const { unmount } = render(<DashboardPage />);
    await screen.findByRole("table", { name: "Trips" });
    expect(screen.queryByRole("link", { name: "Best Week Finder" })).not.toBeInTheDocument();
    unmount();
    mockFeatures.compareWeeks = true;
    try {
      render(<DashboardPage />);
      await screen.findByRole("table", { name: "Trips" });
      expect(screen.getByRole("link", { name: "Best Week Finder" })).toHaveAttribute("href", "/trips/compare");
    } finally {
      mockFeatures.compareWeeks = false;
    }
  });

  it("offers New trip from the empty state", async () => {
    (api.trips.list as jest.Mock).mockResolvedValue({ data: [] });
    render(<DashboardPage />);
    expect(await screen.findByRole("heading", { name: "No trips yet" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "New trip" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Refresh all" })).toBeDisabled();
  });
});

describe("Trips home chat", () => {
  it("the fixed Chat button opens the chat and the panel's Close shuts it", async () => {
    const user = userEvent.setup();
    render(<DashboardPage />);
    await screen.findByText("Denver move");
    expect(screen.getByTestId("chat-panel")).not.toBeVisible();

    await user.click(screen.getByRole("button", { name: "Chat" }));
    expect(screen.getByTestId("chat-panel")).toBeVisible();
    // The fixed button steps aside while the chat is open.
    expect(screen.queryByRole("button", { name: "Chat" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.getByTestId("chat-panel")).not.toBeVisible());
  });

  it("from expanded, the band's labelled button toggles the chat column", async () => {
    const user = userEvent.setup();
    render(<DashboardPage />);
    await screen.findByText("Denver move");

    await user.click(screen.getByRole("button", { name: "Show chat" }));
    expect(screen.getByTestId("chat-panel")).toBeVisible();
    expect(screen.getByRole("button", { name: "Hide chat" })).toHaveAttribute("aria-expanded", "true");

    await user.click(screen.getByRole("button", { name: "Hide chat" }));
    expect(screen.getByTestId("chat-panel")).not.toBeVisible();
  });
});
