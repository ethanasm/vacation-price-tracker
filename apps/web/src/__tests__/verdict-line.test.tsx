import { render, screen } from "@testing-library/react";
import { VerdictLine } from "@/components/trips/verdict-line";
import type { SideInsight } from "@/lib/api";

const verdict = (overrides: Partial<SideInsight> = {}) =>
  ({
    kind: "trip",
    action: "buy_now",
    chip: "Buy now",
    line: "Lowest in 21 days",
    detail: "Falling since Tue",
    points: [{ day: "2026-12-09", price: 600 }, { day: "2026-12-10", price: 512 }],
    spark_label: "Trip total, last 2 days: now $512",
    ...overrides,
  }) as SideInsight;

describe("VerdictLine", () => {
  it("shows the API's words and the total's path", () => {
    render(<VerdictLine verdict={verdict()} tripId="t1" />);
    for (const text of ["Buy now", "Lowest in 21 days", "Falling since Tue"]) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByTestId("trip-sparkline-t1")).toHaveAccessibleName("Trip total, last 2 days: now $512");
    expect(screen.getByTestId("trip-sparkline-t1")).toHaveClass("toneGood");
  });

  it("shows only the line when there is nothing else to say", () => {
    render(<VerdictLine verdict={verdict({ action: "learning", chip: null, detail: null, points: [], spark_label: null })} tripId="t1" />);
    expect(screen.getByTestId("trip-verdict-t1")).toHaveTextContent(/^Lowest in 21 days$/);
    expect(screen.queryByTestId("trip-sparkline-t1")).not.toBeInTheDocument();
  });
});
