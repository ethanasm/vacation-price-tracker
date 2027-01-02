import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type React from "react";
import { Suspense } from "react";

// The assistant is allowed; ai-permission.test.tsx covers asking for it.
jest.mock("@/components/ui/theme-toggle", () => ({ ThemeToggle: () => null }));
jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { ai_sharing_allowed: true }, setAiSharing: jest.fn() }),
}));

jest.mock("@/components/shell/app-header", () => ({ AppHeader: () => null }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
const mockMute = jest.fn();
const mockUnmute = jest.fn();
const mockSse = { priceUpdates: [], muteTripToasts: mockMute };
jest.mock("@/lib/sse-provider", () => ({ useSSEContextOptional: () => mockSse }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("recharts", () => ({
  LineChart: ({ children, data }: { children: React.ReactNode; data: { day: string }[] }) => (
    <div data-testid="line-chart" data-days={data.map((row) => row.day).join(",")}>
      {children}
    </div>
  ),
  Line: ({ strokeDasharray, dataKey, isAnimationActive }: { strokeDasharray?: string; dataKey: string; isAnimationActive?: boolean }) => (
    <div
      data-testid={strokeDasharray ? "chart-gap-link" : "chart-line"}
      data-key={dataKey}
      data-animated={String(isAnimationActive ?? true)}
    />
  ),
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  ReferenceDot: () => <div data-testid="chart-lowest" />,
  ReferenceArea: () => null,
  ReferenceLine: ({ y }: { y?: number }) => (y === undefined ? null : <div data-testid="chart-alert">{y}</div>),
}));
jest.mock("@/components/ui/chart", () => ({
  ChartContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ChartTooltip: () => null,
  ChartTooltipContent: () => null,
}));

const mockFeatures = { multiCityTrips: true, ready: true, refresh: jest.fn().mockResolvedValue(undefined) };
jest.mock("@/context/FeaturesContext", () => ({ useFeatures: () => mockFeatures }));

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
    api: { trips: { getDetails: jest.fn(), pickFlight: jest.fn(), setLegGrouping: jest.fn() } },
  };
});

import TripDetailPage from "@/app/trips/[tripId]/page";
import { ApiError, api } from "@/lib/api";
import { localDayKey } from "@/lib/local-day";
import { toast } from "sonner";

const getDetails = api.trips.getDetails as jest.Mock;
const pickFlight = api.trips.pickFlight as jest.Mock;

const opt = (n: string, day: string, price: string) => ({
  key: `${day}:${n}`,
  label: n,
  price,
  price_kind: "from",
  departure_time: `${day}T11:45:00`,
  arrival_time: `${day}T15:00:00`,
  duration_minutes: 615,
  stops: 0,
  segments: [],
});

const OLD_OFFER = {
  id: "o1",
  airline_code: "UA",
  price: "1446",
  stops: 0,
  stable_key: "f1:2027-05-04:UA837|rt",
  round_trip_total: true,
  itineraries: [
    {
      direction: "outbound",
      stops: 0,
      segments: [
        {
          carrier_code: "UA",
          flight_number: "UA837",
          departure_airport: "SFO",
          arrival_airport: "NRT",
          departure_time: "2027-05-04T11:45:00",
          arrival_time: "2027-05-05T15:00:00",
          duration_minutes: 615,
        },
      ],
    },
  ],
};

function snap(day: string, key: string | null, flight: string) {
  return {
    id: `s-${day}`,
    created_at: `2027-05-${day}T12:00:00Z`,
    flight_price: flight,
    hotel_price: null,
    total_price: flight,
    flight_basis_key: key,
    flight_offers: day === "07" ? [OLD_OFFER] : [],
    hotel_offers: [],
  };
}

const TRIP = {
  id: "t1",
  name: "Tokyo",
  origin_airport: "SFO",
  destination_code: "NRT",
  depart_date: "2027-05-04",
  return_date: "2027-05-18",
  status: "active",
  is_round_trip: true,
  adults: 1,
  current_flight_price: "1446",
  current_hotel_price: null,
  total_price: "1446",
  track_flights: true,
  track_hotels: false,
  purchases: [],
  flight_basis_key: "k2",
  // Late on May 6 by the viewer's clock: already May 7 in UTC west of Greenwich. Reads "since May 6".
  flight_series_since: new Date(2027, 4, 6, 23, 59).toISOString(),
  separated_from_price: null,
  legs: [
    {
      id: "leg-0",
      position: 0,
      origin: "SFO",
      destination: "NRT",
      depart_date: "2027-05-04",
      ticket_id: "t-0",
      picked_key: null,
      picked_label: null,
      board: { created_at: "2027-05-07T06:00:00Z", stale: false, options: [opt("UA837", "2027-05-04", "1446.00"), opt("NH7", "2027-05-04", "1510.00")] },
    },
    {
      id: "leg-1",
      position: 1,
      origin: "NRT",
      destination: "SFO",
      depart_date: "2027-05-18",
      ticket_id: "t-0",
      picked_key: null,
      picked_label: null,
      board: { created_at: "2027-05-07T06:00:00Z", stale: false, options: [opt("UA838", "2027-05-18", "1446.00")] },
    },
  ],
  tickets: [{ id: "t-0", position: 0, kind: "round_trip", leg_ids: ["leg-0", "leg-1"], status: "ok", price: "1446.00" }],
};

const HISTORY = [snap("07", "k2", "1446"), snap("06", "k2", "1500"), snap("05", "k1", "900"), snap("04", "k1", "950")];

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={<div>Loading…</div>}>
        <TripDetailPage params={Promise.resolve({ tripId: "t1" })} />
      </Suspense>,
    );
  });
  await waitFor(() => expect(screen.getByText("Tokyo")).toBeInTheDocument());
}

