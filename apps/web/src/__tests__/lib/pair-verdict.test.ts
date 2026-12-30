import type { ApiFlightOffer, ApiHotelOffer, PriceSnapshot, RouteInsights } from "../../lib/api";
import { latestRouteInsights, pairLabels, pairTrend } from "../../lib/pair-verdict";
import { flightStableKey } from "../../lib/price-history";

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

const both = () => ({
  selectedFlightKey: FLIGHT_KEY,
  trackFlights: true,
  trackHotels: true,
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

describe("flight basis key", () => {
  const keyed = (n: number, key: string | null, flight: number, hotel = 500) =>
    snap(dayIso(n), null, hotel, { flight_price: String(flight), flight_basis_key: key } as Partial<PriceSnapshot>);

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
