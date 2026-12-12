/**
 * The edit page with a bought side, rendered with the real form sections so the
 * tracking switch, the record line and Save are exercised together (Review
 * Focus 5: Undo then Save keeps tracking on; a mark then Save keeps it off).
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Suspense } from "react";

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush, back: jest.fn() }) }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

jest.mock("@/lib/api", () => {
  class ApiError extends Error {
    status: number;
    detail: string;
    type?: string;
    constructor(status: number, message: string, detail?: string, type?: string) {
      super(message);
      this.status = status;
      this.detail = detail ?? message;
      this.type = type;
    }
  }
  return {
    ApiError,
    api: {
      locations: { search: () => [] },
      trips: {
        getDetails: jest.fn(),
        update: jest.fn(),
        undoPurchase: jest.fn(),
        restoreOffer: jest.fn(),
      },
    },
  };
});

import EditTripPage from "@/app/trips/[tripId]/edit/page";
import { ApiError, api } from "@/lib/api";
import { toast } from "sonner";

// The sign band draws the app header, which needs auth/theme providers these tests do not mount.
jest.mock("@/components/shell/app-header", () => ({ AppHeader: () => null }));

const getDetails = api.trips.getDetails as jest.Mock;
const update = api.trips.update as jest.Mock;
const undoPurchase = api.trips.undoPurchase as jest.Mock;

const futureDay = (daysOut: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + daysOut);
  return d.toISOString().split("T")[0];
};

const FLIGHTS = {
  id: "pf",
  kind: "flight",
  price: "512.00",
  purchased_on: "2026-08-01",
  label: "UA508",
  offer_key: null,
  created_at: "2026-08-01T12:00:00Z",
};
const HOTEL = { ...FLIGHTS, id: "ph", kind: "hotel", price: "1488.50", purchased_on: "2026-08-02", label: "Eviva" };
const REASON = "Watching hotels under $988: your $1,500 trip budget minus the $512 you paid for flights.";

function trip(overrides: Record<string, unknown> = {}) {
  return {
    id: "t1",
    name: "Bend",
    origin_airport: "SFO",
    destination_code: "RDM",
    depart_date: futureDay(30),
    return_date: futureDay(34),
    is_round_trip: true,
    adults: 2,
    status: "active",
    track_flights: true,
    track_hotels: true,
    flight_prefs: { cabin: "economy", stops_mode: "any", airlines: [] },
    hotel_prefs: {
      rooms: 1,
      adults_per_room: 2,
      city: "Bend",
      room_selection_mode: "cheapest",
      preferred_room_types: [],
      preferred_views: [],
    },
    notification_prefs: { threshold_type: "trip_total", threshold_value: "1500", email_enabled: true },
    created_at: "2026-01-15T10:00:00Z",
    updated_at: "2026-01-20T15:30:00Z",
    purchases: [],
    excluded_offers: [],
    alert_adjustment: null,
    ...overrides,
  };
}

const FLIGHTS_BOUGHT = trip({
  track_flights: false,
  purchases: [FLIGHTS],
  alert_adjustment: {
    threshold_type: "hotel",
    threshold_value: "988.00",
    notify_without_threshold: false,
    reason: REASON,
  },
});

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={<div>Loading…</div>}>
        <EditTripPage params={Promise.resolve({ tripId: "t1" })} />
      </Suspense>,
    );
  });
  await waitFor(() => expect(screen.getByText(/^Update settings for/)).toBeInTheDocument());
}

function save() {
  return userEvent.click(screen.getByRole("button", { name: "Save Changes" }));
}

beforeEach(() => {
  jest.clearAllMocks();
  getDetails.mockResolvedValue({ data: { trip: FLIGHTS_BOUGHT, price_history: [] } });
  update.mockResolvedValue({ data: {} });
  undoPurchase.mockResolvedValue(undefined);
});

describe("Edit trip with a bought side", () => {
  it("shows the record line with Undo in place of the flights switch", async () => {
    await renderPage();
    expect(screen.getByTestId("purchase-record-flight")).toHaveTextContent("Flights bought Aug 1 · $512 · UA508");
    expect(screen.queryByLabelText("Track Flight Prices")).not.toBeInTheDocument();
    // The hotel side is untouched.
    expect(screen.getByLabelText("Track Hotel Prices")).toBeChecked();
  });

  it("shows why the alert changed under the alert fields", async () => {
    await renderPage();
    expect(screen.getByTestId("alert-adjustment-reason")).toHaveTextContent(REASON);
  });

  it("shows no reason when there is nothing to say", async () => {
    getDetails.mockResolvedValue({ data: { trip: trip(), price_history: [] } });
    await renderPage();
    expect(screen.queryByTestId("alert-adjustment-reason")).not.toBeInTheDocument();
  });

  it("keeps tracking off on Save after a mark (not refused)", async () => {
    await renderPage();
    await save();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][1]).toMatchObject({ track_flights: false, track_hotels: true });
  });

  it("turns the switch on after Undo, and Save sends tracking on", async () => {
    await renderPage();
    getDetails.mockResolvedValue({ data: { trip: trip(), price_history: [] } });
    await userEvent.click(screen.getByTestId("purchase-undo-flight"));

    expect(undoPurchase).toHaveBeenCalledWith("t1", "pf");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Flights are tracked again."));
    await waitFor(() => expect(screen.getByLabelText("Track Flight Prices")).toBeChecked());
    expect(screen.queryByTestId("purchase-record-flight")).not.toBeInTheDocument();

    await save();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][1]).toMatchObject({ track_flights: true, track_hotels: true });
  });

  it("turns the switch on after Undo even when the reload fails", async () => {
    await renderPage();
    getDetails.mockRejectedValue(new Error("network"));
    await userEvent.click(screen.getByTestId("purchase-undo-flight"));
    await waitFor(() => expect(screen.getByLabelText("Track Flight Prices")).toBeChecked());
  });

  it("treats an already-undone purchase as undone, with no error toast", async () => {
    undoPurchase.mockRejectedValue(new ApiError(404, "Not Found", "Purchase not found."));
    await renderPage();
    getDetails.mockResolvedValue({ data: { trip: trip(), price_history: [] } });
    await userEvent.click(screen.getByTestId("purchase-undo-flight"));
    await waitFor(() => expect(screen.getByLabelText("Track Flight Prices")).toBeChecked());
    expect(toast.error).not.toHaveBeenCalled();
    expect(getDetails).toHaveBeenCalledTimes(2);
  });

  it("keeps the record and shows a toast when Undo fails", async () => {
    undoPurchase.mockRejectedValue(new Error("network"));
    await renderPage();
    await userEvent.click(screen.getByTestId("purchase-undo-flight"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Failed to undo"));
    expect(screen.getByTestId("purchase-record-flight")).toBeInTheDocument();
  });

  it("shows the server's detail when Undo fails with one", async () => {
    undoPurchase.mockRejectedValue(new ApiError(500, "Server Error", "Database error"));
    await renderPage();
    await userEvent.click(screen.getByTestId("purchase-undo-flight"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Database error"));
  });

  it("can save a trip with both sides booked", async () => {
    getDetails.mockResolvedValue({
      data: {
        trip: trip({ track_flights: false, track_hotels: false, purchases: [FLIGHTS, HOTEL] }),
        price_history: [],
      },
    });
    await renderPage();
    expect(screen.getByTestId("purchase-record-hotel")).toHaveTextContent("Hotel booked Aug 2 · $1,488.50 · Eviva");
    const name = screen.getByLabelText(/Trip Name/i);
    await userEvent.clear(name);
    await userEvent.type(name, "Bend again");
    await save();
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][1]).toMatchObject({
      name: "Bend again",
      track_flights: false,
      track_hotels: false,
    });
  });

  it("reloads and syncs the switch when Save is refused because a side was bought elsewhere", async () => {
    getDetails.mockResolvedValue({ data: { trip: trip(), price_history: [] } });
    update.mockRejectedValue(
      new ApiError(
        409,
        "Conflict",
        "That side of the trip is bought. Undo the purchase to track it again.",
        "https://vacation-price-tracker.dev/problems/side-bought",
      ),
    );
    await renderPage();
    getDetails.mockResolvedValue({ data: { trip: FLIGHTS_BOUGHT, price_history: [] } });
    await save();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "That side of the trip is bought. Undo the purchase to track it again.",
      ),
    );
    await waitFor(() => expect(screen.getByTestId("purchase-record-flight")).toBeInTheDocument());
    expect(screen.queryByLabelText("Track Flight Prices")).not.toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });
});