beforeEach(() => {
  jest.clearAllMocks();
  mockMute.mockReturnValue(mockUnmute);
  mockFeatures.multiCityTrips = true;
  getDetails.mockResolvedValue({ data: { trip: TRIP, price_history: HISTORY } });
});

test("flag on: renders leg rows, not the combinations list", async () => {
  await renderPage();
  expect(screen.getByTestId("leg-rows")).toBeInTheDocument();
  expect(screen.queryByRole("radiogroup", { name: "Flights" })).not.toBeInTheDocument();
  expect(screen.getByTestId("pair-hero")).toHaveTextContent("Cheapest right now, flights");
  expect(screen.getByTestId("route-chain")).toHaveTextContent("SFO to NRT to SFO");
});

test("flag off: renders the combinations list", async () => {
  mockFeatures.multiCityTrips = false;
  await renderPage();
  expect(screen.queryByTestId("leg-rows")).not.toBeInTheDocument();
  expect(screen.getByRole("radiogroup", { name: "Flights" })).toBeInTheDocument();
});

test("a pick replaces the trip with the response and updates the hero subtitle", async () => {
  const picked = JSON.parse(JSON.stringify(TRIP));
  picked.legs[0].picked_key = "2027-05-04:NH7";
  picked.legs[0].picked_label = "NH7";
  pickFlight.mockResolvedValue({ trip: picked, price_history: HISTORY });
  await renderPage();
  expect(screen.getByTestId("pair-hero")).toHaveTextContent("Cheapest right now, flights");
  fireEvent.click(screen.getByTestId("leg-row-0"));
  await act(async () => {
    fireEvent.click(screen.getByTestId("leg-option-0-1"));
  });
  expect(pickFlight).toHaveBeenCalledWith("t1", "leg-0", "2027-05-04:NH7");
  await waitFor(() => expect(screen.getByTestId("leg-row-0")).toHaveTextContent("NH7"));
  expect(screen.getByTestId("pair-hero")).toHaveTextContent("Your pick, flights");
});

test("picking a non-cheapest outbound flight alongside a picked hotel says 'Your pick, flights and hotel'", async () => {
  const withHotel = JSON.parse(JSON.stringify(TRIP));
  withHotel.track_hotels = true;
  withHotel.hotel_prefs = { rooms: 1, adults_per_room: 1, city: "Tokyo" };
  withHotel.picked_hotel = { key: "h1:pleasant", name: "Pleasant Inn" };
  withHotel.legs[0].picked_key = "2027-05-04:NH7";
  withHotel.legs[0].picked_label = "NH7";
  getDetails.mockResolvedValue({ data: { trip: withHotel, price_history: HISTORY } });
  await renderPage();
  expect(screen.getByTestId("pair-hero")).toHaveTextContent("Your pick, flights and hotel");
  expect(screen.getByTestId("pair-hero")).not.toHaveTextContent("Cheapest flights");
});

