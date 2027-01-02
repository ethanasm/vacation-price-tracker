import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";
import { dayNumber } from "@/lib/chart-scale";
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
  LineChart: ({ children, data }: { children: React.ReactNode; data: { day: string }[] }) => (
    <div data-testid="line-chart" data-days={data.map((row) => row.day).join(",")}>
      {children}
    </div>
  ),
  Line: () => <div data-testid="chart-line" />,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
  ReferenceDot: () => <div data-testid="chart-lowest" />,
  ReferenceArea: () => null,
  ReferenceLine: ({ x, label }: { x: string; label: { value: string; position: string; dy?: number } }) => (
    <div data-testid="chart-marker" data-x={x} data-position={label.position} data-dy={label.dy}>
      {label.value}
    </div>
  ),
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
const RIVER = { id: "river", name: "Riverhouse", price: "612", rating: 4, stable_key: "h1:riverhouse" };
const EVIVA = { id: "eviva", name: "Eviva", price: "538", rating: 3, stable_key: "h1:eviva" };
const INSIGHTS = { price_level: "low", price_level_code: 1, typical_low: 120, typical_high: 200, history: [] };

const FLIGHTS_BOUGHT = {
  id: "pf",
  kind: "flight",
  price: "512.00",
  purchased_on: "2026-08-01",
  label: "UA508",
  offer_key: "f1:2026-08-22:UA508",
  created_at: "2026-08-01T12:00:00Z",
};
const HOTEL_BOOKED = {
  id: "ph",
  kind: "hotel",
  price: "1488.50",
  purchased_on: "2026-08-02",
  label: "Eviva",
  offer_key: "h1:eviva",
  created_at: "2026-08-02T12:00:00Z",
};

function snapshot(flights: unknown[], hotels: unknown[]) {
  return {
    id: "s1",
    created_at: "2026-08-01T12:00:00Z",
    flight_price: flights.length ? "142" : null,
    hotel_price: hotels.length ? "538" : null,
    total_price: "680",
    flight_offers: flights,
    hotel_offers: hotels,
    route_insights: INSIGHTS,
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
  purchases: [] as unknown[],
};

function detail(overrides: Record<string, unknown>, flights: unknown[], hotels: unknown[]) {
  return { data: { trip: { ...trip, ...overrides }, price_history: [snapshot(flights, hotels)] } };
}

const TRACKING_BOTH = detail({}, [AS, UA], [RIVER, EVIVA]);
// The API drops a bought side from every snapshot and turns its flag off.
const FLIGHTS_GONE = detail(
  { track_flights: false, current_flight_price: null, total_price: "538", purchases: [FLIGHTS_BOUGHT] },
  [],
  [RIVER, EVIVA],
);
const ALL_BOOKED = detail(
  {
    track_flights: false,
    track_hotels: false,
    current_flight_price: null,
    current_hotel_price: null,
    total_price: null,
    purchases: [FLIGHTS_BOUGHT, HOTEL_BOOKED],
  },
  [],
  [],
);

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
      trips: {
        getDetails: jest.fn(),
        markBought: jest.fn(),
        undoPurchase: jest.fn(),
        bookingOptions: jest.fn(),
      },
    },
    sellerUrl: (path: string) => `https://api.test${path}`,
  };
});

import TripDetailPage from "@/app/trips/[tripId]/page";
import { ApiError, api } from "@/lib/api";
import { localIsoDate } from "@/lib/purchases";
import { toast } from "sonner";

const getDetails = api.trips.getDetails as jest.Mock;
const problem = (slug: string) => `https://vacation-price-tracker.dev/problems/${slug}`;
const markBought = api.trips.markBought as jest.Mock;
const undoPurchase = api.trips.undoPurchase as jest.Mock;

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

beforeEach(() => {
  jest.clearAllMocks();
  getDetails.mockResolvedValue(TRACKING_BOTH);
  markBought.mockResolvedValue({ data: FLIGHTS_BOUGHT });
  undoPurchase.mockResolvedValue(undefined);
});

