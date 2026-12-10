import type { ApiFlightOffer, ApiHotelOffer, PriceSnapshot, RouteInsights } from "../../lib/api";
import {
  computePairVerdict,
  latestRouteInsights,
  routeLevelWord,
  type VerdictInput,
} from "../../lib/pair-verdict";
import { flightStableKey, hotelStableKey } from "../../lib/price-history";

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
const HOTEL_KEY = hotelStableKey(hotelOffer(0));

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
    hotel_price: null,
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
  selectedHotelKey: HOTEL_KEY,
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
  ];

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

  it("uses the cheaper of two same-day snapshots and counts the day once", () => {
    const history = [snap(dayIso(1, 9), 200, 100), snap(dayIso(1, 18), 180, 100)];
    const v = computePairVerdict(history, both());
    expect(v.countedDays).toBe(1);
    expect(v.current).toBe(280);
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
    const v = computePairVerdict(pairDays([1, 2, 3, 4, 5]), { ...both(), selectedHotelKey: null });
    expect(v).toMatchObject({ state: "learning", countedDays: 0, current: null, firstDay: null });
  });

  it("flags stale after 36h", () => {
    const history = pairDays([1400, 1380]);
    const newest = Date.parse(dayIso(2));
    expect(computePairVerdict(history, both(new Date(newest + 37 * HOUR))).stale).toBe(true);
    const fresh = computePairVerdict(history, both(new Date(newest + 35 * HOUR)));
    expect(fresh.stale).toBe(false);
    expect(fresh.lastCheckedAt).toBe(dayIso(2));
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

  it("returns null for empty history", () => {
    expect(latestRouteInsights([])).toBeNull();
  });
});

describe("routeLevelWord", () => {
  it.each([
    [1, "low"],
    [3, "typical"],
    [2, null],
    [null, null],
    [undefined, null],
  ])("code %s -> %s", (code, word) => {
    expect(routeLevelWord({ price_level_code: code } as RouteInsights)).toBe(word);
  });
});
