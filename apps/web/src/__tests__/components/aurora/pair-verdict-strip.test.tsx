import { render, screen } from "@testing-library/react";
import { PairVerdictStrip } from "@/components/aurora/pair-verdict-strip";
import type { RouteInsights } from "@/lib/api";
import type { PairVerdict } from "@/lib/pair-verdict";

function verdict(overrides: Partial<PairVerdict> = {}): PairVerdict {
  return {
    state: "lowest",
    countedDays: 9,
    current: 1371,
    low: 1371,
    high: 1540,
    firstDay: "2026-11-16",
    daysTracked: 23,
    aboveLow: 0,
    lastCheckedAt: "2026-12-09T08:00:00Z",
    stale: false,
    ...overrides,
  };
}

const typical: RouteInsights = {
  price_level: "typical",
  price_level_code: 3,
  typical_low: 90,
  typical_high: 210,
  history: [],
};

describe("PairVerdictStrip", () => {
  it("names the one side left instead of the pair", () => {
    const { rerender } = render(
      <PairVerdictStrip verdict={verdict()} insights={null} flightLabel={null} hotelLabel="Hotel Lumen" />
    );
    expect(screen.getByRole("region", { name: "Hotel price verdict" })).toBeInTheDocument();
    expect(screen.getByText("A good time to book this hotel.")).toBeInTheDocument();
    expect(screen.getByText("Hotel range from your tracking")).toBeInTheDocument();
    rerender(
      <PairVerdictStrip verdict={verdict()} insights={typical} flightLabel="Delta 9:00 nonstop" hotelLabel={null} />
    );
    expect(screen.getByRole("region", { name: "Flight price verdict" })).toBeInTheDocument();
    expect(screen.getByText("A good time to book these flights.")).toBeInTheDocument();
    expect(screen.getByText("Flight range from your tracking · route fares via Google Flights")).toBeInTheDocument();
    rerender(
      <PairVerdictStrip
        verdict={verdict({ state: "learning", countedDays: 2 })}
        insights={null}
        flightLabel={null}
        hotelLabel="Hotel Lumen"
      />
    );
    expect(screen.getByText("Tracking this hotel for 2 days.")).toBeInTheDocument();
    rerender(
      <PairVerdictStrip
        verdict={verdict({ state: "learning", countedDays: 0 })}
        insights={null}
        flightLabel="F"
        hotelLabel={null}
      />
    );
    expect(screen.getByText("Waiting for the first full check of these flights.")).toBeInTheDocument();
  });


  it("renders the learning state without a gauge", () => {
    const { container } = render(
      <PairVerdictStrip
        verdict={verdict({ state: "learning", countedDays: 3, daysTracked: 9, low: 1400, high: 1450 })}
        insights={null}
        flightLabel="Delta 9:00 nonstop"
        hotelLabel="Hotel Lumen"
      />
    );
    expect(screen.getByText("Still learning")).toBeInTheDocument();
    // Words and an icon, never colour alone.
    expect(screen.getByText("Still learning").parentElement?.querySelector("svg.lucide-clock")).not.toBeNull();
    expect(screen.getByText("Tracking this pair for 3 days.")).toBeInTheDocument();
    expect(screen.getByText("A verdict needs about 5 days of prices.")).toBeInTheDocument();
    expect(container.querySelector('[data-testid="verdict-gauge"]')).toBeNull();
  });

  it("pluralizes counted days and shows a waiting headline at zero", () => {
    const { rerender } = render(
      <PairVerdictStrip
        verdict={verdict({ state: "learning", countedDays: 1, daysTracked: 4 })}
        insights={null}
        flightLabel="F"
        hotelLabel="H"
      />
    );
    expect(screen.getByText("Tracking this pair for 1 day.")).toBeInTheDocument();
    rerender(
      <PairVerdictStrip
        verdict={verdict({
          state: "learning",
          countedDays: 0,
          daysTracked: 0,
          current: null,
          low: null,
          high: null,
          firstDay: null,
        })}
        insights={null}
        flightLabel="F"
        hotelLabel="H"
      />
    );
    expect(screen.getByText("Waiting for the first full check of this pair.")).toBeInTheDocument();
    expect(screen.getByText("A verdict needs about 5 days of prices.")).toBeInTheDocument();
  });

  it("renders the lowest state with the gauge and its range", () => {
    render(
      <PairVerdictStrip verdict={verdict()} insights={null} flightLabel="Delta 9:00 nonstop" hotelLabel="Hotel Lumen" />
    );
    expect(screen.getByText("Lowest in 23 days")).toBeInTheDocument();
    // Words and an icon, never colour alone.
    expect(screen.getByText("Lowest in 23 days").parentElement?.querySelector("svg.lucide-arrow-down")).not.toBeNull();
    expect(screen.getByText("A good time to book this pair.")).toBeInTheDocument();
    expect(screen.getByTestId("verdict-gauge")).toBeInTheDocument();
    expect(screen.getByText("Low $1,371")).toBeInTheDocument();
    expect(screen.getByText("High $1,540")).toBeInTheDocument();
    expect(screen.getByText("since Nov 16")).toBeInTheDocument();
    expect(screen.getByText("Delta 9:00 nonstop + Hotel Lumen")).toBeInTheDocument();
    // No route line here, so the footnote must not credit Google Flights.
    expect(screen.getByText("Pair range from your tracking")).toBeInTheDocument();
    expect(screen.queryByText(/Google Flights/)).toBeNull();
  });

  it("credits Google Flights in the footnote only when the route line renders", () => {
    render(<PairVerdictStrip verdict={verdict()} insights={typical} flightLabel="F" hotelLabel="H" />);
    expect(
      screen.getByText("Pair range from your tracking · route fares via Google Flights")
    ).toBeInTheDocument();
  });

  it("renders the near-low state", () => {
    render(
      <PairVerdictStrip
        verdict={verdict({ state: "near_low", current: 1390, aboveLow: 19 })}
        insights={null}
        flightLabel="F"
        hotelLabel="H"
      />
    );
    expect(screen.getByText("Near its low")).toBeInTheDocument();
    // Words and an icon, never colour alone.
    expect(screen.getByText("Near its low").parentElement?.querySelector("svg.lucide-arrow-down")).not.toBeNull();
    expect(screen.getByText("$19 above its low of $1,371.")).toBeInTheDocument();
  });

  it("renders the above state", () => {
    render(
      <PairVerdictStrip
        verdict={verdict({ state: "above", current: 1490, aboveLow: 119 })}
        insights={null}
        flightLabel="F"
        hotelLabel="H"
      />
    );
    expect(screen.getByText("Above usual")).toBeInTheDocument();
    // Words and an icon, never colour alone.
    expect(screen.getByText("Above usual").parentElement?.querySelector("svg.lucide-arrow-up")).not.toBeNull();
    expect(screen.getByText("$119 above its low of $1,371.")).toBeInTheDocument();
  });

  it("hides the route line when insights are null", () => {
    render(<PairVerdictStrip verdict={verdict()} insights={null} flightLabel="F" hotelLabel="H" />);
    expect(screen.queryByText(/Route fares/)).toBeNull();
  });

  it("shows the level word and range for a low or typical route", () => {
    render(<PairVerdictStrip verdict={verdict()} insights={typical} flightLabel="F" hotelLabel="H" />);
    const line = screen.getByTestId("route-line");
    expect(line).toHaveTextContent("Route fares are typical right now · usually $90–210 · via Google");
    expect(screen.getByText("typical").tagName).toBe("STRONG");
  });

  it("shows the range without a level word for other level codes", () => {
    render(
      <PairVerdictStrip
        verdict={verdict()}
        insights={{ ...typical, price_level: "high", price_level_code: 2 }}
        flightLabel="F"
        hotelLabel="H"
      />
    );
    const line = screen.getByTestId("route-line");
    expect(line).toHaveTextContent("usually $90–210");
    expect(line).not.toHaveTextContent("Route fares are");
  });

  it("renders no route column when insights have neither a level nor a range", () => {
    const { container } = render(
      <PairVerdictStrip
        verdict={verdict()}
        insights={{ price_level: "high", price_level_code: 2, history: [] }}
        flightLabel="F"
        hotelLabel="H"
      />
    );
    expect(screen.queryByTestId("route-line")).toBeNull();
    expect(container.querySelector('[class*="routeCol"]')).toBeNull();
  });

  it("exposes today's pair price to assistive tech via the gauge", () => {
    render(
      <PairVerdictStrip
        verdict={verdict({ state: "above", current: 1490, aboveLow: 119 })}
        insights={null}
        flightLabel="F"
        hotelLabel="H"
      />
    );
    expect(screen.getByTestId("verdict-gauge")).toHaveTextContent("Now $1,490");
  });

  it("names only the hotel on a hotel-only trip", () => {
    render(<PairVerdictStrip verdict={verdict()} insights={null} flightLabel={null} hotelLabel="Your hotel" />);
    expect(screen.getByText("Your hotel")).toBeInTheDocument();
    expect(screen.queryByText(/your flight/i)).toBeNull();
  });

  it("shows the last-checked line only when stale", () => {
    const { rerender } = render(
      <PairVerdictStrip verdict={verdict()} insights={null} flightLabel="F" hotelLabel="H" />
    );
    expect(screen.queryByText(/Last checked/)).toBeNull();
    rerender(
      <PairVerdictStrip
        verdict={verdict({ stale: true, lastCheckedAt: "2026-12-05T08:00:00Z" })}
        insights={null}
        flightLabel="F"
        hotelLabel="H"
      />
    );
    expect(screen.getByText("Last checked Dec 5")).toBeInTheDocument();
  });

  it("names only the flight on a flight-only trip", () => {
    render(<PairVerdictStrip verdict={verdict()} insights={null} flightLabel="Your flight" hotelLabel={null} />);
    expect(screen.getByText("Your flight")).toBeInTheDocument();
    expect(screen.queryByText(/\+/)).toBeNull();
  });
});