describe("a new pick on a round trip", () => {
  /** The server's answer to picking NH7: its check is running. */
  function pricingTrip(price: string | null, stale: boolean) {
    const trip = JSON.parse(JSON.stringify(TRIP));
    trip.legs[0].picked_key = "2027-05-04:NH7";
    trip.legs[0].picked_label = "NH7";
    trip.legs[1].board.stale = stale;
    trip.tickets[0] = { ...trip.tickets[0], status: "pricing", price };
    if (price) trip.current_flight_price = price;
    trip.flight_basis_key = "k3";
    trip.flight_series_since = null;
    return trip;
  }

  async function pickNh7() {
    await renderPage();
    fireEvent.click(screen.getByTestId("leg-row-0"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("leg-option-0-1"));
    });
  }

  afterEach(() => jest.useRealTimers());

  test("shows as picked before the server answers, without dimming the list", async () => {
    pickFlight.mockReturnValue(new Promise(() => {}));
    await pickNh7();
    expect(screen.getByTestId("leg-option-0-1")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("leg-row-0")).toHaveTextContent("NH7");
    expect(screen.getByTestId("leg-option-0-1").className).not.toContain("opacity");
  });

  test("shows its listed price at once and keeps the chart until its check lands", async () => {
    pickFlight.mockResolvedValue({ trip: pricingTrip("1510.00", true), price_history: HISTORY });
    await pickNh7();
    expect(screen.getByTestId("trip-total")).toHaveTextContent("$1,510");
    expect(screen.getByTestId("ticket-price-0")).toHaveTextContent("$1,510");
    expect(screen.queryByText("Pricing")).not.toBeInTheDocument();
    // The outbounds' prices still hold: the only line that reads aloud is the hero's.
    expect(screen.getByRole("status")).toHaveTextContent("Checking today's price");
    expect(screen.getByTestId("line-chart")).toHaveAttribute("data-days", "2027-05-06,2027-05-07");
    expect(screen.getAllByText("Checking today's price")).toHaveLength(2);
    expect(screen.getByText("Checking these flights' price")).toBeInTheDocument();
    expect(screen.getByTestId("book-flight")).toBeDisabled();
    expect(mockMute).toHaveBeenCalledWith("t1");
    // The returns were priced for the other outbound.
    fireEvent.click(screen.getByTestId("leg-row-1"));
    expect(within(screen.getByTestId("leg-rows")).getByRole("status")).toHaveTextContent("Getting prices with NH7. This usually takes under 30 seconds");
  });

  test("the check's prices replace them and the toasts come back", async () => {
    jest.useFakeTimers();
    pickFlight.mockResolvedValue({ trip: pricingTrip("1510.00", true), price_history: HISTORY });
    await pickNh7();
    const done = pricingTrip("1499.00", false);
    done.tickets[0].status = "ok";
    done.current_flight_price = "1499.00";
    getDetails.mockResolvedValue({ data: { trip: done, price_history: [snap("08", "k3", "1499"), ...HISTORY] } });
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    expect(screen.getByTestId("trip-total")).toHaveTextContent("$1,499");
    expect(screen.getByTestId("line-chart")).toHaveAttribute("data-days", "2027-05-08");
    expect(mockUnmute).toHaveBeenCalled();
    expect(screen.queryByText("Checking today's price")).not.toBeInTheDocument();
    expect(screen.getByTestId("book-flight")).toBeEnabled();
  });

  test("today's place stands beside an earlier check until the price lands", async () => {
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString();
    const found = { ...snap("06", "k3", "1510"), id: "found", created_at: day(1) };
    pickFlight.mockResolvedValue({ trip: pricingTrip("1510.00", false), price_history: [found] });
    await pickNh7();
    const both = `${localDayKey(day(1))},${localDayKey(day(0))}`;
    expect(screen.getByTestId("line-chart")).toHaveAttribute("data-days", both);
    // An animated line would draw itself again on every read.
    expect(screen.getByTestId("chart-line")).toHaveAttribute("data-animated", "false");
  });

  test("saving a split leaves the chart alone until a check runs", async () => {
    const trip = pricingTrip("1510.00", false);
    trip.tickets[0].status = "pick_not_found";
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    const found = { ...snap("06", "k3", "1510"), id: "found", created_at: yesterday };
    getDetails.mockResolvedValue({ data: { trip, price_history: [found] } });
    (api.trips.setLegGrouping as jest.Mock).mockReturnValue(new Promise(() => {}));
    await renderPage();
    fireEvent.click(screen.getByTestId("leg-row-0"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("leg-book-separately-0"));
    });
    expect(api.trips.setLegGrouping).toHaveBeenCalled();
    expect(screen.getAllByText("Checking today's price").length).toBeGreaterThan(0);
    expect(screen.getByTestId("line-chart")).toHaveAttribute("data-days", localDayKey(yesterday));
  });

  test("with no listed price the last total stays, marked as updating", async () => {
    pickFlight.mockResolvedValue({ trip: pricingTrip(null, true), price_history: HISTORY });
    await pickNh7();
    expect(screen.getByTestId("trip-total")).toHaveTextContent("$1,446");
    expect(within(screen.getByTestId("pair-hero")).getByRole("status")).toHaveTextContent("Checking today's price");
    // Nowhere does the last pick's price stand beside the new flights' name.
    expect(within(screen.getByTestId("pair-breakdown")).getByText("Checking")).toBeInTheDocument();
    expect(screen.queryByTestId("now-badge")).not.toBeInTheDocument();
  });

  test("a read overtaken by a pick does not put the old pick back", async () => {
    jest.useFakeTimers();
    getDetails.mockResolvedValue({ data: { trip: pricingTrip("1510.00", false), price_history: HISTORY } });
    await renderPage();
    let land: (value: unknown) => void = () => {};
    getDetails.mockReturnValueOnce(new Promise((resolve) => (land = resolve)));
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    const repicked = pricingTrip("1446.00", false);
    repicked.legs[0].picked_key = "2027-05-04:UA837";
    pickFlight.mockResolvedValue({ trip: repicked, price_history: HISTORY });
    fireEvent.click(screen.getByTestId("leg-row-0"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("leg-option-0-0"));
    });
    await act(async () => {
      land({ data: { trip: pricingTrip("1510.00", false), price_history: HISTORY } });
    });
    expect(screen.getByTestId("leg-option-0-0")).toHaveAttribute("aria-checked", "true");
  });

  test("a pick that could not be saved goes back to what the server has", async () => {
    pickFlight.mockRejectedValue(new TypeError("Failed to fetch"));
    await pickNh7();
    expect(toast.error).toHaveBeenCalledWith("Couldn't save that. Try again");
    await waitFor(() => expect(screen.getByTestId("leg-option-0-1")).toHaveAttribute("aria-checked", "false"));
  });

  test("a pick that could not be saved is undone even when the page can't be read again", async () => {
    await renderPage();
    pickFlight.mockRejectedValue(new TypeError("Failed to fetch"));
    getDetails.mockRejectedValue(new TypeError("Failed to fetch"));
    fireEvent.click(screen.getByTestId("leg-row-0"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("leg-option-0-1"));
    });
    expect(screen.getByTestId("leg-option-0-1")).toHaveAttribute("aria-checked", "false");
    expect(screen.getByTestId("leg-row-0")).toHaveTextContent("Cheapest today");
  });

  test("a read that lands while a pick is being saved does not hide it, and other rows wait", async () => {
    jest.useFakeTimers();
    const before = pricingTrip("1510.00", false);
    getDetails.mockResolvedValue({ data: { trip: before, price_history: HISTORY } });
    await renderPage();
    pickFlight.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByTestId("leg-row-0"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("leg-option-0-0"));
    });
    const reads = getDetails.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    expect(getDetails.mock.calls.length).toBe(reads + 1);
    expect(screen.getByTestId("leg-option-0-0")).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByTestId("leg-row-1"));
    fireEvent.click(screen.getByTestId("leg-option-1-0"));
    expect(pickFlight).toHaveBeenCalledTimes(1);
  });
});

