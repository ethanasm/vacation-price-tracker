import { act, render, screen, waitFor, within } from "@testing-library/react";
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
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

jest.mock("recharts", () => ({
  LineChart: ({ children }: { children: React.ReactNode }) => <div data-testid="line-chart">{children}</div>,
  Line: () => <div data-testid="chart-line" />,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  ReferenceDot: () => <div data-testid="chart-lowest" />,
  ReferenceArea: () => null,
}));
jest.mock("@/components/ui/chart", () => ({
  ChartContainer: ({ children }: { children: React.ReactNode }) => <div data-testid="chart-container">{children}</div>,
  ChartTooltip: () => null,
  ChartTooltipContent: () => null,
}));

function flight(id: string, carrier: string, num: string, price: string, stableKey: string | null) {
  return {
    id,
    airline_code: carrier,
    price,
    stops: 0,
    stable_key: stableKey,
    itineraries: [
      {
        direction: "outbound",
        stops: 0,
        segments: [
          {
            carrier_code: carrier,
            flight_number: num,
            departure_airport: "SFO",
            arrival_airport: "RDM",
            departure_time: "2026-08-22T07:05:00",
            arrival_time: "2026-08-22T09:00:00",
            duration_minutes: 115,
          },
        ],
      },
    ],
  };
}

const AS = flight("as", "AS", "AS1", "177", "f1:2026-08-22:AS1");
const UA = flight("ua", "UA", "UA508", "142", "f1:2026-08-22:UA508");
const DL = flight("dl", "DL", "DL77", "160", null);
const RIVER = { id: "river", name: "Riverhouse", price: "612", rating: 4, stable_key: "h1:riverhouse" };
const EVIVA = { id: "eviva", name: "Eviva", price: "538", rating: 3, stable_key: "h1:eviva" };

function snapshot(flights: unknown[], hotels: unknown[]) {
  return {
    id: "s1",
    created_at: "2026-08-01T00:00:00Z",
    flight_price: "142",
    hotel_price: "538",
    total_price: "680",
    flight_offers: flights,
    hotel_offers: hotels,
  };
}

const trip = {
  id: "t1",
  name: "Test 2",
  origin_airport: "SFO",
  destination_code: "RDM",
  depart_date: "2026-08-22",
  return_date: "2026-08-26",
  status: "active",
  is_round_trip: true,
  adults: 2,
  current_flight_price: "142",
  current_hotel_price: "538",
  total_price: "680",
  hotel_prefs: { rooms: 1 },
  track_flights: true,
  track_hotels: true,
};

function detail(flights: unknown[], hotels: unknown[]) {
  return { data: { trip, price_history: [snapshot(flights, hotels)] } };
}

jest.mock("@/lib/api", () => {
  class ApiError extends Error {
    status: number;
    detail: string;
    constructor(status: number, message: string, detail?: string) {
      super(message);
      this.status = status;
      this.detail = detail ?? message;
    }
  }
  return {
    ApiError,
    api: {
      trips: {
        getDetails: jest.fn(),
        excludeOffer: jest.fn(),
        pickHotel: jest.fn(async (_id: string, key: string) => {
          const { data } = await jest.requireMock("@/lib/api").api.trips.getDetails();
          return { ...data, trip: { ...trip, picked_hotel: { key, name: "Riverhouse" } } };
        }),
      },
    },
  };
});

import TripDetailPage from "@/app/trips/[tripId]/page";
import { ApiError, api } from "@/lib/api";
import { toast } from "sonner";

const getDetails = api.trips.getDetails as jest.Mock;
const excludeOffer = api.trips.excludeOffer as jest.Mock;

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={<div>Loading…</div>}>
        <TripDetailPage params={Promise.resolve({ tripId: "t1" })} />
      </Suspense>,
    );
  });
  await waitFor(() => expect(screen.getByText("Test 2")).toBeInTheDocument());
}

function flightRadio(name: RegExp): HTMLElement {
  const matches = screen.getAllByRole("radio").filter((r) => name.test(r.textContent ?? ""));
  if (matches.length !== 1) throw new Error(`Expected one radio for ${name}, found ${matches.length}`);
  return matches[0];
}

/** A row's panel opens from its labelled Details button, not its radio. */
async function openDetails(name: RegExp) {
  await userEvent.click(screen.getByRole("button", { name: new RegExp(`^Details: ${name.source}`) }));
}

async function openHotels() {
  await userEvent.click(screen.getByRole("button", { name: /^Hotels$/ }));
}

beforeEach(() => {
  jest.clearAllMocks();
  getDetails.mockResolvedValue(detail([AS, UA, DL], [RIVER, EVIVA]));
  excludeOffer.mockResolvedValue({ data: {} });
});

