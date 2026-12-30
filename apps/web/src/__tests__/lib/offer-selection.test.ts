import type { PriceSnapshot } from "../../lib/api";
import { EMPTY_SELECTION, carrySelection, cheapestFlightKey } from "../../lib/offer-selection";
import { flightStableKey, hotelStableKey } from "../../lib/price-history";

function flight(id: string, price: string, flightNumber: string) {
  return {
    id,
    price,
    itineraries: [
      {
        direction: "outbound",
        segments: [
          {
            carrier_code: flightNumber.slice(0, 2),
            flight_number: flightNumber,
            departure_airport: "SFO",
            arrival_airport: "RDM",
            departure_time: "2026-08-22T07:00:00",
          },
        ],
      },
    ],
  };
}

const AS = flight("as", "177", "AS1");
const UA = flight("ua", "142", "UA508");
const DL = flight("dl", "160", "DL77");
const RIVER = { id: "river", name: "Riverhouse", price: "612" };
const EVIVA = { id: "eviva", name: "Eviva", price: "538" };

const key = {
  as: flightStableKey(AS as never),
  ua: flightStableKey(UA as never),
  dl: flightStableKey(DL as never),
  river: hotelStableKey(RIVER as never),
  eviva: hotelStableKey(EVIVA as never),
};

function snap(flights: unknown[], hotels: unknown[]): PriceSnapshot {
  return { id: "s", created_at: "2026-08-01T00:00:00Z", flight_offers: flights, hotel_offers: hotels } as unknown as PriceSnapshot;
}

describe("cheapestFlightKey", () => {
  it("is null without a snapshot or flights", () => {
    expect(cheapestFlightKey(undefined)).toBeNull();
    expect(cheapestFlightKey(snap([], []))).toBeNull();
  });

  it("is the cheapest flight, an unpriced one counting as the most expensive", () => {
    const unpriced = { ...flight("x", "", "XX1"), price: null };
    expect(cheapestFlightKey(snap([unpriced, AS, UA, DL], []))).toBe(key.ua);
    expect(cheapestFlightKey(snap([unpriced, AS], []))).toBe(key.as);
  });
});

describe("carrySelection", () => {
  it("selects the cheapest flight on first load, with nothing expanded", () => {
    expect(carrySelection(EMPTY_SELECTION, snap([AS, UA], [RIVER, EVIVA]))).toEqual({
      selectedFlightId: key.ua,
      expandedFlightId: null,
      expandedHotelId: null,
    });
  });

  it("keeps a picked flight that is still listed", () => {
    const prev = { selectedFlightId: key.as, expandedFlightId: key.as, expandedHotelId: null };
    expect(carrySelection(prev, snap([AS, UA, DL], [RIVER, EVIVA]))).toEqual(prev);
  });

  it("keeps the picked flight and closes the open row of a removed hotel", () => {
    const prev = { selectedFlightId: key.as, expandedFlightId: null, expandedHotelId: key.river };
    expect(carrySelection(prev, snap([AS, UA, DL], [EVIVA]))).toEqual({
      selectedFlightId: key.as,
      expandedFlightId: null,
      expandedHotelId: null,
    });
  });

  it("moves to the next cheapest flight when the picked flight was removed", () => {
    const prev = { selectedFlightId: key.ua, expandedFlightId: key.ua, expandedHotelId: null };
    expect(carrySelection(prev, snap([AS, DL], [RIVER, EVIVA]))).toEqual({
      selectedFlightId: key.dl,
      expandedFlightId: null,
      expandedHotelId: null,
    });
  });

  it("clears a side whose offers are all gone", () => {
    const prev = { selectedFlightId: key.ua, expandedFlightId: null, expandedHotelId: null };
    expect(carrySelection(prev, snap([], []))).toEqual(EMPTY_SELECTION);
    expect(carrySelection(prev, undefined)).toEqual(EMPTY_SELECTION);
  });
});
