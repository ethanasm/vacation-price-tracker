import { INSIGHTS_COPY, actionTone, sideLabel, sparklinePath } from "@/lib/insights";

const pts = (...prices: number[]) =>
  prices.map((price, i) => ({ day: `2026-12-${String(i + 1).padStart(2, "0")}`, price }));

describe("sparklinePath", () => {
  it("spreads points across the width and maps the low to the bottom, the high to the top", () => {
    const geo = sparklinePath(pts(200, 100, 150), 106, 46);
    // Inner box: x 3..103, y 3..43. High (200) at the top, low (100) at the bottom.
    expect(geo).toEqual({ d: "M3 3 L53 43 L103 23", end: { x: 103, y: 23 } });
  });

  it("rounds coordinates to two decimals", () => {
    const geo = sparklinePath(pts(1, 2, 3, 4), 10, 10);
    expect(geo?.d).toBe("M3 7 L4.33 5.67 L5.67 4.33 L7 3");
  });

  it("draws a flat series as a level line through the middle", () => {
    const geo = sparklinePath(pts(500, 500, 500), 106, 40);
    expect(geo).toEqual({ d: "M3 20 L53 20 L103 20", end: { x: 103, y: 20 } });
  });

  it("gives nothing for a single point or none", () => {
    expect(sparklinePath(pts(420), 106, 40)).toBeNull();
    expect(sparklinePath([], 106, 40)).toBeNull();
  });

  it("skips non-finite prices rather than drawing them as zero", () => {
    const geo = sparklinePath(pts(200, Number.NaN, 100), 106, 46);
    expect(geo?.d).toBe("M3 3 L103 43");
    expect(sparklinePath(pts(200, Number.NaN), 106, 46)).toBeNull();
  });
});

describe("actionTone", () => {
  it.each([
    ["buy_now", "good"],
    ["good_price", "good"],
    ["wait", "warn"],
    ["above_low", "warn"],
    ["learning", "neutral"],
    ["booked", "neutral"],
  ] as const)("%s reads %s", (action, tone) => {
    expect(actionTone(action)).toBe(tone);
  });
});

describe("sideLabel", () => {
  it("names the cheapest side, so the card is never read as the trip page's pick", () => {
    expect(sideLabel("flight")).toBe("Cheapest flights");
    expect(sideLabel("hotel")).toBe("Cheapest hotel");
    expect(sideLabel("hotel", true)).toBe("Your hotel");
  });
});

describe("INSIGHTS_COPY", () => {
  it("holds the chrome copy shared with mobile", () => {
    expect(INSIGHTS_COPY).toEqual({
      heading: "Insights",
      kickerAi: "AI summary",
      kickerFallback: "Summary",
      footnote:
        "Reads come from your own price history and Google's route fares. They describe the trend, not a forecast.",
      error: "Couldn't load insights.",
      retry: "Try again",
    });
  });
});
