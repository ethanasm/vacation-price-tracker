import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";
import { Suspense } from "react";

// The sign band draws the app header, which needs auth/theme providers these tests do not mount.
// The assistant is allowed; ai-permission.test.tsx covers asking for it.
jest.mock("@/components/ui/theme-toggle", () => ({ ThemeToggle: () => null }));
jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { ai_sharing_allowed: true }, setAiSharing: jest.fn() }),
}));

jest.mock("@/components/shell/app-header", () => ({ AppHeader: () => null }));

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/lib/sse-provider", () => ({ useSSEContextOptional: () => null }));

// Mock recharts so the chart renders cheaply in jsdom.
jest.mock("recharts", () => ({
  LineChart: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="line-chart">{children}</div>
  ),
  Line: () => <div data-testid="chart-line" />,
  XAxis: () => null,
  YAxis: () => null,
  ReferenceDot: () => null,
  ReferenceLine: () => null,
  CartesianGrid: () => null,
}));
jest.mock("@/components/ui/chart", () => ({
  ChartContainer: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="chart-container">{children}</div>
  ),
  ChartTooltip: () => null,
  ChartTooltipContent: () => null,
}));

const snapshot = {
  id: "s1", created_at: "2025-08-01T00:00:00Z",
  flight_price: "142", hotel_price: "538", total_price: "680",
  flight_offers: [
    { id: "as", airline_code: "AS", price: "177", stops: 0,
      itineraries: [{ direction: "outbound", stops: 0, segments: [
        { carrier_code: "AS", flight_number: "AS1", departure_airport: "SFO", arrival_airport: "RDM",
          departure_time: "2025-08-22T07:05:00", arrival_time: "2025-08-22T09:00:00", duration_minutes: 115 }] }] },
    { id: "ua", airline_code: "UA", price: "142", stops: 1,
      itineraries: [{ direction: "outbound", stops: 1, segments: [
        { carrier_code: "UA", flight_number: "UA508", departure_airport: "SFO", arrival_airport: "DEN",
          departure_time: "2025-08-22T06:00:00", arrival_time: "2025-08-22T09:30:00", duration_minutes: 210 },
        { carrier_code: "AS", flight_number: "AS2201", departure_airport: "DEN", arrival_airport: "RDM",
          departure_time: "2025-08-22T10:40:00", arrival_time: "2025-08-22T12:10:00", duration_minutes: 90 }] }] },
    { id: "dl", airline_code: "DL", price: "142", stops: 0,
      itineraries: [{ direction: "outbound", stops: 0, segments: [
        { carrier_code: "DL", flight_number: "DL77", departure_airport: "SFO", arrival_airport: "RDM",
          departure_time: "2025-08-22T08:00:00", arrival_time: "2025-08-22T10:00:00", duration_minutes: 120 }] }] },
  ],
  hotel_offers: [
    { id: "river", name: "Riverhouse", price: "612", rating: 4, stable_key: "h1:riverhouse" },
    { id: "eviva", name: "Eviva", price: "538", rating: 3, stable_key: "h1:eviva" },
  ],
};

const trip = {
  id: "t1", name: "Test 2", origin_airport: "SFO", destination_code: "RDM",
  depart_date: "2025-08-22", return_date: "2025-08-26", status: "active",
  is_round_trip: true, adults: 2,
  current_flight_price: "142", current_hotel_price: "538", total_price: "680",
  hotel_prefs: { rooms: 1 }, track_flights: true, track_hotels: true,
};

jest.mock("@/lib/api", () => {
  class ApiError extends Error {
    status = 0;
    detail = "";
  }
  return {
    ApiError,
    api: {
      trips: {
        getDetails: jest.fn(async () => ({ data: { trip, price_history: [snapshot] } })),
        update: jest.fn(async () => ({ data: trip })),
        pickHotel: jest.fn(async (_id: string, key: string) => {
          const { data } = await jest.requireMock("@/lib/api").api.trips.getDetails();
          return { ...data, trip: { ...trip, picked_hotel: { key, name: "Riverhouse" } } };
        }),
      },
    },
  };
});

