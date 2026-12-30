import type { ApiFlightOffer, ApiHotelOffer, PriceSnapshot, RouteInsights } from "../../lib/api";
import {
  computePairVerdict,
  latestRouteInsights,
  pairLabels,
  pairTrend,
  routeLevelWord,
  type VerdictInput,
  verdictCopy,
} from "../../lib/pair-verdict";
import { flightStableKey } from "../../lib/price-history";

const HOUR = 3600_000;
const FLIGHT = {
  carrier_code: "UA",
  flight_number: "100",
  departure_airport: "SFO",
  arrival_airport: "LAX",
  departure_time: "2026-08-01T08:00:00Z",
};
const flightOffer = (price: number): ApiFlightOffer =>
  ({ price: String(price), itineraries: [{ segments: [FLIGHT] }] }) as unknown as ApiFlightOffer;
const hotelOffer = (price: number): ApiHotelOffer =>
  ({ name: "Hotel Test", price: String(price) }) as unknown as ApiHotelOffer;

const FLIGHT_KEY = flightStableKey(flightOffer(0));

const dayIso = (n: number, hour = 12) =>
  `2026-07-${String(n).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00Z`;

function snap(
  created_at: string,
  flight: number | null,
  hotel: number | null,
  extra: Partial<PriceSnapshot> = {}
): PriceSnapshot {
  return {
    id: `snap-${created_at}-${flight}-${hotel}`,
    created_at,
    flight_price: null,
    hotel_price: hotel === null ? null : String(hotel),
    total_price: null,
    flight_offers: flight === null ? [] : [flightOffer(flight)],
    hotel_offers: hotel === null ? [] : [hotelOffer(hotel)],
    ...extra,
  } as PriceSnapshot;
}

/** One snapshot per day (days 1..n); pair price = flight 1000 + hotel remainder. */
const pairDays = (pairs: number[]): PriceSnapshot[] =>
  pairs.map((p, i) => snap(dayIso(i + 1), 1000, p - 1000));

const NOW = new Date("2026-07-20T12:00:00Z");
const both = (now: Date = NOW): VerdictInput => ({
  selectedFlightKey: FLIGHT_KEY,
  trackFlights: true,
  trackHotels: true,
  now,
});

