import type { ApiFlightOffer, ApiHotelOffer, PriceSnapshot, RouteInsights } from "../../lib/api";
import {
  PROVIDER_META,
  aggregateDailyPriceHistory,
  flightStableKey,
  hotelStableKey,
  parsePrice,
  routeHistoryPoints,
  routeBand,
  mergeRouteHistory,
  availableChartViews,
  fittedDomain,
} from "../../lib/price-history";

function snapshot(overrides: Partial<PriceSnapshot> & { created_at: string }): PriceSnapshot {
  return {
    id: overrides.id ?? `snap-${overrides.created_at}`,
    flight_price: null,
    hotel_price: null,
    total_price: null,
    flight_offers: [],
    hotel_offers: [],
    ...overrides,
  } as PriceSnapshot;
}

function hotelOffer(name: string, price: string): ApiHotelOffer {
  return { name, price } as unknown as ApiHotelOffer;
}

function flightOffer(carrier: string, number: string, dep: string, arr: string, date: string, price: string): ApiFlightOffer {
  return {
    price,
    itineraries: [
      {
        segments: [
          {
            carrier_code: carrier,
            flight_number: number,
            departure_airport: dep,
            arrival_airport: arr,
            departure_time: `${date}T08:00:00Z`,
          },
        ],
      },
    ],
  } as unknown as ApiFlightOffer;
}

describe("parsePrice", () => {
  it("parses numeric strings and rejects junk", () => {
    expect(parsePrice("123.45")).toBe(123.45);
    expect(parsePrice(null)).toBeNull();
    expect(parsePrice(undefined)).toBeNull();
    expect(parsePrice("not-a-number")).toBeNull();
  });
});

describe("aggregateDailyPriceHistory with a side missing", () => {
  const day = (d: string, flight: string | null, hotel: string | null) =>
    snapshot({ created_at: `2026-12-${d}T12:00:00Z`, flight_price: flight, hotel_price: hotel });
  const totals = (history: PriceSnapshot[], bothSides = true) =>
    aggregateDailyPriceHistory(history, { bothSides }).map((p) => [p.total, p.minFlight, p.minHotel]);

  it("gives no total to a day that priced one side", () => {
    expect(totals([day("10", "13000", "2000"), day("11", null, "2000"), day("12", "13100", "2000")])).toEqual([
      [15000, 13000, 2000],
      [undefined, undefined, 2000],
      [15100, 13100, 2000],
    ]);
  });

  it("prefers the day's check that priced both, in any order", () => {
    const whole = day("10", "13000", "2000");
    const half = { ...day("10", null, "1900"), created_at: "2026-12-10T13:00:00Z" };
    expect(totals([whole, half])).toEqual([[15000, 13000, 2000]]);
    expect(totals([half, whole])).toEqual([[15000, 13000, 2000]]);
  });

  it("keeps the one side as the total when no check had both or one side is tracked", () => {
    expect(totals([day("10", null, "2000")])).toEqual([[2000, 0, 2000]]);
    expect(totals([day("10", "300", null), day("11", "300", "100")], false)[0]).toEqual([300, 300, 0]);
  });
});

