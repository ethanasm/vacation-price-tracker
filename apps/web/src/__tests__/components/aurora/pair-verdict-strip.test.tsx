import { render, screen } from "@testing-library/react";
import { PairVerdictStrip } from "@/components/aurora/pair-verdict-strip";
import type { SideInsight } from "@/lib/api";

function verdict(overrides: Partial<SideInsight> = {}): SideInsight {
  return {
    kind: "trip",
    action: "buy_now",
    chip: "Buy now",
    line: "Lowest in 23 days",
    detail: "Flights are below the usual $1,480 to $1,900",
    current: "1371.00",
    low: "1371.00",
    high: "1540.00",
    since: "2026-11-16T20:00:00Z",
    ...overrides,
  } as SideInsight;
}
const names = { flightLabel: "Delta 9:00 nonstop", hotelLabel: "Hotel Lumen" };

describe("PairVerdictStrip", () => {
  it("shows the API's words, what they are about, and the gauge", () => {
    render(<PairVerdictStrip verdict={verdict()} {...names} />);
    expect(screen.getByTestId("verdict-chip")).toHaveTextContent("Buy now");
    expect(screen.getByRole("heading", { name: "Lowest in 23 days" })).toBeInTheDocument();
    expect(screen.getByText("Delta 9:00 nonstop + Hotel Lumen")).toBeInTheDocument();
    expect(screen.getByText("Flights are below the usual $1,480 to $1,900")).toBeInTheDocument();
    const gauge = screen.getByTestId("verdict-gauge");
    for (const text of ["Now $1,371", "Low $1,371", "since Nov 16", "High $1,540"]) {
      expect(gauge).toHaveTextContent(text);
    }
  });

  it.each([
    ["buy_now", "lowest", "arrow-down"],
    ["good_price", "near", "arrow-down"],
    ["wait", "above", "arrow-up"],
    ["above_low", "above", "arrow-up"],
    ["typical", "learning", "minus"],
    ["learning", "learning", "clock"],
  ] as const)("%s reads as the %s panel with its own glyph", (action, className, icon) => {
    render(<PairVerdictStrip verdict={verdict({ action })} {...names} />);
    const strip = screen.getByTestId("pair-verdict-strip");
    expect(strip).toHaveClass(className);
    expect(strip.querySelector(`svg.lucide-${icon}`)).not.toBeNull();
  });

  it("leaves the gauge and chip out until there is something to judge", () => {
    const waiting = verdict({
      action: "learning", chip: null, line: "Waiting for the first check", detail: null, current: null, low: null, high: null,
    });
    render(<PairVerdictStrip verdict={waiting} flightLabel="Your flight" hotelLabel={null} />);
    expect(screen.getByText("Waiting for the first check")).toBeInTheDocument();
    expect(screen.getByText("Your flight")).toBeInTheDocument();
    expect(screen.queryByTestId("verdict-gauge")).not.toBeInTheDocument();
    expect(screen.queryByTestId("verdict-chip")).not.toBeInTheDocument();
  });

  it("draws no gauge when the low and high are the same", () => {
    render(<PairVerdictStrip verdict={verdict({ high: "1371.00" })} {...names} />);
    expect(screen.queryByTestId("verdict-gauge")).not.toBeInTheDocument();
  });

  it("does not show the last pick's verdict while a new pick is being priced", () => {
    render(<PairVerdictStrip verdict={verdict()} updating {...names} />);
    expect(screen.getByText("Waiting for your new pick's price")).toBeInTheDocument();
    expect(screen.queryByText("Lowest in 23 days")).not.toBeInTheDocument();
    expect(screen.queryByTestId("verdict-gauge")).not.toBeInTheDocument();
  });

  it("puts the page's questions under the numbers", () => {
    render(<PairVerdictStrip verdict={verdict()} {...names}><button type="button">Should I book now?</button></PairVerdictStrip>);
    expect(screen.getByRole("button", { name: "Should I book now?" })).toBeInTheDocument();
  });
});
