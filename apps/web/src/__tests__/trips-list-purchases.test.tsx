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

const FLIGHTS = {
  id: "pf",
  kind: "flight",
  price: "512.00",
  purchased_on: "2026-08-01",
  label: "UA508",
  offer_key: null,
  created_at: "2026-08-01T12:00:00Z",
};
const HOTEL = { ...FLIGHTS, id: "ph", kind: "hotel", price: "1488.50", label: "Eviva" };

jest.mock("@/lib/api", () => ({
  ApiError: class ApiError extends Error {
    status = 0;
    detail = "";
  },
  api: {
    trips: {
      list: jest.fn(),
    },
    insights: {
      // The column needs an answer; these tests are about the trip list.
      get: () => Promise.resolve({ data: { trips: [], generated_at: "2026-01-01T00:00:00Z" }, meta: null }),
      summary: () => new Promise(() => {}),
    },
  },
}));

import { api } from "@/lib/api";

const base = {
  origin_airport: "SFO",
  destination_code: "RDM",
  depart_date: "2026-08-22",
  return_date: "2026-08-26",
  status: "active",
  last_refreshed: new Date().toISOString(),
};

beforeEach(() => {
  (api.trips.list as jest.Mock).mockResolvedValue({
    data: [
      {
        ...base,
        id: "1",
        name: "Bend",
        track_flights: false,
        track_hotels: true,
        current_flight_price: null,
        current_hotel_price: "612",
        total_price: "612",
        purchases: [FLIGHTS],
      },
      {
        ...base,
        id: "2",
        name: "Tokyo",
        track_flights: true,
        track_hotels: false,
        current_flight_price: "842",
        current_hotel_price: null,
        total_price: "842",
        purchases: [HOTEL],
      },
      {
        ...base,
        id: "3",
        name: "Lisbon",
        track_flights: false,
        track_hotels: false,
        current_flight_price: null,
        current_hotel_price: null,
        total_price: null,
        purchases: [FLIGHTS, HOTEL],
      },
      {
        ...base,
        id: "4",
        name: "Denver",
        track_flights: true,
        track_hotels: true,
        current_flight_price: "100",
        current_hotel_price: "200",
        total_price: "300",
      },
    ],
  });
});

async function rowFor(name: string): Promise<HTMLElement> {
  await waitFor(() => expect(screen.getByText(name)).toBeInTheDocument());
  return screen.getByText(name).closest('[role="row"]') as HTMLElement;
}

describe("Trip list with purchases", () => {
  it("chips a trip whose flights are bought and shows the remaining side's total", async () => {
    render(<DashboardPage />);
    const row = await rowFor("Bend");
    expect(within(row).getByText("Flights bought")).toBeInTheDocument();
    expect(within(row).getByText("$612")).toBeInTheDocument();
  });

  it("chips a trip whose hotel is booked", async () => {
    render(<DashboardPage />);
    const row = await rowFor("Tokyo");
    expect(within(row).getByText("Hotel booked")).toBeInTheDocument();
    expect(within(row).getByText("$842")).toBeInTheDocument();
  });

  it("shows what was paid instead of a dash once everything is booked", async () => {
    render(<DashboardPage />);
    const row = await rowFor("Lisbon");
    expect(within(row).getByText("Booked · $2,000.50")).toBeInTheDocument();
    expect(within(row).queryByText("—")).not.toBeInTheDocument();
  });

  it("offers no Refresh for a trip with nothing left to track", async () => {
    render(<DashboardPage />);
    const lisbon = await rowFor("Lisbon");
    await userEvent.click(within(lisbon).getByRole("button", { name: "Actions" }));
    await waitFor(() => expect(screen.getByText("Edit")).toBeInTheDocument());
    expect(screen.queryByText("Refresh")).not.toBeInTheDocument();
  });

  it("adds nothing to a trip with no purchases", async () => {
    render(<DashboardPage />);
    const row = await rowFor("Denver");
    expect(within(row).queryByText(/bought|booked/i)).not.toBeInTheDocument();
    expect(within(row).getByText("$300")).toBeInTheDocument();
  });

  describe("below expanded (one row layout at every width)", () => {
    beforeEach(() => {
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: (query: string) => ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        }),
      });
    });

    afterEach(() => {
      Object.defineProperty(window, "matchMedia", { writable: true, configurable: true, value: undefined });
    });

    it("shows the chip and the booked row", async () => {
      render(<DashboardPage />);
      await waitFor(() => expect(screen.getByRole("table", { name: "Trips" })).toBeInTheDocument());
      const bend = await rowFor("Bend");
      expect(within(bend).getByText("Flights bought")).toBeInTheDocument();
      const lisbon = await rowFor("Lisbon");
      expect(within(lisbon).getByText("Booked · $2,000.50")).toBeInTheDocument();
    });
  });
});
