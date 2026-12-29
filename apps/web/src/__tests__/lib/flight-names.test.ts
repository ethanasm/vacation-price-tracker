import { arrivalDays, flightsLabel, priceCovers, type LegBoard, type TripLegDetail } from "@/lib/leg-board";

const board = (options: unknown[], extra: Partial<LegBoard> = {}) => ({ stale: false, options, ...extra }) as LegBoard;
const leg = (fields: Partial<TripLegDetail>) => ({ id: "leg", picked_key: null, picked_label: null, ...fields }) as TripLegDetail;

describe("flightsLabel", () => {
  const nameOf = (code: string) => ({ LH: "Lufthansa", OS: "Austrian", TP: "TAP Portugal" })[code] ?? code;
  const flown = (label: string, code: string) => ({
    key: label,
    label,
    price: "1446.00",
    price_kind: "from",
    stops: 0,
    carriers: [code],
  });
  const legOf = (id: string, label: string, code: string, extra: Partial<LegBoard> = {}) =>
    leg({ id, picked_key: label, picked_label: label, board: board([flown(label, code)], extra) });

  it("names each flight with its airline", () => {
    expect(flightsLabel([legOf("a", "LH459", "LH"), legOf("b", "OS73", "OS")], nameOf)).toBe(
      "Lufthansa LH459 + Austrian OS73",
    );
  });

  it("names one airline once", () => {
    expect(flightsLabel([legOf("a", "TP238", "TP"), legOf("b", "TP237", "TP")], nameOf)).toBe("TAP Portugal TP238 + TP237");
  });

  it("names nothing while a flight is unknown", () => {
    expect(flightsLabel([], nameOf)).toBeNull();
    expect(flightsLabel([legOf("a", "LH459", "LH"), leg({ id: "b", board: null })], nameOf)).toBeNull();
    // A return listed for another outbound is not this trip's flight.
    const stale = leg({ id: "b", board: board([flown("OS73", "OS")], { stale: true }) });
    expect(flightsLabel([legOf("a", "LH459", "LH"), stale], nameOf)).toBeNull();
  });
});

describe("arrivalDays", () => {
  it("counts the days between takeoff and landing", () => {
    expect(arrivalDays("2027-08-25T14:00:00", "2027-08-26T09:35:00")).toBe("+1");
    expect(arrivalDays("2027-08-31T23:00:00", "2027-09-02T06:00:00")).toBe("+2");
    expect(arrivalDays("2027-08-25T00:30:00", "2027-08-24T18:00:00")).toBe("-1");
  });

  it("says nothing on the same day or without a time", () => {
    expect(arrivalDays("2027-08-25T14:00:00", "2027-08-25T18:00:00")).toBeNull();
    expect(arrivalDays(null, "2027-08-25T18:00:00")).toBeNull();
    expect(arrivalDays("2027-08-25T14:00:00", "6:00 PM")).toBeNull();
  });
});

describe("priceCovers", () => {
  it("names the cabin and the travelers", () => {
    expect(priceCovers("business", 2)).toBe("Business, total for 2 adults");
    expect(priceCovers("premium_economy", 1)).toBe("Premium economy, total for 1 adult");
    expect(priceCovers(null, null)).toBe("Economy, total for 1 adult");
    expect(priceCovers("suite", 3)).toBe("suite, total for 3 adults");
  });
});