describe("computePairVerdict states", () => {
  const cases: { name: string; pairs: number[]; expected: Record<string, unknown> }[] = [
    { name: "learning under 5 days", pairs: [1400, 1380, 1349, 1390], expected: { state: "learning", countedDays: 4 } },
    {
      name: "near low",
      pairs: [1400, 1380, 1349, 1390, 1371],
      expected: { state: "near_low", current: 1371, low: 1349, high: 1400, aboveLow: 22 },
    },
    { name: "lowest", pairs: [1400, 1390, 1380, 1370, 1349], expected: { state: "lowest", daysTracked: 5 } },
    { name: "above", pairs: [1349, 1360, 1380, 1400, 1450], expected: { state: "above", aboveLow: 101 } },
    { name: "floor: within $25 of a $500 low", pairs: [500, 530, 540, 560, 524], expected: { state: "near_low" } },
    { name: "floor: beyond $25 of a $500 low", pairs: [500, 530, 540, 560, 526], expected: { state: "above" } },
    {
      name: "pct: exactly 3% above a $1000 low is near low",
      pairs: [1000, 1100, 1100, 1100, 1030],
      expected: { state: "near_low", aboveLow: 30 },
    },
    {
      name: "pct: just over 3% above a $1000 low is above",
      pairs: [1000, 1100, 1100, 1100, 1031],
      expected: { state: "above", aboveLow: 31 },
    },
  ];

  const dayCases: {
    name: string;
    createdAts: string[];
    expected: Record<string, unknown>;
  }[] = [
    {
      // Local clock parts: the viewer's days, whatever zone the tests run in.
      name: "buckets by the viewer's calendar day, not by 24h windows",
      createdAts: [new Date(2026, 11, 1, 23, 30).toISOString(), new Date(2026, 11, 2, 0, 30).toISOString()],
      expected: { countedDays: 2, firstDay: "2026-12-01", daysTracked: 2 },
    },
    {
      name: "gapped history: daysTracked is calendar-inclusive",
      createdAts: ["2026-12-01T12:00:00Z", "2026-12-02T12:00:00Z", "2026-12-06T12:00:00Z"],
      expected: { countedDays: 3, daysTracked: 6 },
    },
  ];

  it.each(dayCases)("$name", ({ createdAts, expected }) => {
    const history = createdAts.map((at) => snap(at, 200, 100));
    expect(computePairVerdict(history, both())).toMatchObject(expected);
  });

  it.each(cases)("$name", ({ pairs, expected }) => {
    expect(computePairVerdict(pairDays(pairs), both())).toMatchObject(expected);
  });

  it("does not count a day where the hotel is missing", () => {
    const history = pairDays([1400, 1380, 1349, 1390, 1371]);
    history[2] = snap(dayIso(3), 1000, null);
    const v = computePairVerdict(history, both());
    expect(v.countedDays).toBe(4);
    expect(v.state).toBe("learning");
  });

  it("counts days in the viewer's zone, not UTC", () => {
    // Local clock parts: one local day in any zone, two UTC days anywhere off UTC.
    const early = new Date(2026, 11, 13, 0, 1).toISOString();
    const late = new Date(2026, 11, 13, 23, 59).toISOString();
    const v = computePairVerdict([snap(late, 1000, 300), snap(early, 1000, 320)], both(new Date(2026, 11, 14, 8)));
    expect(v.countedDays).toBe(1);
    expect(v.firstDay).toBe("2026-12-13");
    expect(v.daysTracked).toBe(1);
  });

  it("uses the cheaper of two same-day snapshots and counts the day once", () => {
    const history = [snap(dayIso(1, 9), 200, 100), snap(dayIso(1, 18), 180, 100)];
    const v = computePairVerdict(history, both());
    expect(v.countedDays).toBe(1);
    expect(v.current).toBe(280);
  });

  it("judges the latest check, not the day's cheapest quote", () => {
    const history = [snap(dayIso(1, 8), 180, 100), snap(dayIso(1, 15), 200, 100)];
    const v = computePairVerdict(history, both());
    expect(v.current).toBe(300);
    expect(v.low).toBe(280);
    expect(v.aboveLow).toBe(20);
  });

  it("judges the newest check that priced the pair when the newest check lacks a tracked side", () => {
    const history = [snap(dayIso(1, 8), 180, 100), snap(dayIso(1, 15), 200, null)];
    const v = computePairVerdict(history, both());
    expect(v.current).toBe(280);
    expect(v.low).toBe(280);
  });

  it("does not mix a newer flight-only check into current", () => {
    // Trip detail reads both offers from the 08:00 check (offerSnapshot), so the
    // hero is $680; current must not add the 14:00 flight to the 08:00 hotel.
    const history = [snap(dayIso(1, 8), 142, 538), snap(dayIso(1, 14), 120, null)];
    const v = computePairVerdict(history, both());
    expect(v.current).toBe(680);
  });

  it("tracks flights alone and hotels alone", () => {
    const history = [snap(dayIso(1), 200, null), snap(dayIso(2), 190, null), snap(dayIso(3), null, 90)];
    const flightOnly = computePairVerdict(history, { ...both(), trackHotels: false });
    expect(flightOnly.countedDays).toBe(2);
    expect(flightOnly.current).toBe(190);
    const hotelOnly = computePairVerdict(history, { ...both(), trackFlights: false });
    expect(hotelOnly.countedDays).toBe(1);
    expect(hotelOnly.current).toBe(90);
  });

  it("is learning with no data when a tracked selection is missing", () => {
    const v = computePairVerdict(pairDays([1, 2, 3, 4, 5]), { ...both(), selectedFlightKey: null });
    expect(v).toMatchObject({ state: "learning", countedDays: 0, current: null, firstDay: null });
  });

  it("prices the hotel side as each check's hotel_price, and skips checks of another stay", () => {
    const history = [
      ...pairDays([1400, 1380]),
      // Another stay: its hotels are left out, its price is not this hotel's.
      snap(dayIso(3), 1000, null, { hotel_price: "50" }),
      // The picked hotel was not found that day.
      snap(dayIso(4), 1000, 300, { hotel_price: null }),
    ];
    const v = computePairVerdict(history, both());
    expect(v).toMatchObject({ countedDays: 2, low: 1380, current: 1380 });
  });

  it("flags stale after 36h", () => {
    const history = pairDays([1400, 1380]);
    const newest = Date.parse(dayIso(2));
    expect(computePairVerdict(history, both(new Date(newest + 37 * HOUR))).stale).toBe(true);
    const fresh = computePairVerdict(history, both(new Date(newest + 35 * HOUR)));
    expect(fresh.stale).toBe(false);
    expect(fresh.lastCheckedAt).toBe(dayIso(2));
  });

  it("is not stale at exactly 36h (rule is more than 36h)", () => {
    const history = pairDays([1400]);
    const newest = Date.parse(dayIso(1));
    expect(computePairVerdict(history, both(new Date(newest + 36 * HOUR))).stale).toBe(false);
    expect(computePairVerdict(history, both(new Date(newest + 36 * HOUR + 1))).stale).toBe(true);
  });
});

