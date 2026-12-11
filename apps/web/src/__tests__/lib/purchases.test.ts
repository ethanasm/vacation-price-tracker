import type { Purchase } from "../../lib/api";
import {
  PURCHASE_COPY,
  boughtSides,
  draftError,
  bookedLine,
  everythingBookedLine,
  formatMoney,
  localIsoDate,
  nothingLeftToTrack,
  purchaseBody,
  purchaseDraft,
  purchaseMarkerLabel,
  purchaseMarkers,
  purchaseOf,
  purchaseRecordLine,
  syncFormPurchases,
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

  it("sums every purchase in the everything-booked line", () => {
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
  it("is true when no side is tracked and something was bought", () => {
    expect(nothingLeftToTrack({ trackFlights: false, trackHotels: false }, [purchase("flight")])).toBe(true);
  });

  it("is false while a side is still tracked", () => {
    expect(nothingLeftToTrack({ trackFlights: false, trackHotels: true }, [purchase("flight")])).toBe(false);
  });

  it("is false with no purchases (a trip that never tracked anything is not 'booked')", () => {
    expect(nothingLeftToTrack({ trackFlights: false, trackHotels: false }, [])).toBe(false);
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

describe("draftError", () => {
  const ok = { label: "Riverhouse", price: "1488.50", purchasedOn: "2026-12-10" };

  it("accepts a complete draft", () => {
    expect(draftError(ok, TODAY)).toBeNull();
  });

  it("accepts a dollar sign and thousands separators", () => {
    expect(draftError({ ...ok, price: "$1,488.50" }, TODAY)).toBeNull();
  });

  it.each(["", "0", "-5", "abc", "1.234", "100000.01"])("refuses the price %p", (price) => {
    expect(draftError({ ...ok, price }, TODAY)).toBe("Enter what you paid, up to $100,000");
  });

  it("accepts the top of the price range", () => {
    expect(draftError({ ...ok, price: "100000" }, TODAY)).toBeNull();
  });

  it.each(["", "   ", "x".repeat(201)])("refuses the label %p", (label) => {
    expect(draftError({ ...ok, label }, TODAY)).toBe("Name what you bought (up to 200 characters)");
  });

  it.each(["", "2019-12-31", "2026-12-12", "not-a-date"])("refuses the date %p", (purchasedOn) => {
    expect(draftError({ ...ok, purchasedOn }, TODAY)).toBe("Pick a date from 2020 to today");
  });

  it("allows tomorrow for timezone slack and the earliest day", () => {
    expect(draftError({ ...ok, purchasedOn: "2026-12-11" }, TODAY)).toBeNull();
    expect(draftError({ ...ok, purchasedOn: "2020-01-01" }, TODAY)).toBeNull();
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

  it("omits a missing offer key", () => {
    expect(purchaseBody("hotel", { label: "Eviva", price: "538", purchasedOn: "2026-12-10" }, null)).toEqual({
      kind: "hotel",
      price: "538",
      purchased_on: "2026-12-10",
      label: "Eviva",
    });
  });
});

describe("purchaseMarkers", () => {
  const days = ["2026-12-07", "2026-12-08", "2026-12-10"];

  it("marks the purchase day when it was charted", () => {
    expect(purchaseMarkers([purchase("flight", { purchased_on: "2026-12-08" })], days)).toEqual([
      { day: "2026-12-08", label: "Flights bought · $512" },
    ]);
  });

  it("moves to the next charted day when the purchase day has no check", () => {
    expect(purchaseMarkers([purchase("flight", { purchased_on: "2026-12-09" })], days)[0].day).toBe("2026-12-10");
  });

  it("clamps to the chart's ends", () => {
    expect(purchaseMarkers([purchase("hotel", { purchased_on: "2026-12-01" })], days)[0].day).toBe("2026-12-07");
    expect(purchaseMarkers([purchase("hotel", { purchased_on: "2026-12-20" })], days)[0].day).toBe("2026-12-10");
  });

  it("draws nothing on an empty chart", () => {
    expect(purchaseMarkers([purchase("flight")], [])).toEqual([]);
    expect(purchaseMarkers(undefined, days)).toEqual([]);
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