test("shows the server message when a pick is refused", async () => {
  pickFlight.mockRejectedValue(new ApiError(409, "Conflict", "Picking flights is turned off right now."));
  await renderPage();
  fireEvent.click(screen.getByTestId("leg-row-0"));
  await act(async () => {
    fireEvent.click(screen.getByTestId("leg-option-0-1"));
  });
  expect(toast.error).toHaveBeenCalledWith("Picking flights is turned off right now.");
  expect(mockFeatures.refresh).toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole("radiogroup", { name: "Flights" })).toBeInTheDocument());
});

test("verdict and chart use the current series only", async () => {
  await renderPage();
  expect(screen.getByTestId("line-chart")).toHaveAttribute("data-days", "2027-05-06,2027-05-07");
  expect(screen.getByText("Tracking these flights since May 6")).toBeInTheDocument();
});

test("a split shows the comparison with an undo", async () => {
  const split = JSON.parse(JSON.stringify(TRIP));
  split.separated_from_price = "1200.00";
  split.legs[1].ticket_id = "t-1";
  split.tickets = [
    { id: "t-0", position: 0, kind: "one_way", leg_ids: ["leg-0"], status: "ok", price: "800.00" },
    { id: "t-1", position: 1, kind: "one_way", leg_ids: ["leg-1"], status: "ok", price: "646.00" },
  ];
  getDetails.mockResolvedValue({ data: { trip: split, price_history: HISTORY } });
  (api.trips.setLegGrouping as jest.Mock).mockResolvedValue({ trip: TRIP, price_history: HISTORY });
  await renderPage();
  expect(screen.getByTestId("split-note")).toHaveTextContent("Booked separately: $1,446. Together it was $1,200.");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  });
  expect(api.trips.setLegGrouping).toHaveBeenCalledWith("t1", "leg-1", false);
});