describe("Remove from tracking on trip detail", () => {
  it("shows the action only inside an expanded row", async () => {
    await renderPage();
    expect(screen.queryByRole("button", { name: /^Remove .+ from tracking$/ })).not.toBeInTheDocument();
    await userEvent.click(flightRadio(/Alaska/));
    expect(screen.queryByRole("button", { name: /^Remove .+ from tracking$/ })).not.toBeInTheDocument();
    await openDetails(/Alaska/);
    expect(screen.getByRole("button", { name: /^Remove .+ from tracking$/ })).toBeInTheDocument();
  });

  it("removes an expanded flight by its server stable_key and refetches the trip", async () => {
    await renderPage();
    expect(getDetails).toHaveBeenCalledTimes(1);
    await openDetails(/Alaska/);
    await userEvent.click(screen.getByRole("button", { name: /^Remove .+ from tracking$/ }));
    expect(excludeOffer).toHaveBeenCalledWith("t1", "flight", "f1:2026-08-22:AS1");
    await waitFor(() => expect(getDetails).toHaveBeenCalledTimes(2));
  });

  it("confirms the remove in a toast", async () => {
    await renderPage();
    await openDetails(/Alaska/);
    await userEvent.click(screen.getByRole("button", { name: /^Remove .+ from tracking$/ }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Removed from tracking. Restore it from trip settings.",
      ),
    );
  });

  it("names the offer in the Remove button's accessible name", async () => {
    await renderPage();
    await openDetails(/Alaska/);
    expect(
      screen.getByRole("button", { name: "Remove Alaska $177 from tracking" }),
    ).toBeInTheDocument();
    await openHotels();
    await openDetails(/Riverhouse/);
    expect(screen.getByRole("button", { name: "Remove Riverhouse from tracking" })).toBeInTheDocument();
  });

  it("keeps the page and shows an error toast when the refetch after a remove fails", async () => {
    await renderPage();
    await openDetails(/Alaska/);
    getDetails.mockRejectedValue(new ApiError(500, "Server Error", "Database error"));
    await userEvent.click(screen.getByRole("button", { name: /^Remove .+ from tracking$/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Database error"));
    expect(screen.getByText("Test 2")).toBeInTheDocument();
    expect(flightRadio(/United/)).toBeInTheDocument();
  });

  it("removes an expanded hotel by its server stable_key", async () => {
    await renderPage();
    await openHotels();
    await openDetails(/Riverhouse/);
    await userEvent.click(screen.getByRole("button", { name: /^Remove .+ from tracking$/ }));
    expect(excludeOffer).toHaveBeenCalledWith("t1", "hotel", "h1:riverhouse");
    await waitFor(() => expect(getDetails).toHaveBeenCalledTimes(2));
  });

  it("hides the action for an offer without a stable_key", async () => {
    await renderPage();
    await openDetails(/Delta/);
    expect(screen.getByRole("button", { name: /^Hide: Delta/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByRole("button", { name: /^Remove .+ from tracking$/ })).not.toBeInTheDocument();
  });

  it("hides the action for a hotel without a stable_key", async () => {
    getDetails.mockResolvedValue(detail([AS, UA], [{ ...RIVER, stable_key: null }, EVIVA]));
    await renderPage();
    await openHotels();
    const river = screen.getByRole("radio", { name: /Riverhouse/ });
    // Without its key it can't be saved as the pick either.
    expect(river).toBeDisabled();
    // Nothing to remove, so no panel and no Details button.
    expect(screen.queryByRole("button", { name: /^Details: Riverhouse/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Remove .+ from tracking$/ })).not.toBeInTheDocument();
  });

  it("keeps the picked flight when a hotel is removed", async () => {
    await renderPage();
    // Pick a flight that is not the cheapest so a reset would be visible.
    await userEvent.click(flightRadio(/Alaska/));
    await openHotels();
    await userEvent.click(screen.getByRole("radio", { name: /Riverhouse/ }));
    await openDetails(/Riverhouse/);
    expect(within(screen.getByTestId("trip-total")).getByText("$789")).toBeInTheDocument();

    getDetails.mockResolvedValue(detail([AS, UA, DL], [EVIVA]));
    await userEvent.click(screen.getByRole("button", { name: /^Remove .+ from tracking$/ }));

    // Alaska $177 stays picked; the hotel falls back to the cheapest left, Eviva $538.
    await waitFor(() =>
      expect(within(screen.getByTestId("trip-total")).getByText("$715")).toBeInTheDocument(),
    );
    // The API clears the pick with the hotel, so the cheapest is tracked, not picked.
    expect(screen.getByRole("radio", { name: /Eviva/ })).toHaveTextContent("Cheapest");
    await userEvent.click(screen.getByRole("button", { name: /^Flights$/ }));
    expect(flightRadio(/Alaska/)).toHaveAttribute("aria-checked", "true");
  });

  it("picks the next cheapest flight when the picked flight is removed", async () => {
    await renderPage();
    // United ($142) is preselected as the cheapest.
    const united = flightRadio(/United/);
    expect(united).toHaveAttribute("aria-checked", "true");
    await openDetails(/United/);

    getDetails.mockResolvedValue(detail([AS, DL], [RIVER, EVIVA]));
    await userEvent.click(screen.getByRole("button", { name: /^Remove .+ from tracking$/ }));

    // Delta $160 is now the cheapest flight; Eviva $538 stays picked.
    await waitFor(() => expect(flightRadio(/Delta/)).toHaveAttribute("aria-checked", "true"));
    expect(within(screen.getByTestId("trip-total")).getByText("$698")).toBeInTheDocument();
  });

  it("disables the action while the request is in flight", async () => {
    let resolve: (value: unknown) => void = () => {};
    excludeOffer.mockReturnValue(new Promise((r) => (resolve = r)));
    await renderPage();
    await openDetails(/Alaska/);
    const button = screen.getByRole("button", { name: /^Remove .+ from tracking$/ });
    await userEvent.click(button);
    expect(button).toBeDisabled();
    await act(async () => resolve({ data: {} }));
  });

  it("shows an error toast and keeps the row when the request fails", async () => {
    excludeOffer.mockRejectedValue(new ApiError(422, "Unprocessable", "Too many removed options"));
    await renderPage();
    await openDetails(/Alaska/);
    await userEvent.click(screen.getByRole("button", { name: /^Remove .+ from tracking$/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Too many removed options"));
    expect(getDetails).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /^Remove .+ from tracking$/ })).toBeEnabled();
  });

  it("shows a generic error toast for a non-API failure", async () => {
    excludeOffer.mockRejectedValue(new Error("network"));
    await renderPage();
    await openDetails(/Alaska/);
    await userEvent.click(screen.getByRole("button", { name: /^Remove .+ from tracking$/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Failed to remove from tracking"));
  });
});