describe("latestRouteInsights", () => {
  const insights: RouteInsights = { price_level: "low", price_level_code: 1, history: [] };

  it("falls back to an older snapshot within 48h", () => {
    const history = [
      snap(dayIso(2), 1, 1, { route_insights: null }),
      snap(dayIso(1), 1, 1, { route_insights: insights }),
    ];
    expect(latestRouteInsights(history)).toBe(insights);
  });

  it("returns null when the insights are 49h older than the newest snapshot", () => {
    const history = [
      snap(dayIso(4, 13), 1, 1, { route_insights: null }),
      snap(dayIso(2, 12), 1, 1, { route_insights: insights }),
    ];
    expect(latestRouteInsights(history)).toBeNull();
  });

  it("still returns insights exactly 48h older than the newest snapshot", () => {
    const history = [
      snap(dayIso(4, 12), 1, 1, { route_insights: null }),
      snap(dayIso(2, 12), 1, 1, { route_insights: insights }),
    ];
    expect(latestRouteInsights(history)).toBe(insights);
  });

  it("returns null for empty history", () => {
    expect(latestRouteInsights([])).toBeNull();
  });

  it("returns null when flights aren't tracked (bought or never tracked)", () => {
    const history = [snap(dayIso(1), 1, 1, { route_insights: insights })];
    expect(latestRouteInsights(history, { trackFlights: false })).toBeNull();
    expect(latestRouteInsights(history, { trackFlights: true })).toBe(insights);
  });
});

describe("routeLevelWord", () => {
  it.each([
    ["low", 1, "low"],
    ["typical", 3, "typical"],
    ["typical", 4, "typical"],
    [null, 4, null],
    [null, 1, null],
    ["high", 5, null],
    [undefined, undefined, null],
  ])("price_level %s (code %s) -> %s", (level, code, word) => {
    expect(
      routeLevelWord({ price_level: level, price_level_code: code } as RouteInsights),
    ).toBe(word);
  });
});

describe("pairLabels", () => {
  const labels = { flightLabel: "Delta 9:00", hotelLabel: "Hotel Lumen" };

  it("names both sides on a flight + hotel trip", () => {
    expect(pairLabels({ trackFlights: true, trackHotels: true, ...labels })).toEqual(labels);
  });

  it("hides the hotel on a flight-only trip", () => {
    expect(pairLabels({ trackFlights: true, trackHotels: false, ...labels })).toEqual({
      flightLabel: "Delta 9:00",
      hotelLabel: null,
    });
  });

  it("hides the flight on a hotel-only trip", () => {
    expect(pairLabels({ trackFlights: false, trackHotels: true, ...labels })).toEqual({
      flightLabel: null,
      hotelLabel: "Hotel Lumen",
    });
  });

  it("falls back to generic names when nothing is selected", () => {
    expect(pairLabels({ trackFlights: true, trackHotels: true })).toEqual({
      flightLabel: "Your flight",
      hotelLabel: "Your hotel",
    });
    expect(pairLabels({ trackFlights: false, trackHotels: true })).toEqual({
      flightLabel: null,
      hotelLabel: "Your hotel",
    });
  });
});

describe("pairTrend", () => {
  // Newest-first, like the API; the pick is flight 1000 + "Hotel Test".
  const otherHotel = { name: "Cheaper Inn", price: "100" } as unknown as ApiHotelOffer;

  it("compares the pick's price in the newest check with the check before", () => {
    const down = [snap(dayIso(2), 1000, 560), snap(dayIso(1), 1000, 600)];
    expect(pairTrend(down, both())).toEqual({ percent: "-2.5%", down: true });
    const up = [snap(dayIso(2), 1000, 640), snap(dayIso(1), 1000, 600)];
    expect(pairTrend(up, both())).toEqual({ percent: "+2.5%", down: false });
  });

  it("reads the two newest checks whatever order the history arrives in", () => {
    const oldestFirst = [snap(dayIso(1), 1000, 600), snap(dayIso(2), 1000, 560)];
    expect(pairTrend(oldestFirst, both())).toEqual({ percent: "-2.5%", down: true });
  });

  it("follows the pick, not the cheapest pair", () => {
    // A cheaper hotel appears in the newest check; the pick did not move.
    const history = [
      snap(dayIso(2), 1000, 600, { hotel_offers: [hotelOffer(600), otherHotel] }),
      snap(dayIso(1), 1000, 600),
    ];
    expect(pairTrend(history, both())).toBeNull();
  });

  it("shows nothing when a tracked side of the pick is missing from either check", () => {
    expect(pairTrend([snap(dayIso(2), 1000, null), snap(dayIso(1), 1000, 600)], both())).toBeNull();
    expect(pairTrend([snap(dayIso(2), 1000, 600), snap(dayIso(1), null, 600)], both())).toBeNull();
  });

  it("shows nothing with fewer than two checks or a change that rounds to 0.0%", () => {
    expect(pairTrend([snap(dayIso(1), 1000, 600)], both())).toBeNull();
    expect(pairTrend([snap(dayIso(2), 1000, 600.4), snap(dayIso(1), 1000, 600)], both())).toBeNull();
  });

  it("prices only the tracked side of a flight-only trip", () => {
    const flightOnly = { ...both(), trackHotels: false };
    const history = [snap(dayIso(2), 975, null), snap(dayIso(1), 1000, null)];
    expect(pairTrend(history, flightOnly)).toEqual({ percent: "-2.5%", down: true });
  });
});

