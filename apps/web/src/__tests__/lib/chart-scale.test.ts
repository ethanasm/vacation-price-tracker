import { alertPrice, dayNumber, lowestPoint, withAlertPrice, withCheckingDay, withGaps } from "@/lib/chart-scale";
import { fittedTicks } from "@/lib/price-history";

const row = (day: string, total?: number) => ({ day, label: day, total });

describe("dayNumber", () => {
  it("counts days, across months and daylight saving", () => {
    expect(dayNumber("2026-12-09") - dayNumber("2026-12-02")).toBe(7);
    expect(dayNumber("2026-11-02") - dayNumber("2026-10-31")).toBe(2);
  });
});

describe("withGaps", () => {
  it("adds one empty row where days had no check", () => {
    const rows = [row("2026-12-01", 1), row("2026-12-02", 2), row("2026-12-09", 3)];
    expect(withGaps(rows)).toEqual([rows[0], rows[1], { day: "2026-12-03", label: "" }, rows[2]]);
  });

  it("leaves daily rows alone", () => {
    const rows = [row("2026-12-31", 1), row("2027-01-01", 2)];
    expect(withGaps(rows)).toEqual(rows);
    expect(withGaps([])).toEqual([]);
  });
});

describe("withCheckingDay", () => {
  const rows = [row("2026-12-29", 1)];
  it("holds a place for a day still being checked", () => {
    expect(withCheckingDay(rows, "2026-12-30", "Dec 30")).toEqual([rows[0], { day: "2026-12-30", label: "Dec 30" }]);
  });

  it("changes nothing when the day has a price, nothing is checked or nothing is plotted", () => {
    expect(withCheckingDay(rows, "2026-12-29", "Dec 29")).toEqual(rows);
    expect(withCheckingDay(rows, null, "")).toEqual(rows);
    expect(withCheckingDay([], "2026-12-30", "Dec 30")).toEqual([]);
  });
});

describe("fittedTicks", () => {
  it("gives round numbers inside the range", () => {
    expect(fittedTicks([14310, 15410])).toEqual([14500, 15000]);
    expect(fittedTicks([412, 588])).toEqual([450, 500, 550]);
  });

  it("never steps by less than a dollar", () => {
    expect(fittedTicks([88, 90])).toEqual([88, 89, 90]);
  });

  it("falls back to the one price there is", () => {
    expect(fittedTicks([200, 200])).toEqual([200]);
  });
});

describe("lowestPoint", () => {
  const total = (r: { total?: number }) => r.total;

  it("finds the lowest price on the first day it was seen", () => {
    const rows = [row("a", 300), row("b", 200), row("c"), row("d", 200), row("e", 250)];
    expect(lowestPoint(rows, total)).toEqual({ point: rows[1], value: 200 });
  });

  it("marks nothing on a flat line, one point or no prices", () => {
    expect(lowestPoint([row("a", 200), row("b", 200)], total)).toBeNull();
    expect(lowestPoint([row("a", 200)], total)).toBeNull();
    expect(lowestPoint([row("a", 0), row("b")], total)).toBeNull();
  });
});

describe("alertPrice", () => {
  const both = { trackFlights: true, trackHotels: true };
  const prefs = {
    threshold_type: "trip_total",
    threshold_value: "15000.00",
    notify_without_threshold: false,
    email_enabled: true,
  };

  it("shows on the view it watches", () => {
    expect(alertPrice({ notification_prefs: prefs }, "total", both)).toBe(15000);
    expect(alertPrice({ notification_prefs: prefs }, "flight", both)).toBeNull();
    expect(alertPrice({ notification_prefs: { ...prefs, threshold_type: "hotel_total" } }, "hotel", both)).toBe(15000);
  });

  it("a trip total is the one tracked side's price", () => {
    expect(alertPrice({ notification_prefs: prefs }, "flight", { trackFlights: true, trackHotels: false })).toBe(15000);
  });

  it("is null when alerts are off, tell of any drop, or have no price", () => {
    expect(alertPrice({}, "total", both)).toBeNull();
    expect(alertPrice({ notification_prefs: { ...prefs, email_enabled: false } }, "total", both)).toBeNull();
    expect(alertPrice({ notification_prefs: { ...prefs, notify_without_threshold: true } }, "total", both)).toBeNull();
    expect(alertPrice({ notification_prefs: { ...prefs, threshold_value: 0 } }, "total", both)).toBeNull();
  });

  it("follows the adjusted alert once a side is bought", () => {
    const adjusted = { threshold_type: "hotel_total", threshold_value: "2000", notify_without_threshold: false };
    const hotelOnly = { trackFlights: false, trackHotels: true };
    expect(alertPrice({ notification_prefs: prefs, alert_adjustment: adjusted }, "hotel", hotelOnly)).toBe(2000);
    const off = { threshold_type: null, threshold_value: null };
    expect(alertPrice({ notification_prefs: prefs, alert_adjustment: off }, "hotel", hotelOnly)).toBeNull();
  });
});

describe("withAlertPrice", () => {
  it("stretches the range to hold a near alert price", () => {
    const [lo, hi] = withAlertPrice([15100, 15600], 15000);
    expect(lo).toBeLessThan(15000);
    expect(hi).toBe(15600);
    expect(withAlertPrice([15100, 15600], 15800)[1]).toBeGreaterThan(15800);
  });

  it("leaves a far one off, so the line is not squashed", () => {
    expect(withAlertPrice([15100, 15600], 5000)).toEqual([15100, 15600]);
    expect(withAlertPrice([15100, 15600], null)).toEqual([15100, 15600]);
  });
});
