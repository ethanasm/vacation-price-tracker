import type { Purchase } from "../../lib/api";
import {
  MARKER_LINE_HEIGHT,
  PURCHASE_COPY,
  boughtChip,
  boughtSides,
  draftErrors,
  bookedLine,
  closesMarkForm,
  everythingBookedLine,
  formatMoney,
  localIsoDate,
  marksLine,
  nothingLeftToTrack,
  paidTotal,
  purchaseBody,
  purchaseDraft,
  purchaseMarkerLabel,
  withPurchaseDays,
  purchaseOf,
  purchaseRecordLine,
  syncFormPurchases,
  undoLine,
} from "../../lib/purchases";

function purchase(kind: Purchase["kind"], overrides: Partial<Purchase> = {}): Purchase {
  return {
    id: `p-${kind}`,
    kind,
    price: kind === "flight" ? "512.00" : "1488.50",
    purchased_on: "2026-12-10",
    label: kind === "flight" ? "UA1809 / UA1810" : "Riverhouse",
    offer_key: null,
    created_at: "2026-12-10T12:00:00Z",
    ...overrides,
  };
}

// Local noon, so the local calendar day is the same in every timezone.
const TODAY = new Date(2026, 11, 10, 12, 0, 0);

describe("formatMoney", () => {
  it.each([
    [1488, "$1,488"],
    ["1488.00", "$1,488"],
    ["1488.5", "$1,488.50"],
    [1488.5, "$1,488.50"],
    ["512", "$512"],
    [0.1, "$0.10"],
  ])("formats %p as %p", (value, expected) => {
    expect(formatMoney(value)).toBe(expected);
  });

  it("shows a dash for something that isn't a number", () => {
    expect(formatMoney("abc")).toBe("—");
  });
});

describe("record and hero lines", () => {
  it("writes the flights record line", () => {
    expect(purchaseRecordLine(purchase("flight"))).toBe("Flights bought Dec 10 · $512 · UA1809 / UA1810");
  });

  it("writes the hotel record line", () => {
    expect(purchaseRecordLine(purchase("hotel", { purchased_on: "2026-01-03" }))).toBe(
      "Hotel booked Jan 3 · $1,488.50 · Riverhouse",
    );
  });

  it("writes the chart marker labels", () => {
    expect(purchaseMarkerLabel(purchase("flight"))).toBe("Flights bought · $512");
    expect(purchaseMarkerLabel(purchase("hotel"))).toBe("Hotel booked · $1,488.50");
  });

  it("sums every purchase in the all-booked line", () => {
    expect(everythingBookedLine([purchase("flight"), purchase("hotel")])).toBe("Everything's booked · $2,000.50 paid");
    expect(everythingBookedLine([purchase("flight")])).toBe("Everything's booked · $512 paid");
  });

  it("writes the trip list's booked total", () => {
    expect(bookedLine([purchase("flight"), purchase("hotel")])).toBe("Booked · $2,000.50");
  });
});

describe("purchaseOf / boughtSides", () => {
  const both = [purchase("flight"), purchase("hotel")];

  it("finds the side's purchase", () => {
    expect(purchaseOf(both, "hotel")?.id).toBe("p-hotel");
    expect(purchaseOf([purchase("flight")], "hotel")).toBeNull();
    expect(purchaseOf(undefined, "flight")).toBeNull();
  });

  it("says which sides are bought", () => {
    expect(boughtSides([purchase("flight")])).toEqual({ flight: true, hotel: false });
    expect(boughtSides(null)).toEqual({ flight: false, hotel: false });
  });
});

describe("nothingLeftToTrack", () => {
  const trip = (overrides: Record<string, unknown> = {}) => ({
    track_flights: true,
    track_hotels: true,
    purchases: [] as Purchase[],
    ...overrides,
  });

  it("is true when every side is bought", () => {
    expect(nothingLeftToTrack(trip({ track_flights: false, track_hotels: false, purchases: [purchase("flight"), purchase("hotel")] }))).toBe(true);
  });

  it("is true when one side is bought and the other was never tracked", () => {
    expect(nothingLeftToTrack(trip({ track_flights: false, track_hotels: false, purchases: [purchase("flight")] }))).toBe(true);
  });

  it("is false while a side is still tracked", () => {
    expect(nothingLeftToTrack(trip({ track_flights: false, purchases: [purchase("flight")] }))).toBe(false);
  });

  it("follows the tracking flag, as the API does, even without hotel preferences", () => {
    // The API still checks this trip's hotels, so it is not booked.
    const noHotelPrefs = { ...trip({ track_flights: false, purchases: [purchase("flight")] }), hotel_prefs: null };
    expect(nothingLeftToTrack(noHotelPrefs)).toBe(false);
  });

  it("counts a bought side as untracked even if its flag is stale", () => {
    expect(nothingLeftToTrack(trip({ purchases: [purchase("flight"), purchase("hotel")] }))).toBe(true);
  });

  it("is false with no purchases (a trip that never tracked anything is not 'booked')", () => {
    expect(nothingLeftToTrack(trip({ track_flights: false, track_hotels: false }))).toBe(false);
    expect(nothingLeftToTrack(null)).toBe(false);
  });
});

