import type { ApiHotelOffer, PriceSnapshot, TripDetail } from "../../lib/api";
import { cheapestHotel, hasHotelStay, hotelCheckNote, missingHotelNote, pairLead, trackedHotel, withHotelPick } from "../../lib/hotel-pick";

const hotel = (name: string, price: string | null): ApiHotelOffer =>
  ({ id: name, name, price, stable_key: `h1:${name}` }) as unknown as ApiHotelOffer;
const RITZ = hotel("ritz", "200");
const KAMA = hotel("kama", "250");
const KAMA_PICK = { key: "h1:kama", name: "Kama" };

const check = (hotels: ApiHotelOffer[], hotel_price: string | null = "200"): PriceSnapshot =>
  ({ id: "s", flight_price: "300", hotel_price, total_price: "500", hotel_offers: hotels }) as unknown as PriceSnapshot;

describe("trackedHotel", () => {
  it("is the cheapest priced hotel until one is picked", () => {
    expect(trackedHotel([hotel("x", null), KAMA, RITZ], null)).toBe(RITZ);
    expect(cheapestHotel([])).toBeNull();
  });

  it("is the pick, or null when the check does not list it", () => {
    expect(trackedHotel([RITZ, KAMA], KAMA_PICK)).toBe(KAMA);
    expect(trackedHotel([RITZ], KAMA_PICK)).toBeNull();
  });
});

describe("withHotelPick", () => {
  const detail = { trip: { id: "t" } as unknown as TripDetail, price_history: [check([RITZ, KAMA]), check([RITZ])] };

  it("prices every check by the pick, and one without it has no total", () => {
    const next = withHotelPick(detail, KAMA_PICK);
    expect(next.trip.picked_hotel).toEqual(KAMA_PICK);
    expect(next.price_history.map((s) => [s.hotel_price, s.total_price])).toEqual([
      ["250", "550"],
      [null, null],
    ]);
  });

  it("goes back to the cheapest when the pick is cleared", () => {
    const next = withHotelPick(withHotelPick(detail, KAMA_PICK), null);
    expect(next.trip.picked_hotel).toBeNull();
    expect(next.price_history.map((s) => s.total_price)).toEqual(["500", "500"]);
  });

  it("leaves a check that lists no hotels as it is", () => {
    const other = check([], "90");
    expect(withHotelPick({ ...detail, price_history: [other] }, KAMA_PICK).price_history[0]).toBe(other);
  });
});

test("missingHotelNote names the pick the last check did not list", () => {
  expect(missingHotelNote([RITZ], KAMA_PICK)).toBe("Kama wasn't in the last check, so there's no total for it.");
  expect(missingHotelNote([RITZ], { key: "h1:kama", name: "" })).toMatch(/^Your hotel wasn't/);
  expect(missingHotelNote([KAMA], KAMA_PICK)).toBeNull();
  expect(missingHotelNote([], null)).toBeNull();
});

test.each([
  [{ flights: true, hotel: true }, "Your pick, flights and hotel"],
  [{ flights: false, hotel: false }, "Cheapest right now, flights and hotel"],
  [{ flights: true, hotel: false }, "Your flights, cheapest hotel"],
  [{ flights: false, hotel: true }, "Cheapest flights, your hotel"],
  [{ flights: true, hotel: null }, "Your pick, flights"],
  [{ flights: null, hotel: false }, "Cheapest right now, hotel"],
])("pairLead(%j)", (picked, expected) => {
  expect(pairLead(picked)).toBe(expected);
});

test("hotelCheckNote says a changed hotel search is being checked, or waits for the next check", () => {
  expect(hotelCheckNote("checking")).toBe("Checking hotel prices for your changes.");
  expect(hotelCheckNote("waiting")).toBe("No hotel price for your changes yet. The next check will add it.");
  expect(hotelCheckNote(null)).toBeNull();
});

test("hasHotelStay needs a check-out or a flight home", () => {
  expect(hasHotelStay({ return_date: "2027-07-13", hotel_prefs: { check_out: null } })).toBe(true);
  expect(hasHotelStay({ return_date: null, hotel_prefs: { check_out: "2027-07-13" } })).toBe(true);
  expect(hasHotelStay({ return_date: null, hotel_prefs: { check_out: null } })).toBe(false);
});