describe("aggregateDailyPriceHistory", () => {
  it("returns an empty array for no history", () => {
    expect(aggregateDailyPriceHistory([])).toEqual([]);
  });

  it("collapses multiple same-day snapshots to the cheapest total", () => {
    const history = [
      snapshot({ created_at: "2026-07-15T18:00:00Z", flight_price: "300", hotel_price: "200" }),
      snapshot({ created_at: "2026-07-15T09:00:00Z", flight_price: "250", hotel_price: "180" }),
      snapshot({ created_at: "2026-07-15T12:00:00Z", flight_price: "260", hotel_price: "200" }),
    ];

    const result = aggregateDailyPriceHistory(history);

    expect(result).toHaveLength(1);
    expect(result[0].day).toBe("2026-07-15");
    expect(result[0].label).toBe("Jul 15");
    // cheapest total is 250 + 180 = 430
    expect(result[0].minFlight).toBe(250);
    expect(result[0].minHotel).toBe(180);
    expect(result[0].total).toBe(430);
  });

  it("buckets a check by the viewer's day, not the UTC day", () => {
    // Local clock parts, so this holds in any zone. Pinned to America/Los_Angeles
    // the late check is stored on the next UTC day (07:59Z Dec 14), the old bug.
    const early = new Date(2026, 11, 13, 0, 1).toISOString();
    const late = new Date(2026, 11, 13, 23, 59).toISOString();
    const result = aggregateDailyPriceHistory([
      snapshot({ created_at: late, flight_price: "300" }),
      snapshot({ created_at: early, flight_price: "320" }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ day: "2026-12-13", label: "Dec 13", total: 300 });
  });

  it("produces one chronological row per day regardless of input order", () => {
    const history = [
      snapshot({ created_at: "2026-07-17T10:00:00Z", flight_price: "200", hotel_price: "100" }),
      snapshot({ created_at: "2026-07-15T10:00:00Z", flight_price: "300", hotel_price: "150" }),
      snapshot({ created_at: "2026-07-16T10:00:00Z", flight_price: "250", hotel_price: "120" }),
    ];

    const result = aggregateDailyPriceHistory(history);

    expect(result.map((r) => r.day)).toEqual(["2026-07-15", "2026-07-16", "2026-07-17"]);
    expect(result.map((r) => r.label)).toEqual(["Jul 15", "Jul 16", "Jul 17"]);
  });

  it("drops a degraded snapshot with no priced component (no fake $0 point)", () => {
    // Both prices null = a degraded provider response (only unpriced/$0 offers).
    // It must not plot a misleading $0 point.
    const result = aggregateDailyPriceHistory([snapshot({ created_at: "2026-01-05T10:00:00Z" })]);
    expect(result).toEqual([]);
  });

  it("keeps a snapshot with only one priced component", () => {
    // Flights-only trip: hotel price absent should count as 0, not drop the day.
    const result = aggregateDailyPriceHistory([
      snapshot({ created_at: "2026-01-05T10:00:00Z", flight_price: "175" }),
    ]);
    expect(result[0]).toMatchObject({ minFlight: 175, minHotel: 0, total: 175, label: "Jan 5" });
  });

  it("does not let a degraded snapshot displace a priced one on the same day", () => {
    const result = aggregateDailyPriceHistory([
      snapshot({ created_at: "2026-01-05T09:00:00Z", flight_price: "175", hotel_price: "120" }),
      snapshot({ created_at: "2026-01-05T18:00:00Z" }), // degraded, would be $0
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ minFlight: 175, minHotel: 120, total: 295 });
  });

  it("carries the selected hotel price forward across a gap day", () => {
    const key = hotelStableKey(hotelOffer("Grand Plaza", "0"));
    const history = [
      snapshot({
        created_at: "2026-07-15T10:00:00Z",
        flight_price: "200",
        hotel_price: "150",
        hotel_offers: [hotelOffer("Grand Plaza", "150")],
      }),
      // Day 2: selected hotel not in results -> should carry 150 forward
      snapshot({
        created_at: "2026-07-16T10:00:00Z",
        flight_price: "200",
        hotel_price: "140",
        hotel_offers: [hotelOffer("Other Inn", "140")],
      }),
      snapshot({
        created_at: "2026-07-17T10:00:00Z",
        flight_price: "200",
        hotel_price: "150",
        hotel_offers: [hotelOffer("Grand Plaza", "160")],
      }),
    ];

    const result = aggregateDailyPriceHistory(history, { selectedHotelKey: key });

    expect(result.map((r) => r.selectedHotel)).toEqual([150, 150, 160]);
  });

  it("tracks a selected flight by its stable key", () => {
    const offer = flightOffer("UA", "100", "SFO", "JFK", "2026-07-15", "320");
    const key = flightStableKey(offer);
    const history = [
      snapshot({
        created_at: "2026-07-15T10:00:00Z",
        flight_price: "320",
        hotel_price: "150",
        flight_offers: [offer],
      }),
    ];

    const result = aggregateDailyPriceHistory(history, { selectedFlightKey: key });

    expect(result[0].selectedFlight).toBe(320);
  });

  it("matches the selected offer across ALL of a day's snapshots, not just the cheapest one", () => {
    // The day's cheapest-total snapshot (manual refresh, UA-only sample) is
    // missing the selected flight; an earlier snapshot the same day quoted it.
    // The selected line must show the real same-day quote, not a carried-over
    // value from the previous day.
    const selected = flightOffer("AS", "AS3361", "SFO", "RDM", "2026-08-22", "185");
    const key = flightStableKey(selected);
    const history = [
      snapshot({
        created_at: "2026-07-06T10:00:00Z",
        flight_price: "200",
        flight_offers: [flightOffer("AS", "AS3361", "SFO", "RDM", "2026-08-22", "200")],
      }),
      snapshot({
        created_at: "2026-07-07T09:00:00Z",
        flight_price: "185",
        flight_offers: [selected],
      }),
      // Cheaper-total snapshot later that day WITHOUT the selected pairing.
      snapshot({
        created_at: "2026-07-07T19:30:00Z",
        flight_price: "175",
        flight_offers: [flightOffer("UA", "UA670", "SFO", "RDM", "2026-08-22", "175")],
      }),
    ];

    const result = aggregateDailyPriceHistory(history, { selectedFlightKey: key });

    expect(result.map((r) => r.minFlight)).toEqual([200, 175]);
    expect(result.map((r) => r.selectedFlight)).toEqual([200, 185]);
  });

  it("uses the cheapest same-day quote when the selected offer appears in several snapshots", () => {
    const offer = hotelOffer("Grand Plaza", "150");
    const key = hotelStableKey(offer);
    const history = [
      snapshot({
        created_at: "2026-07-15T09:00:00Z",
        flight_price: "200",
        hotel_price: "150",
        hotel_offers: [hotelOffer("Grand Plaza", "150")],
      }),
      snapshot({
        created_at: "2026-07-15T18:00:00Z",
        flight_price: "210",
        hotel_price: "145",
        hotel_offers: [hotelOffer("Grand Plaza", "145")],
      }),
    ];

    const result = aggregateDailyPriceHistory(history, { selectedHotelKey: key });

    expect(result).toHaveLength(1);
    expect(result[0].selectedHotel).toBe(145);
  });

  it("leaves selected lines undefined when nothing is selected", () => {
    const result = aggregateDailyPriceHistory([
      snapshot({ created_at: "2026-07-15T10:00:00Z", flight_price: "100", hotel_price: "50" }),
    ]);
    expect(result[0].selectedFlight).toBeUndefined();
    expect(result[0].selectedHotel).toBeUndefined();
  });

  it("carries the plotted snapshot's provider marker onto each day point", () => {
    const result = aggregateDailyPriceHistory([
      snapshot({
        created_at: "2026-07-14T10:00:00Z",
        flight_price: "100",
        provider: "kiwi",
      }),
      snapshot({
        created_at: "2026-07-15T10:00:00Z",
        flight_price: "90",
        provider: "fast_flights",
      }),
      // Legacy snapshot predating the provider marker.
      snapshot({ created_at: "2026-07-16T10:00:00Z", flight_price: "95" }),
    ]);
    expect(result.map((p) => p.provider)).toEqual(["kiwi", "fast_flights", null]);
  });

  it("provider follows the day's cheapest snapshot when several exist", () => {
    const result = aggregateDailyPriceHistory([
      snapshot({
        created_at: "2026-07-15T09:00:00Z",
        flight_price: "120",
        provider: "skiplagged",
      }),
      snapshot({
        created_at: "2026-07-15T18:00:00Z",
        flight_price: "100",
        provider: "fast_flights",
      }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].total).toBe(100);
    expect(result[0].provider).toBe("fast_flights");
  });
});

describe("provider metadata", () => {
  it("names each known provider for the tooltip", () => {
    expect(PROVIDER_META.skiplagged.label).toBe("Skiplagged");
    expect(PROVIDER_META.kiwi.label).toBe("Kiwi");
    expect(PROVIDER_META.fast_flights.label).toBe("Fast Flights");
  });
});

describe("routeHistoryPoints", () => {
  const insights = {
    history: [
      ["2026-01-01", 300],
      ["2026-01-03", 280],
      ["2026-01-05", 260],
    ],
  } as unknown as RouteInsights;

  it("keeps only points strictly before the first tracked day", () => {
    expect(routeHistoryPoints(insights, "2026-01-03")).toEqual([
      { day: "2026-01-01", routeHistory: 300 },
    ]);
  });

  it("keeps everything when nothing is tracked yet", () => {
    expect(routeHistoryPoints(insights, null)).toHaveLength(3);
  });

  it("returns [] for null insights or empty history", () => {
    expect(routeHistoryPoints(null, "2026-01-03")).toEqual([]);
    expect(routeHistoryPoints({ history: [] } as unknown as RouteInsights, "2026-01-03")).toEqual([]);
  });
});

describe("routeBand", () => {
  it("returns the band only when both ends are present", () => {
    expect(routeBand({ typical_low: 200, typical_high: 400 } as RouteInsights)).toEqual({ low: 200, high: 400 });
    expect(routeBand({ typical_low: 200 } as RouteInsights)).toBeNull();
    expect(routeBand({ typical_high: 400 } as RouteInsights)).toBeNull();
    expect(routeBand(null)).toBeNull();
  });
});

describe("mergeRouteHistory", () => {
  it("interleaves Google days with tracked days using the axis label format", () => {
    const tracked = aggregateDailyPriceHistory([
      snapshot({ created_at: "2026-01-05T10:00:00Z", flight_price: "250", hotel_price: "100" }),
    ]);
    const merged = mergeRouteHistory(tracked, [{ day: "2026-01-02", routeHistory: 300 }]);
    expect(merged.map((r) => r.day)).toEqual(["2026-01-02", "2026-01-05"]);
    expect(merged[0].label).toBe("Jan 2");
    expect(merged[0].routeHistory).toBe(300);
    expect(merged[1].label).toBe(tracked[0].label);
  });
});

describe("availableChartViews", () => {
  it("offers all views only when both legs are tracked", () => {
    expect(availableChartViews({ trackFlights: true, trackHotels: true })).toEqual(["total", "flight", "hotel"]);
    expect(availableChartViews({ trackFlights: true, trackHotels: false })).toEqual(["flight"]);
    expect(availableChartViews({ trackFlights: false, trackHotels: true })).toEqual(["hotel"]);
  });
});

describe("fittedDomain", () => {
  it("fits to the data and band instead of starting at zero", () => {
    const rows = [
      { day: "2026-01-01", label: "Jan 1", minFlight: 400 },
      { day: "2026-01-02", label: "Jan 2", minFlight: 420 },
    ];
    const [lo, hi] = fittedDomain(rows, ["minFlight"], { low: 380, high: 500 }) ?? [0, 0];
    expect(lo).toBeGreaterThan(300);
    expect(lo).toBeLessThanOrEqual(380);
    expect(hi).toBeGreaterThanOrEqual(500);
  });

  it("returns undefined when there is nothing to fit", () => {
    expect(fittedDomain([], ["minFlight"])).toBeUndefined();
  });
});