describe("Mark as bought on trip detail", () => {
  it("offers a mark button for each tracked side without a purchase", async () => {
    await renderPage();
    expect(screen.getByTestId("mark-bought-flight")).toHaveTextContent("I bought these flights");
    expect(screen.getByTestId("mark-bought-hotel")).toHaveTextContent("I booked this hotel");
  });

  it("prefills the flights form from the pick and posts it", async () => {
    await renderPage();
    await userEvent.click(screen.getByTestId("mark-bought-flight"));

    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText("Mark flights as bought")).toBeInTheDocument();
    // United UA508 at $142 is the preselected (cheapest) pick.
    expect(within(dialog).getByLabelText("Flights")).toHaveValue("UA508");
    expect(within(dialog).getByLabelText("Paid")).toHaveValue("142");
    expect(within(dialog).getByLabelText("Date")).toHaveValue(localIsoDate(new Date()));

    await userEvent.click(within(dialog).getByRole("button", { name: "Mark bought" }));

    expect(markBought).toHaveBeenCalledWith("t1", {
      kind: "flight",
      price: "142",
      purchased_on: localIsoDate(new Date()),
      label: "UA508",
      offer_key: "f1:2026-08-22:UA508",
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Flights marked as bought. They're no longer tracked."),
    );
    await waitFor(() => expect(getDetails).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("sends the edited price and name, and the picked hotel's key", async () => {
    markBought.mockResolvedValue({ data: HOTEL_BOOKED });
    await renderPage();
    await userEvent.click(screen.getByTestId("mark-bought-hotel"));
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText("Mark hotel as booked")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Hotel")).toHaveValue("Eviva");

    const paid = within(dialog).getByLabelText("Paid");
    await userEvent.clear(paid);
    await userEvent.type(paid, "1,488.50");
    const name = within(dialog).getByLabelText("Hotel");
    await userEvent.clear(name);
    await userEvent.type(name, "Eviva Suites");
    await userEvent.click(within(dialog).getByRole("button", { name: "Mark booked" }));

    expect(markBought).toHaveBeenCalledWith("t1", {
      kind: "hotel",
      price: "1488.50",
      purchased_on: localIsoDate(new Date()),
      label: "Eviva Suites",
      offer_key: "h1:eviva",
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Hotel marked as booked. Hotels are no longer tracked."),
    );
  });

  it("shows a field's error once it is touched, linked to the field", async () => {
    await renderPage();
    await userEvent.click(screen.getByTestId("mark-bought-flight"));
    const dialog = screen.getByRole("alertdialog");
    const paid = within(dialog).getByLabelText("Paid");
    await userEvent.clear(paid);
    // Not yet: the field still has focus.
    expect(within(dialog).queryByText("Enter what you paid, up to $100,000")).not.toBeInTheDocument();
    expect(paid).toHaveAttribute("aria-invalid", "false");

    await userEvent.tab();
    const error = within(dialog).getByText("Enter what you paid, up to $100,000");
    expect(paid).toHaveAttribute("aria-invalid", "true");
    expect(paid.getAttribute("aria-describedby")).toBe(error.id);

    await userEvent.click(within(dialog).getByRole("button", { name: "Mark bought" }));
    expect(markBought).not.toHaveBeenCalled();
  });

  it("shows untouched fields' errors when submit is attempted", async () => {
    await renderPage();
    await userEvent.click(screen.getByTestId("mark-bought-flight"));
    const dialog = screen.getByRole("alertdialog");
    const name = within(dialog).getByLabelText("Flights");
    // Cleared but never left: no error yet.
    fireEvent.change(name, { target: { value: "" } });
    expect(within(dialog).queryByText("Name what you bought (up to 200 characters)")).not.toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: "Mark bought" }));
    expect(within(dialog).getByText("Name what you bought (up to 200 characters)")).toBeInTheDocument();
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(markBought).not.toHaveBeenCalled();
  });

  it("sends the chosen date, and refuses one before 2020", async () => {
    await renderPage();
    await userEvent.click(screen.getByTestId("mark-bought-flight"));
    const dialog = screen.getByRole("alertdialog");
    const date = within(dialog).getByLabelText("Date");
    fireEvent.change(date, { target: { value: "2019-12-31" } });
    fireEvent.blur(date);
    expect(within(dialog).getByText("Pick a date from 2020 to today")).toBeInTheDocument();
    expect(date).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(date, { target: { value: "2026-07-30" } });
    await userEvent.click(within(dialog).getByRole("button", { name: "Mark bought" }));
    expect(markBought).toHaveBeenCalledWith("t1", expect.objectContaining({ purchased_on: "2026-07-30" }));
  });

  it("disables the form while the mark is in flight", async () => {
    let resolve: (value: unknown) => void = () => {};
    markBought.mockReturnValue(new Promise((r) => (resolve = r)));
    await renderPage();
    await userEvent.click(screen.getByTestId("mark-bought-flight"));
    const dialog = screen.getByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Mark bought" }));
    expect(within(dialog).getByRole("button", { name: "Mark bought" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    await act(async () => resolve({ data: FLIGHTS_BOUGHT }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("closes on Cancel without posting", async () => {
    await renderPage();
    await userEvent.click(screen.getByTestId("mark-bought-flight"));
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(markBought).not.toHaveBeenCalled();
  });

  it("keeps the form and what was typed when the server refuses the input", async () => {
    markBought.mockRejectedValue(
      new ApiError(422, "Unprocessable", "price: must be at most 100000", problem("validation-error")),
    );
    await renderPage();
    await userEvent.click(screen.getByTestId("mark-bought-flight"));
    const dialog = screen.getByRole("alertdialog");
    const paid = within(dialog).getByLabelText("Paid");
    await userEvent.clear(paid);
    await userEvent.type(paid, "1,234");
    await userEvent.click(within(dialog).getByRole("button", { name: "Mark bought" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("price: must be at most 100000"));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(within(screen.getByRole("alertdialog")).getByLabelText("Paid")).toHaveValue("1,234");
    expect(getDetails).toHaveBeenCalledTimes(1);
  });

  it.each([
    [409, "already-bought", "That side of the trip is already marked as bought."],
    [422, "side-not-tracked", "This trip doesn't track that side."],
    [409, "conflict", "The trip changed."],
  ])("closes and refetches on %p %s: the trip changed elsewhere", async (status, slug, message) => {
    markBought.mockRejectedValue(new ApiError(status, "Conflict", message, problem(slug)));
    await renderPage();
    await userEvent.click(screen.getByTestId("mark-bought-flight"));
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Mark bought" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
    await waitFor(() => expect(getDetails).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("falls back to a generic toast for a network failure, and keeps the form open", async () => {
    markBought.mockRejectedValue(new Error("network"));
    await renderPage();
    await userEvent.click(screen.getByTestId("mark-bought-flight"));
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Mark bought" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Failed to mark as bought"));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(getDetails).toHaveBeenCalledTimes(1);
  });
});

describe("A trip with its flights bought", () => {
  it("shows the hotel side only, with the flights record line", async () => {
    getDetails.mockResolvedValue(FLIGHTS_GONE);
    await renderPage();

    expect(screen.getByTestId("purchase-record-flight")).toHaveTextContent(
      "Flights bought Aug 1 · $512 · UA508",
    );
    expect(screen.queryByTestId("mark-bought-flight")).not.toBeInTheDocument();
    expect(screen.getByTestId("mark-bought-hotel")).toBeInTheDocument();
    // The hero totals the hotel alone.
    expect(within(screen.getByTestId("trip-total")).getByText("$538")).toBeInTheDocument();
    expect(within(screen.getByTestId("pair-breakdown")).queryByLabelText("Flight")).not.toBeInTheDocument();
  });

  it("lists hotels with no Flights tab", async () => {
    getDetails.mockResolvedValue(FLIGHTS_GONE);
    await renderPage();
    expect(screen.queryByRole("button", { name: /^Flights$/ })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Eviva/ })).toBeInTheDocument();
    expect(screen.queryByText("No flight offers available")).not.toBeInTheDocument();
  });

  it("shows the API's verdict, naming only the side left", async () => {
    const left = JSON.parse(JSON.stringify(FLIGHTS_GONE));
    left.data.trip.verdict = {
      kind: "trip", action: "good_price", chip: "Good price", line: "$12 above its low of $526",
      detail: null, current: "538.00", low: "526.00", high: "610.00", since: "2026-07-10T12:00:00Z", points: [],
    };
    getDetails.mockResolvedValue(left);
    await renderPage();
    const strip = screen.getByTestId("pair-verdict-strip");
    expect(strip).toHaveTextContent("Good price");
    expect(strip).toHaveTextContent("$12 above its low of $526");
    expect(strip).toHaveTextContent("Eviva");
    expect(strip).not.toHaveTextContent(/UA508|Your flight/);
  });

  it("marks the purchase on the chart", async () => {
    getDetails.mockResolvedValue(FLIGHTS_GONE);
    await renderPage();
    const marker = screen.getByTestId("chart-marker");
    expect(marker).toHaveTextContent("Flights bought · $512");
    expect(marker).toHaveAttribute("data-x", String(dayNumber("2026-08-01")));
    // The first label sits on the bottom line (see withPurchaseDays' tier).
    expect(marker).toHaveAttribute("data-dy", "0");
  });

  it("puts a purchase made after the last check on its own day, label anchored leftward", async () => {
    getDetails.mockResolvedValue(
      detail(
        { track_flights: false, purchases: [{ ...FLIGHTS_BOUGHT, purchased_on: "2026-08-03" }] },
        [],
        [RIVER, EVIVA],
      ),
    );
    await renderPage();
    // Aug 2 had no check: an empty row breaks the line there.
    expect(screen.getByTestId("line-chart")).toHaveAttribute("data-days", "2026-08-01,2026-08-02,2026-08-03");
    const marker = screen.getByTestId("chart-marker");
    expect(marker).toHaveAttribute("data-x", String(dayNumber("2026-08-03")));
    // At the foot of the plot: the Now badge holds the top-right corner.
    expect(marker).toHaveAttribute("data-position", "insideBottomRight");
  });

  it("undoes the purchase and refetches", async () => {
    getDetails.mockResolvedValue(FLIGHTS_GONE);
    await renderPage();
    getDetails.mockResolvedValue(TRACKING_BOTH);
    await userEvent.click(screen.getByTestId("purchase-undo-flight"));
    expect(undoPurchase).toHaveBeenCalledWith("t1", "pf");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Flights are tracked again."));
    await waitFor(() => expect(screen.getByTestId("mark-bought-flight")).toBeInTheDocument());
    expect(screen.queryByTestId("purchase-record-flight")).not.toBeInTheDocument();
  });

  it("refetches quietly when the purchase was already undone", async () => {
    getDetails.mockResolvedValue(FLIGHTS_GONE);
    undoPurchase.mockRejectedValue(new ApiError(404, "Not Found", "Purchase not found."));
    await renderPage();
    await userEvent.click(screen.getByTestId("purchase-undo-flight"));
    await waitFor(() => expect(getDetails).toHaveBeenCalledTimes(2));
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("shows a toast when the undo fails", async () => {
    getDetails.mockResolvedValue(FLIGHTS_GONE);
    undoPurchase.mockRejectedValue(new Error("network"));
    await renderPage();
    await userEvent.click(screen.getByTestId("purchase-undo-flight"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Failed to undo"));
    expect(getDetails).toHaveBeenCalledTimes(1);
  });

  it("shows the server's detail when the undo fails with one", async () => {
    getDetails.mockResolvedValue(FLIGHTS_GONE);
    undoPurchase.mockRejectedValue(new ApiError(500, "Server Error", "Database error"));
    await renderPage();
    await userEvent.click(screen.getByTestId("purchase-undo-flight"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Database error"));
  });
});

describe("A hotel-only remainder after the hotel is booked", () => {
  it("lists flights with no Hotels tab", async () => {
    getDetails.mockResolvedValue(
      detail({ track_hotels: false, purchases: [HOTEL_BOOKED] }, [AS, UA], []),
    );
    await renderPage();
    expect(screen.queryByRole("button", { name: /^Hotels$/ })).not.toBeInTheDocument();
    expect(screen.getByTestId("purchase-record-hotel")).toHaveTextContent(
      "Hotel booked Aug 2 · $1,488.50 · Eviva",
    );
    expect(screen.getByRole("radio", { name: /United/ })).toBeInTheDocument();
  });
});

describe("Nothing left to track", () => {
  it("follows the API's rule: a hotel still flagged for tracking isn't booked yet", async () => {
    // No hotel preferences, but the API still checks the hotel side.
    getDetails.mockResolvedValue(
      detail({ track_flights: false, hotel_prefs: null, purchases: [FLIGHTS_BOUGHT] }, [], [RIVER, EVIVA]),
    );
    await renderPage();
    expect(screen.queryByText(/Everything's booked/)).not.toBeInTheDocument();
    expect(screen.getByTitle("Refresh prices")).toBeInTheDocument();
  });

  it("shows the record lines and what was paid in all", async () => {
    getDetails.mockResolvedValue(ALL_BOOKED);
    await renderPage();
    expect(screen.getByText("Everything's booked · $2,000.50 paid")).toBeInTheDocument();
    expect(screen.getByTestId("purchase-record-flight")).toBeInTheDocument();
    expect(screen.getByTestId("purchase-record-hotel")).toBeInTheDocument();
  });

  it("hides the verdict, chart, lists, mark buttons and Refresh", async () => {
    getDetails.mockResolvedValue(ALL_BOOKED);
    await renderPage();
    expect(screen.queryByTestId("pair-verdict-strip")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chart-container")).not.toBeInTheDocument();
    expect(screen.queryByText("No price history yet")).not.toBeInTheDocument();
    expect(screen.queryByText(/No (flight|hotel) offers available/)).not.toBeInTheDocument();
    expect(screen.queryByTitle("Refresh prices")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mark-bought-flight")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mark-bought-hotel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("trip-total")).not.toBeInTheDocument();
  });

  it("keeps Refresh while a side is still tracked", async () => {
    getDetails.mockResolvedValue(FLIGHTS_GONE);
    await renderPage();
    expect(screen.getByTitle("Refresh prices")).toBeInTheDocument();
  });
});

describe("Book on trip detail", () => {
  it("opens the hotel's sellers and starts the bought form from the one opened", async () => {
    (api.trips.bookingOptions as jest.Mock).mockResolvedValue({
      kind: "hotel",
      checked_at: "2026-08-01T12:00:00Z",
      travelers: 2,
      tickets: [
        {
          ticket_id: null,
          title: "Eviva",
          detail: "Aug 22 to Aug 26, 4 nights",
          last_price: "538",
          problem: null,
          options: [
            { seller: "Booking.com", price: "551", includes: [], tracked: true, fits: true, link: "/v1/book/x" },
          ],
        },
      ],
    });
    await renderPage();
    // This trip's flights come as whole combinations, which have no ticket to ask sellers for.
    expect(screen.queryByTestId("book-flight")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId("book-hotel"));
    expect(api.trips.bookingOptions).toHaveBeenCalledWith("t1", "hotel");
    await userEvent.click(await screen.findByRole("link", { name: /Book at Booking.com/ }));
    await userEvent.click(screen.getByRole("button", { name: "Yes, I booked" }));
    expect(await screen.findByLabelText("Paid")).toHaveValue("551");
    expect(screen.getByLabelText("Hotel")).toHaveValue("Eviva");
  });
});