test("undo after splitting the departure rejoins the departure", async () => {
  const split = JSON.parse(JSON.stringify(TRIP));
  split.separated_from_price = "1200.00";
  split.legs[0].ticket_id = "t-1";
  split.legs[1].ticket_id = "t-0";
  split.tickets = [
    { id: "t-0", position: 0, kind: "one_way", leg_ids: ["leg-1"], status: "ok", price: "646.00" },
    { id: "t-1", position: 1, kind: "one_way", leg_ids: ["leg-0"], status: "ok", price: "800.00" },
  ];
  getDetails.mockResolvedValue({ data: { trip: split, price_history: HISTORY } });
  (api.trips.setLegGrouping as jest.Mock).mockResolvedValue({ trip: TRIP, price_history: HISTORY });
  await renderPage();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  });
  expect(api.trips.setLegGrouping).toHaveBeenCalledWith("t1", "leg-0", false);
});

test("a ticket with no price leaves the total blank, not the hotel price", async () => {
  const failed = JSON.parse(JSON.stringify(TRIP));
  failed.track_hotels = true;
  failed.current_flight_price = null;
  failed.current_hotel_price = "900";
  failed.total_price = "900";
  failed.tickets = [{ id: "t-0", position: 0, kind: "round_trip", leg_ids: ["leg-0", "leg-1"], status: "failed" }];
  getDetails.mockResolvedValue({ data: { trip: failed, price_history: HISTORY } });
  await renderPage();
  expect(screen.getByTestId("trip-total")).toHaveTextContent("—");
});

test("a tracked hotel awaiting a new stay check leaves the total and hotel blank instead of showing flights-only or stale rates", async () => {
  const edited = JSON.parse(JSON.stringify(TRIP));
  edited.track_hotels = true;
  edited.hotel_prefs = { city: "San Diego", check_in: "2027-07-10", check_out: "2027-07-13" };
  edited.current_flight_price = "615";
  edited.current_hotel_price = null;
  edited.total_price = null;
  edited.tickets = [{ id: "t-0", position: 0, kind: "round_trip", leg_ids: ["leg-0", "leg-1"], status: "ok", price: "615.00" }];
  const staleHistory = [
    {
      ...HISTORY[0],
      flight_price: "615",
      hotel_price: "205",
      total_price: "820",
      hotel_offers: [],
    },
  ];
  getDetails.mockResolvedValue({ data: { trip: edited, price_history: staleHistory } });
  await renderPage();

  // Combined total must be blank, never flight-only ($615) or stale ($820).
  expect(screen.getByTestId("trip-total")).toHaveTextContent("—");
  const breakdown = screen.getByTestId("pair-breakdown");
  expect(breakdown).toHaveTextContent("$615");
  expect(breakdown).toHaveTextContent("—");
  expect(breakdown).not.toHaveTextContent("/ night");
  expect(breakdown).not.toHaveTextContent("$205");

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Hotels" }));
  });
  expect(screen.getByText("No hotel offers available")).toBeInTheDocument();
});

test("an edited hotel says it is being checked, and the page reads again until the price lands", async () => {
  jest.useFakeTimers();
  try {
    const waiting = JSON.parse(JSON.stringify(TRIP));
    Object.assign(waiting, {
      track_hotels: true,
      hotel_prefs: { city: "San Diego", check_in: "2027-07-10", check_out: "2027-07-13" },
      current_flight_price: "615",
      current_hotel_price: null,
      total_price: null,
      hotel_check: "checking",
    });
    const history = [{ ...HISTORY[0], flight_price: "615", hotel_price: "205", total_price: "820", hotel_offers: [] }];
    getDetails.mockResolvedValue({ data: { trip: waiting, price_history: history } });
    await renderPage();
    expect(screen.getByTestId("hotel-missing")).toHaveTextContent("Checking hotel prices for your changes.");
    expect(screen.getByTestId("trip-total")).toHaveTextContent("—");

    const reads = getDetails.mock.calls.length;
    const priced = { ...waiting, current_hotel_price: "154", total_price: "769", hotel_check: null };
    getDetails.mockResolvedValue({ data: { trip: priced, price_history: history } });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(3000);
    });
    expect(getDetails.mock.calls.length).toBe(reads + 1);
    expect(screen.queryByTestId("hotel-missing")).not.toBeInTheDocument();
    expect(screen.getByTestId("trip-total")).toHaveTextContent("$769");
    await act(async () => {
      await jest.advanceTimersByTimeAsync(6000);
    });
    expect(getDetails.mock.calls.length).toBe(reads + 1);
  } finally {
    jest.useRealTimers();
  }
});