describe("closesMarkForm", () => {
  const problem = (slug: string) => `https://vacation-price-tracker.dev/problems/${slug}`;

  it.each([
    [409, problem("already-bought")],
    [422, problem("side-not-tracked")],
    [409, problem("conflict")],
    [409, undefined],
  ])("closes on %p %p: the trip changed, retrying can't succeed", (status, type) => {
    expect(closesMarkForm({ status, type })).toBe(true);
  });

  it.each([
    [422, problem("validation-error")],
    [422, undefined],
    [404, problem("trip-not-found")],
    [500, undefined],
  ])("keeps the form open on %p %p", (status, type) => {
    expect(closesMarkForm({ status, type })).toBe(false);
  });
});

describe("localIsoDate", () => {
  it("formats the local calendar day", () => {
    expect(localIsoDate(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });
});

describe("purchaseDraft", () => {
  it("starts from the pick's label and price, dated today", () => {
    expect(purchaseDraft({ label: "UA1809 / UA1810", price: "512" }, TODAY)).toEqual({
      label: "UA1809 / UA1810",
      price: "512",
      purchasedOn: "2026-12-10",
    });
  });

  it("keeps cents only when there are some", () => {
    expect(purchaseDraft({ label: "Eviva", price: 1488.5 }, TODAY).price).toBe("1488.50");
    expect(purchaseDraft({ label: "Eviva", price: "1488.00" }, TODAY).price).toBe("1488");
  });

  it("leaves the fields empty without a pick", () => {
    expect(purchaseDraft({ label: null, price: null }, TODAY)).toEqual({
      label: "",
      price: "",
      purchasedOn: "2026-12-10",
    });
  });
});

describe("draftErrors", () => {
  const ok = { label: "Riverhouse", price: "1488.50", purchasedOn: "2026-12-10" };

  it("finds nothing wrong with a complete draft", () => {
    expect(draftErrors(ok, TODAY)).toEqual({});
  });

  it("accepts a dollar sign and thousands separators", () => {
    expect(draftErrors({ ...ok, price: "$1,488.50" }, TODAY)).toEqual({});
  });

  it.each(["", "0", "-5", "abc", "1.234", "100000.01"])("refuses the price %p", (price) => {
    expect(draftErrors({ ...ok, price }, TODAY)).toEqual({ price: "Enter what you paid, up to $100,000" });
  });

  it("accepts the top of the price range", () => {
    expect(draftErrors({ ...ok, price: "100000" }, TODAY)).toEqual({});
  });

  it.each(["", "   ", "x".repeat(201)])("refuses the label %p", (label) => {
    expect(draftErrors({ ...ok, label }, TODAY)).toEqual({
      label: "Name what you bought (up to 200 characters)",
    });
  });

  it.each(["", "2019-12-31", "2026-12-12", "not-a-date", "2026-02-31"])("refuses the date %p", (purchasedOn) => {
    expect(draftErrors({ ...ok, purchasedOn }, TODAY)).toEqual({ purchasedOn: "Pick a date from 2020 to today" });
  });

  it("allows tomorrow for timezone slack and the earliest day", () => {
    expect(draftErrors({ ...ok, purchasedOn: "2026-12-11" }, TODAY)).toEqual({});
    expect(draftErrors({ ...ok, purchasedOn: "2020-01-01" }, TODAY)).toEqual({});
  });

  it("reports every field that is wrong", () => {
    expect(Object.keys(draftErrors({ label: "", price: "", purchasedOn: "" }, TODAY)).sort()).toEqual([
      "label",
      "price",
      "purchasedOn",
    ]);
  });
});

describe("purchaseBody", () => {
  it("sends the trimmed label, the plain price and the offer key", () => {
    expect(
      purchaseBody("flight", { label: "  UA1809  ", price: "$1,488.50", purchasedOn: "2026-12-10" }, "f1:UA1809"),
    ).toEqual({
      kind: "flight",
      price: "1488.50",
      purchased_on: "2026-12-10",
      label: "UA1809",
      offer_key: "f1:UA1809",
    });
  });

  it.each([
    ["185,25", "185.25"],
    ["185,5", "185.5"],
    ["1,850.25", "1850.25"],
    ["1,850", "1850"],
    ["12,345,678", "12345678"],
  ])("reads %p as %p", (price, sent) => {
    expect(purchaseBody("hotel", { label: "Eviva", price, purchasedOn: "2026-12-10" }, null).price).toBe(sent);
  });

  it("omits a missing offer key", () => {
    expect(purchaseBody("hotel", { label: "Eviva", price: "538", purchasedOn: "2026-12-10" }, null)).toEqual({
      kind: "hotel",
      price: "538",
      purchased_on: "2026-12-10",
      label: "Eviva",
    });
  });
});

describe("withPurchaseDays", () => {
  const row = (day: string) => ({ day, label: day, total: 100 });
  const rows = [row("2026-12-07"), row("2026-12-08"), row("2026-12-10")];

  it("marks a charted purchase day without adding a row", () => {
    const result = withPurchaseDays(rows, [purchase("flight", { purchased_on: "2026-12-08" })]);
    expect(result.rows).toEqual(rows);
    expect(result.markers).toEqual([
      { day: "2026-12-08", label: "Flights bought · $512", position: "insideBottomLeft", tier: 0, dy: 0 },
    ]);
  });

  it("gives a day with no check its own empty row, in date order", () => {
    const result = withPurchaseDays(rows, [purchase("flight", { purchased_on: "2026-12-09" })]);
    expect(result.rows.map((r) => r.day)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    // The new row has a slot and a label, and no prices.
    expect(result.rows[2]).toEqual({ day: "2026-12-09", label: "Dec 9" });
    expect(result.markers[0].day).toBe("2026-12-09");
  });

  it("puts a purchase made after the last check on its own day at the end", () => {
    const result = withPurchaseDays(rows, [purchase("hotel", { purchased_on: "2026-12-11" })]);
    expect(result.rows.map((r) => r.day)).toEqual(["2026-12-07", "2026-12-08", "2026-12-10", "2026-12-11"]);
    expect(result.markers[0]).toEqual({
      day: "2026-12-11",
      label: "Hotel booked · $1,488.50",
      position: "insideBottomRight",
      tier: 0,
      dy: 0,
    });
  });

  it("clamps a purchase made before the chart starts to its first day", () => {
    const result = withPurchaseDays(rows, [purchase("hotel", { purchased_on: "2026-12-01" })]);
    expect(result.rows).toEqual(rows);
    expect(result.markers[0]).toMatchObject({ day: "2026-12-07", position: "insideBottomLeft" });
  });

  it("anchors labels at the foot of the plot, clear of the Now badge in its top-right corner", () => {
    // Bought today, the usual case: the marker is the chart's last day, right under the badge.
    const today = withPurchaseDays(rows, [purchase("flight", { purchased_on: "2026-12-11" })]).markers[0];
    expect(today.position).toBe("insideBottomRight");
    const all = withPurchaseDays(rows, [
      purchase("flight", { purchased_on: "2026-12-01" }),
      purchase("hotel", { purchased_on: "2026-12-11" }),
    ]).markers;
    expect(all.map((m) => m.position.startsWith("insideBottom"))).toEqual([true, true]);
  });

  it("anchors the label to the side with room: left half reads rightward, right half leftward", () => {
    const five = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"].map(row);
    const at = (day: string) => withPurchaseDays(five, [purchase("flight", { purchased_on: day })]).markers[0].position;
    expect(at("2026-12-01")).toBe("insideBottomLeft");
    expect(at("2026-12-02")).toBe("insideBottomLeft");
    expect(at("2026-12-03")).toBe("insideBottomRight");
    expect(at("2026-12-05")).toBe("insideBottomRight");
  });

  it("adds one row for two purchases on the same uncharted day", () => {
    const result = withPurchaseDays(rows, [
      purchase("flight", { purchased_on: "2026-12-09" }),
      purchase("hotel", { purchased_on: "2026-12-09" }),
    ]);
    expect(result.rows).toHaveLength(4);
    expect(result.markers).toHaveLength(2);
  });

  it("stacks the labels of two purchases on the same day so they don't overlap", () => {
    const result = withPurchaseDays(rows, [
      purchase("flight", { purchased_on: "2026-12-08" }),
      purchase("hotel", { purchased_on: "2026-12-08" }),
    ]);
    expect(result.markers.map((m) => [m.day, m.tier])).toEqual([
      ["2026-12-08", 0],
      ["2026-12-08", 1],
    ]);
    // Anchored at the foot, each later label climbs a line rather than dropping out of the plot.
    expect(result.markers.map((m) => m.dy)).toEqual([0, -MARKER_LINE_HEIGHT]);
  });

  it("stacks the second label on nearby days too, where they can still collide", () => {
    const result = withPurchaseDays(rows, [
      purchase("flight", { purchased_on: "2026-12-07" }),
      purchase("hotel", { purchased_on: "2026-12-08" }),
    ]);
    expect(result.markers.map((m) => m.tier)).toEqual([0, 1]);
  });

  it("draws nothing on an empty chart or without purchases", () => {
    expect(withPurchaseDays([], [purchase("flight")])).toEqual({ rows: [], markers: [] });
    expect(withPurchaseDays(rows, undefined)).toEqual({ rows, markers: [] });
  });
});

describe("syncFormPurchases", () => {
  const tracking = { trackFlights: true, trackHotels: true, boughtFlights: false, boughtHotels: false };

  it("turns a side bought elsewhere off", () => {
    expect(syncFormPurchases(tracking, { flight: true, hotel: false })).toEqual({
      trackFlights: false,
      trackHotels: true,
      boughtFlights: true,
      boughtHotels: false,
    });
  });

  it("turns a side undone elsewhere back on", () => {
    expect(
      syncFormPurchases(
        { trackFlights: true, trackHotels: false, boughtFlights: false, boughtHotels: true },
        { flight: false, hotel: false },
      ),
    ).toEqual({ trackFlights: true, trackHotels: true, boughtFlights: false, boughtHotels: false });
  });

  it("leaves an unbought side's unsaved switch alone", () => {
    expect(
      syncFormPurchases({ ...tracking, trackHotels: false }, { flight: false, hotel: false }),
    ).toEqual({ ...tracking, trackHotels: false });
  });
});

describe("PURCHASE_COPY", () => {
  it("holds the shared copy", () => {
    expect(PURCHASE_COPY.flight.button).toBe("I bought these flights");
    expect(PURCHASE_COPY.hotel.button).toBe("I booked this hotel");
    expect(PURCHASE_COPY.flight.marked).toBe("Flights marked as bought. They're no longer tracked.");
    expect(PURCHASE_COPY.hotel.undone).toBe("Hotels are tracked again.");
  });
});

describe("the redesigned trip page's words", () => {
  it("says what was paid and what stays tracked", () => {
    expect(boughtChip(purchase("hotel"))).toBe("Bought Dec 10 · $1,488.50");
    expect(paidTotal([purchase("flight", { price: "0.10" }), purchase("hotel", { price: "0.20" })])).toBe(0.3);
    expect(marksLine(["flight"])).toBe("No booking is made. Flights stay tracked.");
    expect(marksLine(["hotel"])).toBe("No booking is made. The hotel stays tracked.");
    expect(marksLine([])).toBe("No booking is made. Price checks stop for this trip.");
    expect(undoLine("hotel", "on")).toBe(
      "This removes the hotel receipt and any cancellation reminders. Price checks resume. Your booking stays with the seller.",
    );
    expect(undoLine("flight", "paused")).toBe(
      "This removes the flights receipt. This trip stays paused. Your booking stays with the seller.",
    );
  });

  it("sends the deadline with the hotel", () => {
    const cancellation = { date: "2027-09-18", time: "18:00", time_zone: "Europe/Berlin", remind: false, revision: null };
    const draft = { label: "Eviva", price: "538", purchasedOn: "2026-12-10" };
    expect(purchaseBody("hotel", draft, null, cancellation).cancellation).toEqual(cancellation);
    expect(purchaseBody("hotel", draft, null, null)).not.toHaveProperty("cancellation");
  });
});