// Import after mocks.
import TripDetailPage from "@/app/trips/[tripId]/page";
import { api } from "@/lib/api";

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={<div>Loading…</div>}>
        <TripDetailPage params={Promise.resolve({ tripId: "t1" })} />
      </Suspense>,
    );
  });
}

// The accessible name of each flight radio leads with the operating airline
// name. We match by that name but skip the multi-carrier "Operated by …"
// subtitle (which can mention a second airline) so each airline resolves to a
// single row.
function findFlightRadio(name: RegExp): HTMLElement {
  const radios = screen.getAllByRole("radio");
  const matches = radios.filter((r) => {
    const text = r.textContent ?? "";
    const primary = text.split("Operated by")[0];
    return name.test(primary);
  });
  if (matches.length !== 1) {
    throw new Error(`Expected exactly one flight radio for ${name}, found ${matches.length}`);
  }
  return matches[0];
}

async function selectFlight(name: RegExp) {
  await userEvent.click(findFlightRadio(name));
}
async function selectHotel(name: RegExp) {
  // Hotels live behind the Hotels tab; switch to it before selecting.
  await userEvent.click(screen.getByRole("button", { name: /^Hotels$/ }));
  await userEvent.click(screen.getByRole("radio", { name }));
}

describe("Trip detail selection → total (verified)", () => {
  it("keeps the keyboard focus in the hotel list when the pick is cleared", async () => {
    await renderPage();
    await waitFor(() => expect(screen.getByText("Test 2")).toBeInTheDocument());
    await selectHotel(/Riverhouse/i);
    await userEvent.click(await screen.findByRole("button", { name: /Track the cheapest/ }));
    expect(screen.getByRole("radiogroup", { name: "Hotels" })).toHaveFocus();
  });

  it("Alaska (non-stop) + Riverhouse = $789", async () => {
    await renderPage();
    await waitFor(() => expect(screen.getByText("Test 2")).toBeInTheDocument());
    await selectFlight(/Alaska/i);
    await selectHotel(/Riverhouse/i);
    const total = screen.getByTestId("trip-total");
    expect(within(total).getByText("$789")).toBeInTheDocument();
    expect(screen.getByTestId("now-badge")).toHaveTextContent("Now $789");
    // The breakdown under the total names the hotel the total is for.
    expect(screen.getByTestId("pair-breakdown")).toHaveTextContent(/Riverhouse/);
  });

  it("the Now badge shows the chart view's own price", async () => {
    await renderPage();
    await waitFor(() => expect(screen.getByText("Test 2")).toBeInTheDocument());
    await selectFlight(/Alaska/i);
    await selectHotel(/Riverhouse/i);
    const views = screen.getByRole("group", { name: "Chart view" });
    await userEvent.click(within(views).getByRole("button", { name: "Flight" }));
    expect(screen.getByTestId("now-badge")).toHaveTextContent("Now $177");
    await userEvent.click(within(views).getByRole("button", { name: "Hotel" }));
    expect(screen.getByTestId("now-badge")).toHaveTextContent("Now $612");
    await userEvent.click(within(views).getByRole("button", { name: "Total" }));
    expect(screen.getByTestId("now-badge")).toHaveTextContent("Now $789");
  });

  it("United (1-stop) + Riverhouse = $754", async () => {
    await renderPage();
    await waitFor(() => expect(screen.getByText("Test 2")).toBeInTheDocument());
    await selectFlight(/United/i);
    await selectHotel(/Riverhouse/i);
    expect(within(screen.getByTestId("trip-total")).getByText("$754")).toBeInTheDocument();
    expect(screen.getByTestId("now-badge")).toHaveTextContent("Now $754");
  });

  it("Delta + Eviva = $680", async () => {
    await renderPage();
    await waitFor(() => expect(screen.getByText("Test 2")).toBeInTheDocument());
    await selectFlight(/Delta/i);
    await selectHotel(/Eviva/i);
    expect(within(screen.getByTestId("trip-total")).getByText("$680")).toBeInTheDocument();
    expect(screen.getByTestId("now-badge")).toHaveTextContent("Now $680");
  });

  it("saves an alert price from the trip page and reads the trip again", async () => {
    await renderPage();
    const reads = jest.mocked(api.trips.getDetails).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Set an alert" }));
    fireEvent.change(screen.getByLabelText("Alert me when the total is below"), { target: { value: "700" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(api.trips.update).toHaveBeenCalledWith("t1", {
      notification_prefs: {
        threshold_type: "trip_total",
        threshold_value: 700,
        notify_without_threshold: false,
        email_enabled: true,
      },
    });
    expect(jest.mocked(api.trips.getDetails).mock.calls.length).toBe(reads + 1);
    expect(screen.queryByTestId("alert-editor")).not.toBeInTheDocument();
  });

  it("keeps the alert editor open when the save fails", async () => {
    jest.mocked(api.trips.update).mockRejectedValueOnce(new Error("offline"));
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: "Set an alert" }));
    fireEvent.change(screen.getByLabelText("Alert me when the total is below"), { target: { value: "700" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(screen.getByTestId("alert-editor")).toBeInTheDocument();
  });

  it("selects with the radio and opens the panel with the row's Details button", async () => {
    await renderPage();
    await waitFor(() => expect(screen.getByText("Test 2")).toBeInTheDocument());
    const alaska = findFlightRadio(/Alaska/i);
    await userEvent.click(alaska);
    expect(alaska).toHaveAttribute("aria-checked", "true");
    const details = screen.getByRole("button", { name: /^Details: Alaska/ });
    expect(details).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(details);
    expect(screen.getByRole("button", { name: /^Hide: Alaska/ })).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(screen.getByRole("button", { name: /^Hide: Alaska/ }));
    expect(screen.getByRole("button", { name: /^Details: Alaska/ })).toHaveAttribute("aria-expanded", "false");
    expect(alaska).toHaveAttribute("aria-checked", "true");
  });
});

describe("Trip detail offers come from one check", () => {
  it("reads both sides from the older complete check when the newest one missed the hotel", async () => {
    // The newest check found flights only. Reading it would leave the hotel
    // empty; the hero must show the pair from the newest check that found both.
    const flightOnly = {
      ...snapshot,
      id: "s2",
      created_at: "2025-08-02T00:00:00Z",
      flight_price: "150",
      hotel_price: null,
      total_price: "150",
      flight_offers: snapshot.flight_offers.map((f) => ({ ...f, price: "150" })),
      hotel_offers: [],
    };
    (api.trips.getDetails as jest.Mock).mockResolvedValueOnce({
      data: {
        trip: { ...trip, current_flight_price: "150", current_hotel_price: null, total_price: "150" },
        price_history: [flightOnly, snapshot],
      },
    });
    await renderPage();
    await waitFor(() => expect(screen.getByText("Test 2")).toBeInTheDocument());
    // Cheapest pair in s1: $142 flight + $538 Eviva.
    expect(within(screen.getByTestId("trip-total")).getByText("$680")).toBeInTheDocument();
    await selectHotel(/Riverhouse/i);
    expect(within(screen.getByTestId("trip-total")).getByText("$754")).toBeInTheDocument();
  });
  it("reads both sides from the older complete check when the newest one missed the flight", async () => {
    const hotelOnly = {
      ...snapshot,
      id: "s2",
      created_at: "2025-08-02T00:00:00Z",
      flight_price: null,
      hotel_price: "400",
      total_price: "400",
      flight_offers: [],
      hotel_offers: snapshot.hotel_offers.map((h) => ({ ...h, price: "400" })),
    };
    (api.trips.getDetails as jest.Mock).mockResolvedValueOnce({
      data: {
        trip: { ...trip, current_flight_price: null, current_hotel_price: "400", total_price: "400" },
        price_history: [hotelOnly, snapshot],
      },
    });
    await renderPage();
    await waitFor(() => expect(screen.getByText("Test 2")).toBeInTheDocument());
    // Cheapest pair in s1: $142 flight + $538 Eviva, not s2's $400 hotel alone.
    expect(within(screen.getByTestId("trip-total")).getByText("$680")).toBeInTheDocument();
  });
});
