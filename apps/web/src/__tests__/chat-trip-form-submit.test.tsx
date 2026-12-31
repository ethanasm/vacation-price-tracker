/** The trip form the chat opens: what it starts from, and what the page says once it is sent. */
import type React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { ChatTripForm } from "../components/trip-form/chat-trip-form";
import type { TripPayload } from "../components/trip-form/types";
import DashboardPage from "../app/trips/page";
import { AI_PERMISSION_EVENT, api, ApiError } from "../lib/api";

// The assistant is allowed; ai-permission.test.tsx covers asking for it.
jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { ai_sharing_allowed: true }, setAiSharing: jest.fn() }),
}));

jest.mock("@/components/shell/app-header", () => ({ AppHeader: () => null }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("sonner", () => ({
  toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn(), info: jest.fn() },
}));
jest.mock("../components/insights/insights-summary", () => ({ InsightsSummary: () => null }));
jest.mock("../components/chat/chat-panel", () => ({ ChatPanel: () => null }));
jest.mock("../hooks/use-sse", () => ({ useSSE: () => ({ isConnected: true, priceUpdates: [], error: null }) }));

let complete: ((toolCallId: string, data: TripPayload) => Promise<void>) | undefined;
jest.mock("../components/chat/elicitation-drawer", () => ({
  ElicitationDrawer: ({ onComplete }: { onComplete: typeof complete }) => {
    complete = onComplete;
    return null;
  },
}));

const mockProcess = jest.fn();
jest.mock("../lib/chat-provider", () => ({
  ChatProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useChatContext: () => ({
    threadId: "t1",
    pendingElicitation: { tool_call_id: "call_1", tool_name: "create_trip" },
    setPendingElicitation: jest.fn(),
    processElicitationResponse: mockProcess,
    noteDailyLimit: () => null,
    pendingRefreshIds: new Set(),
    addPendingRefresh: jest.fn(),
    removePendingRefresh: jest.fn(),
  }),
}));

const isoIn = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

describe("the chat trip form", () => {
  it("sends back the dates the assistant prefilled, in any time zone", () => {
    const onSubmit = jest.fn();
    const prefilled = {
      name: "Hawaii",
      origin_airport: "SFO",
      destination_code: "HNL",
      depart_date: isoIn(30),
      return_date: isoIn(35),
      hotel_city: "Honolulu",
    };
    render(<ChatTripForm prefilled={prefilled} onSubmit={onSubmit} onCancel={jest.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Create trip" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ depart_date: prefilled.depart_date, return_date: prefilled.return_date })
    );
  });

  it("suggests a return a week after the departure when the assistant gave only that", () => {
    const onSubmit = jest.fn();
    const prefilled = { name: "Hawaii", origin_airport: "SFO", destination_code: "HNL", depart_date: isoIn(70) };
    render(
      <ChatTripForm prefilled={{ ...prefilled, hotel_city: "Honolulu" }} onSubmit={onSubmit} onCancel={jest.fn()} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Create trip" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ depart_date: isoIn(70), return_date: isoIn(77) })
    );
  });

  it("doesn't drop an airline it couldn't read: the form stays, open at that field", () => {
    const onSubmit = jest.fn();
    const prefilled = { name: "Hawaii", origin_airport: "SFO", destination_code: "HNL", depart_date: isoIn(70), hotel_city: "Honolulu" };
    render(<ChatTripForm prefilled={prefilled} onSubmit={onSubmit} onCancel={jest.fn()} />);
    const airlines = screen.getByLabelText("Airlines");
    fireEvent.change(airlines, { target: { value: "aegean" } });
    fireEvent.blur(airlines);
    fireEvent.click(screen.getByRole("button", { name: "Create trip" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Flight Preferences/ })).toHaveAttribute("aria-expanded", "true");
    expect(airlines).toHaveAccessibleDescription("Pick an airline from the list, or type its two-letter code.");
    fireEvent.change(airlines, { target: { value: "A3" } });
    fireEvent.blur(airlines);
    fireEvent.click(screen.getByRole("button", { name: "Create trip" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ flight_prefs: expect.objectContaining({ airlines: ["A3"] }) })
    );
  });

  it("leaves the return empty when a week later is past the last bookable day", () => {
    const onSubmit = jest.fn();
    render(<ChatTripForm prefilled={{ depart_date: isoIn(356) }} onSubmit={onSubmit} onCancel={jest.fn()} />);
    expect(screen.getByRole("button", { name: /select return/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Create trip" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("return date");
  });

  it("lets a one-way trip from the assistant become a round trip", () => {
    render(
      <ChatTripForm
        prefilled={{ origin_airport: "SFO", destination_code: "HNL", depart_date: isoIn(30), is_round_trip: false }}
        onSubmit={jest.fn()}
        onCancel={jest.fn()}
      />
    );
    expect(screen.queryByText("Return Date")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Round trip" }));
    expect(screen.getByText("Return Date")).toBeInTheDocument();
  });

  it("goes to the first problem, and opens a closed section that has one", async () => {
    render(<ChatTripForm prefilled={{ origin_airport: "SFO" }} onSubmit={jest.fn()} onCancel={jest.fn()} />);
    const hotels = screen.getByRole("button", { name: /hotel preferences/i });
    expect(hotels).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "Create trip" }));
    await waitFor(() => expect(screen.getByLabelText("To (Airport)")).toHaveFocus());
    expect(hotels).toHaveAttribute("aria-expanded", "true");
  });

  it("sizes the hotel for the travelers the chat gave", () => {
    const onSubmit = jest.fn();
    const prefilled = {
      name: "Hawaii",
      origin_airport: "SFO",
      destination_code: "HNL",
      depart_date: isoIn(70),
      hotel_city: "Honolulu",
      adults: 5,
    };
    const { rerender } = render(<ChatTripForm prefilled={prefilled} onSubmit={onSubmit} onCancel={jest.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Create trip" }));
    expect(onSubmit.mock.calls[0][0].hotel_prefs).toMatchObject({ rooms: 2, adults_per_room: 3 });

    rerender(
      <ChatTripForm key="rooms" prefilled={{ ...prefilled, hotel_rooms: 3 }} onSubmit={onSubmit} onCancel={jest.fn()} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Create trip" }));
    expect(onSubmit.mock.calls[1][0].hotel_prefs).toMatchObject({ rooms: 3, adults_per_room: 2 });
  });

  it("falls back to the default dates when the assistant sent something else", () => {
    render(<ChatTripForm prefilled={{ depart_date: "in June" }} onSubmit={jest.fn()} onCancel={jest.fn()} />);
    expect(screen.queryByText(/invalid date/i)).not.toBeInTheDocument();
  });
});

describe("sending the chat trip form", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(api.trips, "list").mockResolvedValue({ data: [] } as never);
    jest.spyOn(api.trips, "refresh").mockResolvedValue({} as never);
    jest.spyOn(api.chat, "submitElicitation").mockResolvedValue({} as never);
  });

  const submit = async () => {
    render(<DashboardPage />);
    await waitFor(() => expect(complete).toBeDefined());
    await act(async () => complete?.("call_1", { name: "Hawaii" } as TripPayload));
  };

  it("says the trip was created and fetches its prices", async () => {
    mockProcess.mockResolvedValue({ tripId: "trip-9" });
    await submit();
    expect(toast.success).toHaveBeenCalledWith('Trip "Hawaii" created', { description: "Fetching initial prices..." });
    expect(api.trips.refresh).toHaveBeenCalledWith("trip-9");
  });

  it("says nothing when the assistant opened another form instead", async () => {
    mockProcess.mockResolvedValue({ tripId: null, asksAgain: true });
    await submit();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says so when the server did not create the trip", async () => {
    mockProcess.mockResolvedValue({ tripId: null });
    await submit();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("Trip not created", {
      description: "The assistant's reply in the chat says why.",
    });
    expect(api.trips.refresh).not.toHaveBeenCalled();
  });

  it("has the panel ask again when AI was turned off somewhere else", async () => {
    const asked = jest.fn();
    globalThis.addEventListener(AI_PERMISSION_EVENT, asked);
    const type = "https://x.dev/problems/ai-permission-needed";
    jest.spyOn(api.chat, "submitElicitation").mockRejectedValue(new ApiError(403, "Forbidden", "Allow it first.", type));
    await submit();
    globalThis.removeEventListener(AI_PERMISSION_EVENT, asked);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("Failed to create trip", { description: "Allow it first." });
  });
});