describe("multi-city trips", () => {
  function multiCityTrip(boardOfLeg1: Record<string, unknown> | null, extra: Record<string, unknown> = {}) {
    const trip = JSON.parse(JSON.stringify(TRIP));
    trip.return_date = "2027-05-18";
    trip.legs = [
      { ...trip.legs[0], ticket_id: "t-mc", picked_key: "2027-05-04:UA837", picked_label: "UA837" },
      {
        id: "leg-1",
        position: 1,
        origin: "NRT",
        destination: "KIX",
        depart_date: "2027-05-10",
        ticket_id: "t-mc",
        picked_key: "2027-05-10:NH21",
        picked_label: "NH21",
        board: boardOfLeg1,
      },
      { ...trip.legs[1], id: "leg-2", position: 2, origin: "KIX", ticket_id: "t-mc" },
    ];
    trip.tickets = [
      { id: "t-mc", position: 0, kind: "multi_city", leg_ids: ["leg-0", "leg-1", "leg-2"], status: "ok", price: "1476.59" },
    ];
    return { ...trip, ...extra };
  }
  const fullBoard = {
    created_at: "2027-05-07T06:00:00Z",
    stale: false,
    options: [opt("NH21", "2027-05-10", "1476.59"), opt("JL123", "2027-05-10", "1502.00")],
  };

  afterEach(() => {
    jest.useRealTimers();
  });

  test("the facts line counts the flights", async () => {
    getDetails.mockResolvedValue({ data: { trip: multiCityTrip(fullBoard), price_history: HISTORY } });
    await renderPage();
    expect(screen.getByText("3 flights")).toBeInTheDocument();
    expect(screen.queryByText(/nights/)).not.toBeInTheDocument();
    expect(screen.getByTestId("route-chain")).toHaveTextContent("SFO to NRT to KIX to SFO");
  });

  test("a pick that isn't sold on one ticket offers to book it separately", async () => {
    const trip = multiCityTrip(
      fullBoard,
      { tickets: [{ id: "t-mc", position: 0, kind: "multi_city", leg_ids: ["leg-0", "leg-1", "leg-2"], status: "pick_not_found" }] },
    );
    trip.legs[1] = { ...trip.legs[1], picked_key: "2027-05-10:F91234", picked_label: "F91234" };
    getDetails.mockResolvedValue({ data: { trip, price_history: HISTORY } });
    (api.trips.setLegGrouping as jest.Mock).mockResolvedValue({ trip, price_history: HISTORY });
    await renderPage();
    expect(screen.getByTestId("leg-row-1")).toHaveTextContent("F91234 isn't sold on one ticket with your other flights");
    await act(async () => {
      fireEvent.click(screen.getByTestId("leg-book-alone-1"));
    });
    expect(api.trips.setLegGrouping).toHaveBeenCalledWith("t1", "leg-1", true);
  });

  test.each([
    ["no board", multiCityTrip(null)],
    [
      "a pending ticket",
      multiCityTrip(null, {
        tickets: [{ id: "t-mc", position: 0, kind: "multi_city", leg_ids: ["leg-0", "leg-1", "leg-2"], status: "pending" }],
      }),
    ],
  ])("a new trip's row with %s says Checking prices", async (_name, trip) => {
    getDetails.mockResolvedValue({ data: { trip, price_history: HISTORY } });
    await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByTestId("leg-row-1"));
    });
    expect(screen.getByText("Checking prices")).toBeInTheDocument();
  });

  test("a leg's flights are each priced on one ticket with the others", async () => {
    getDetails.mockResolvedValue({ data: { trip: multiCityTrip(fullBoard), price_history: HISTORY } });
    await renderPage();
    await act(async () => {
      fireEvent.click(screen.getByTestId("leg-row-1"));
    });
    expect(screen.getByText("One ticket from")).toBeInTheDocument();
    expect(screen.getByTestId("leg-option-1-1")).toHaveTextContent("JL123");
  });

  test("a failed read while pricing keeps polling, without a toast", async () => {
    jest.useFakeTimers();
    const pricing = multiCityTrip(fullBoard, {
      tickets: [{ id: "t-mc", position: 0, kind: "multi_city", leg_ids: ["leg-0", "leg-1", "leg-2"], status: "pricing" }],
    });
    getDetails.mockResolvedValue({ data: { trip: pricing, price_history: HISTORY } });
    await renderPage();
    const before = getDetails.mock.calls.length;

    getDetails.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    expect(getDetails.mock.calls.length).toBe(before + 1);
    expect(toast.error).not.toHaveBeenCalled();

    getDetails.mockResolvedValue({ data: { trip: multiCityTrip(fullBoard), price_history: HISTORY } });
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    expect(getDetails.mock.calls.length).toBe(before + 2);
    await act(async () => {
      jest.advanceTimersByTime(9000);
    });
    expect(getDetails.mock.calls.length).toBe(before + 2);
  });

  test("three failed reads in a row while pricing say so once and stop", async () => {
    jest.useFakeTimers();
    const pricing = multiCityTrip(fullBoard, {
      tickets: [{ id: "t-mc", position: 0, kind: "multi_city", leg_ids: ["leg-0", "leg-1", "leg-2"], status: "pricing" }],
    });
    getDetails.mockResolvedValue({ data: { trip: pricing, price_history: HISTORY } });
    await renderPage();
    const before = getDetails.mock.calls.length;

    getDetails.mockRejectedValue(new ApiError(404, "Trip not found"));
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        jest.advanceTimersByTime(3000);
      });
    }
    expect(toast.error).not.toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    expect(getDetails.mock.calls.length).toBe(before + 3);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("Couldn't update this trip's prices. Reload the page to try again.");
    await act(async () => {
      jest.advanceTimersByTime(30000);
    });
    expect(getDetails.mock.calls.length).toBe(before + 3);
    // Nothing is being checked as far as the page knows, so nothing says so.
    expect(screen.queryByText(/^Checking (today's price|these flights' price)?$/)).not.toBeInTheDocument();
    // A new pick is checked again, and the page follows it.
    pickFlight.mockResolvedValue({ trip: pricing, price_history: HISTORY });
    getDetails.mockResolvedValue({ data: { trip: pricing, price_history: HISTORY } });
    fireEvent.click(screen.getByTestId("leg-row-0"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("leg-option-0-1"));
    });
    expect(screen.getAllByText("Checking today's price").length).toBeGreaterThan(0);
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    expect(getDetails.mock.calls.length).toBe(before + 4);
  });

  test.each([true, false])("paused flights read paused with the last price, flag %s", async (flag) => {
    mockFeatures.multiCityTrips = flag;
    const trip = multiCityTrip(fullBoard, {
      flights_paused: true,
      last_flight_price: "1476.59",
      last_flight_price_at: "2027-05-07T12:00:00Z",
      current_flight_price: null,
      current_hotel_price: "900",
      total_price: "900",
      track_hotels: true,
      hotel_prefs: { rooms: 1, adults_per_room: 2, city: "Tokyo", room_selection_mode: "cheapest" },
    });
    getDetails.mockResolvedValue({ data: { trip, price_history: HISTORY } });
    await renderPage();
    expect(screen.getByTestId("pair-hero")).toHaveTextContent("Hotel only");
    expect(screen.getByTestId("trip-total")).toHaveTextContent("$900");
    const paused = screen.getByTestId("flights-paused");
    expect(paused).toHaveTextContent("Flight prices for this trip are paused");
    expect(paused).toHaveTextContent("Last price $1,477 on May 7");
    expect(screen.queryByTestId("leg-rows")).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Flights" })).not.toBeInTheDocument();
  });

  test("nights come from the hotel's check-in and check-out", async () => {
    const trip = JSON.parse(JSON.stringify(TRIP));
    trip.track_hotels = true;
    trip.hotel_prefs = {
      rooms: 1,
      adults_per_room: 2,
      city: "Tokyo",
      room_selection_mode: "cheapest",
      check_in: "2027-05-05",
      check_out: "2027-05-10",
    };
    getDetails.mockResolvedValue({ data: { trip, price_history: HISTORY } });
    await renderPage();
    expect(screen.getByText("5 nights")).toBeInTheDocument();
  });

  describe("a two-flight ticket", () => {
    const out = { ...opt("LH459", "2027-08-20", "12157.00"), price_kind: "total" };
    const lufthansa = { ...opt("LH458", "2027-09-03", "12157.00"), price_kind: "total" };

    function berlin(board0: Record<string, unknown>, board1: Record<string, unknown>, status = "ok") {
      const trip = JSON.parse(JSON.stringify(TRIP));
      trip.return_date = "2027-09-03";
      trip.legs = [
        { ...trip.legs[0], destination: "BER", depart_date: "2027-08-20", ticket_id: "t-mc", picked_key: out.key, picked_label: "LH459", board: board0 },
        { ...trip.legs[1], origin: "MUC", depart_date: "2027-09-03", ticket_id: "t-mc", picked_key: null, picked_label: null, board: board1 },
      ];
      trip.tickets = [{ id: "t-mc", position: 0, kind: "multi_city", leg_ids: ["leg-0", "leg-1"], status, price: "12157.00" }];
      return trip;
    }
    const board = (options: unknown[]) => ({ created_at: "2027-08-01T06:00:00Z", stale: false, options });

    test("while a new pick is priced, only a list made for another flight before it is about to change", async () => {
      const trip = berlin(board([out]), { ...board([lufthansa]), stale: true }, "pricing");
      getDetails.mockResolvedValue({ data: { trip, price_history: HISTORY } });
      await renderPage();
      await act(async () => {
        fireEvent.click(screen.getByTestId("leg-row-0"));
      });
      const rows = within(screen.getByTestId("leg-rows"));
      expect(rows.queryByRole("status")).toBeNull();
      await act(async () => {
        fireEvent.click(screen.getByTestId("leg-row-1"));
      });
      expect(rows.getByRole("status")).toHaveTextContent("Getting prices with LH459. This usually takes under 30 seconds");
      expect(screen.getByRole("group", { name: "1 flight" })).toHaveAttribute("aria-busy", "true");
    });
  });
});