describe("verdictCopy", () => {
  it("keeps the pair copy when both sides are tracked", () => {
    const copy = verdictCopy({ trackFlights: true, trackHotels: true });
    expect(copy.waiting).toBe("Waiting for the first full check of this pair.");
    expect(copy.tracking(1)).toBe("Tracking this pair for 1 day.");
    expect(copy.tracking(3)).toBe("Tracking this pair for 3 days.");
    expect(copy.goodTime).toBe("A good time to book this pair.");
    expect(copy.range).toBe("Pair range from your tracking");
    expect(copy.label).toBe("Pair price verdict");
  });

  it("names the hotel when only the hotel is left (flights bought or never tracked)", () => {
    const copy = verdictCopy({ trackFlights: false, trackHotels: true });
    expect(copy.waiting).toBe("Waiting for the first full check of this hotel.");
    expect(copy.tracking(1)).toBe("Tracking this hotel for 1 day.");
    expect(copy.tracking(4)).toBe("Tracking this hotel for 4 days.");
    expect(copy.goodTime).toBe("A good time to book this hotel.");
    expect(copy.range).toBe("Hotel range from your tracking");
    expect(copy.label).toBe("Hotel price verdict");
  });

  it("names the flights when only flights are left", () => {
    const copy = verdictCopy({ trackFlights: true, trackHotels: false });
    expect(copy.waiting).toBe("Waiting for the first full check of these flights.");
    expect(copy.tracking(2)).toBe("Tracking these flights for 2 days.");
    expect(copy.goodTime).toBe("A good time to book these flights.");
    expect(copy.range).toBe("Flight range from your tracking");
    expect(copy.label).toBe("Flight price verdict");
  });

  it("falls back to the pair copy when nothing is tracked", () => {
    expect(verdictCopy({ trackFlights: false, trackHotels: false }).goodTime).toBe("A good time to book this pair.");
  });
});

describe("flight basis key", () => {
  const keyed = (n: number, key: string | null, flight: number, hotel = 500) =>
    snap(dayIso(n), null, hotel, { flight_price: String(flight), flight_basis_key: key } as Partial<PriceSnapshot>);

  it("verdict uses flight_price from the current series only", () => {
    const history = [1, 2, 3, 4, 5].map((d) => keyed(d, "k1", 600)).concat([6, 7].map((d) => keyed(d, "k2", 900)));
    const verdict = computePairVerdict(history, {
      selectedFlightKey: FLIGHT_KEY,
      trackFlights: true,
      trackHotels: true,
      now: new Date(dayIso(7, 13)),
      flightBasisKey: "k2",
    });
    expect(verdict.countedDays).toBe(2);
    expect(verdict.current).toBe(1400);
    expect(verdict.low).toBe(1400);
    expect(verdict.state).toBe("learning");
  });

  it("trend compares the two newest checks of the series", () => {
    const history = [keyed(5, "k2", 1000), keyed(6, "k2", 900)];
    const trend = pairTrend(history, {
      selectedFlightKey: null,
      trackFlights: true,
      trackHotels: true,
      flightBasisKey: "k2",
    });
    expect(trend).toEqual({ percent: "-6.7%", down: true });
    expect(
      pairTrend([keyed(5, "k1", 1000), keyed(6, "k2", 900)], {
        selectedFlightKey: null,
        trackFlights: true,
        trackHotels: true,
        flightBasisKey: "k2",
      }),
    ).toBeNull();
  });
});
