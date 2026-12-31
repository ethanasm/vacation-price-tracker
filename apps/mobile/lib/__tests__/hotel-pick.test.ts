import { describe, it, test } from "node:test";
import assert from "node:assert/strict";
import type { components } from "../api/types";
import type { HotelOffer, PriceSnapshot } from "../aurora";
import { cheapestHotel, hasHotelStay, hotelCheckNote, missingHotelNote, pairLead, trackedHotel, withHotelPick } from "../hotel-pick";

type TripDetail = components["schemas"]["TripDetail"];

const hotel = (name: string, price: string | null): HotelOffer =>
  ({ id: name, name, price, stable_key: `h1:${name}` }) as unknown as HotelOffer;
const RITZ = hotel("ritz", "200");
const KAMA = hotel("kama", "250");
const KAMA_PICK = { key: "h1:kama", name: "Kama" };

const check = (hotels: HotelOffer[], hotel_price: string | null = "200"): PriceSnapshot =>
  ({ id: "s", flight_price: "300", hotel_price, total_price: "500", hotel_offers: hotels }) as unknown as PriceSnapshot;

describe("trackedHotel", () => {
  it("is the cheapest priced hotel until one is picked", () => {
    assert.equal(trackedHotel([hotel("x", null), KAMA, RITZ], null), RITZ);
    assert.equal(cheapestHotel([]), null);
  });

  it("is the pick, or null when the check does not list it", () => {
    assert.equal(trackedHotel([RITZ, KAMA], KAMA_PICK), KAMA);
    assert.equal(trackedHotel([RITZ], KAMA_PICK), null);
  });
});

describe("withHotelPick", () => {
  const detail = { trip: { id: "t" } as unknown as TripDetail, price_history: [check([RITZ, KAMA]), check([RITZ])] };

  it("prices every check by the pick, and one without it has no total", () => {
    const next = withHotelPick(detail, KAMA_PICK);
    assert.deepEqual(next.trip.picked_hotel, KAMA_PICK);
    assert.deepEqual(next.price_history.map((s) => [s.hotel_price, s.total_price]), [
      ["250", "550"],
      [null, null],
    ]);
  });

  it("goes back to the cheapest when the pick is cleared", () => {
    const next = withHotelPick(withHotelPick(detail, KAMA_PICK), null);
    assert.equal(next.trip.picked_hotel, null);
    assert.deepEqual(next.price_history.map((s) => s.total_price), ["500", "500"]);
  });

  it("leaves a check that lists no hotels as it is", () => {
    const other = check([], "90");
    assert.equal(withHotelPick({ ...detail, price_history: [other] }, KAMA_PICK).price_history[0], other);
  });
});

test("missingHotelNote names the pick the last check did not list", () => {
  assert.equal(missingHotelNote([RITZ], KAMA_PICK), "Kama wasn't in the last check, so there's no total for it.");
  assert.match(missingHotelNote([RITZ], { key: "h1:kama", name: "" }) ?? '', /^Your hotel wasn't/);
  assert.equal(missingHotelNote([KAMA], KAMA_PICK), null);
  assert.equal(missingHotelNote([], null), null);
});

for (const [picked, expected] of [
  [{ flights: true, hotel: true }, "Your pick, flights and hotel"],
  [{ flights: false, hotel: false }, "Cheapest right now, flights and hotel"],
  [{ flights: true, hotel: false }, "Your flights, cheapest hotel"],
  [{ flights: false, hotel: true }, "Cheapest flights, your hotel"],
  [{ flights: true, hotel: null }, "Your pick, flights"],
  [{ flights: null, hotel: false }, "Cheapest right now, hotel"],
] as const) {
  test(`pairLead: ${expected}`, () => {
    assert.equal(pairLead(picked), expected);
  });
}

test("hotelCheckNote says a changed hotel search is being checked, or waits for the next check", () => {
  assert.equal(hotelCheckNote("checking"), "Checking hotel prices for your changes.");
  assert.equal(hotelCheckNote("waiting"), "No hotel price for your changes yet. The next check will add it.");
  assert.equal(hotelCheckNote(null), null);
});

test("hasHotelStay needs a check-out or a flight home", () => {
  assert.equal(hasHotelStay({ return_date: "2027-07-13", hotel_prefs: { check_out: null } }), true);
  assert.equal(hasHotelStay({ return_date: null, hotel_prefs: { check_out: "2027-07-13" } }), true);
  assert.equal(hasHotelStay({ return_date: null, hotel_prefs: { check_out: null } }), false);
});