describe("naming the flights and reading the chart", () => {
  const PICKED = {
    ...TRIP,
    adults: 2,
    flight_prefs: { cabin: "business", airlines: [], stops_mode: "any" },
    notification_prefs: {
      threshold_type: "trip_total",
      threshold_value: "1450.00",
      notify_without_threshold: false,
      email_enabled: true,
    },
    legs: [
      { ...TRIP.legs[0], picked_key: "2027-05-04:UA837", picked_label: "UA837" },
      { ...TRIP.legs[1], picked_key: "2027-05-18:UA838", picked_label: "UA838" },
    ],
  };
  const show = async (trip: unknown, price_history: unknown[]) => {
    getDetails.mockResolvedValue({ data: { trip, price_history } });
    await renderPage();
  };
  // Checks on May 7 and 4: May 5 and 6 had none.
  const GAPPED = [snap("07", "k2", "1446"), snap("04", "k2", "1500")];

  test("names the picked flights, in the legend and the bought form", async () => {
    await show(PICKED, GAPPED);
    expect(screen.getByTestId("price-covers")).toHaveTextContent("Business, total for 2 adults");
    expect(screen.getByTestId("chart-legend")).toHaveTextContent("UA837 + UA838");
    fireEvent.click(screen.getByTestId("mark-bought-flight"));
    expect(screen.getByDisplayValue("UA837 + UA838")).toBeInTheDocument();
  });

  test("the line of an unpicked trip is the day's cheapest, not today's flights", async () => {
    await show(TRIP, GAPPED);
    expect(screen.getByTestId("chart-legend")).toHaveTextContent("Flight (min)");
    expect(screen.getByTestId("chart-legend")).not.toHaveTextContent("UA837");
  });

  test("marks the lowest price, a near alert price and the days with no check", async () => {
    await show(PICKED, GAPPED);
    expect(screen.getByTestId("chart-legend")).toHaveTextContent("Lowest $1,446, May 7");
    expect(screen.getByTestId("chart-legend")).toHaveTextContent("Alert below $1,450");
    expect(screen.getByTestId("chart-alert")).toHaveTextContent("1450");
    expect(screen.getByTestId("chart-lowest")).toBeInTheDocument();
    expect(screen.getByTestId("chart-gap-link")).toHaveAttribute("data-key", "minFlight");
  });

  test("only names a far alert price, and links nothing when every day was checked", async () => {
    const far = { ...PICKED, notification_prefs: { ...PICKED.notification_prefs, threshold_value: "500.50" } };
    await show(far, [snap("07", "k2", "1446"), snap("06", "k2", "1500")]);
    expect(screen.getByTestId("chart-legend")).toHaveTextContent("Alert below $500.50");
    expect(screen.queryByTestId("chart-alert")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chart-gap-link")).not.toBeInTheDocument();
  });

  test("links over a purchase day that had no check", async () => {
    const hotel = { id: "p", kind: "hotel", price: "900.00", purchased_on: "2027-05-06", label: "Eviva", created_at: "2027-05-06T12:00:00Z" };
    await show({ ...PICKED, purchases: [hotel] }, [snap("07", "k2", "1446"), snap("05", "k2", "1500")]);
    expect(screen.getByTestId("line-chart")).toHaveAttribute("data-days", "2027-05-05,2027-05-06,2027-05-07");
    expect(screen.getByTestId("chart-gap-link")).toBeInTheDocument();
  });
});
