import type { PriceSnapshot } from "../../lib/api";
import { OFFER_SNAPSHOT_MAX_AGE_MS, offerSnapshot, trackedSides, tripOffers } from "../../lib/offer-snapshot";

const BOTH = { trackFlights: true, trackHotels: true };
const NEWEST = "2026-07-02T12:00:00Z";
const OLDER = "2026-07-01T12:00:00Z";

function snap(id: string, createdAt: string, sides: { flights?: boolean; hotels?: boolean }): PriceSnapshot {
  return {
    id,
    created_at: createdAt,
    flight_offers: sides.flights ? [{ id: `${id}-f`, price: "100" }] : [],
    hotel_offers: sides.hotels ? [{ id: `${id}-h`, name: "Hotel", price: "200" }] : [],
  } as unknown as PriceSnapshot;
}

describe("offerSnapshot", () => {
  it("is undefined with no history", () => {
    expect(offerSnapshot([], BOTH)).toBeUndefined();
  });

  it("reads the newest check when it found every tracked side", () => {
    const newest = snap("new", NEWEST, { flights: true, hotels: true });
    const older = snap("old", OLDER, { flights: true, hotels: true });
    expect(offerSnapshot([newest, older], BOTH)?.id).toBe("new");
  });

  it("skips a newest check that missed the hotel and reads both sides from the older complete one", () => {
    const flightOnly = snap("new", NEWEST, { flights: true });
    const complete = snap("old", OLDER, { flights: true, hotels: true });
    expect(offerSnapshot([flightOnly, complete], BOTH)?.id).toBe("old");
  });

  it("skips a newest check that missed the flight", () => {
    const hotelOnly = snap("new", NEWEST, { hotels: true });
    const complete = snap("old", OLDER, { flights: true, hotels: true });
    expect(offerSnapshot([hotelOnly, complete], BOTH)?.id).toBe("old");
  });

  it("does not require offers for an untracked side", () => {
    const flightOnly = snap("new", NEWEST, { flights: true });
    const complete = snap("old", OLDER, { flights: true, hotels: true });
    expect(offerSnapshot([flightOnly, complete], { trackFlights: true, trackHotels: false })?.id).toBe("new");
    const hotelOnly = snap("new", NEWEST, { hotels: true });
    expect(offerSnapshot([hotelOnly, complete], { trackFlights: false, trackHotels: true })?.id).toBe("new");
  });

  it("falls back to the newest check when none found every tracked side", () => {
    const newest = snap("new", NEWEST, { flights: true });
    const older = snap("old", OLDER, { hotels: true });
    expect(offerSnapshot([older, newest], BOTH)?.id).toBe("new");
  });

  it("reaches back to a complete check exactly at the age limit", () => {
    const newest = snap("new", NEWEST, { flights: true });
    const atLimit = snap("old", new Date(Date.parse(NEWEST) - OFFER_SNAPSHOT_MAX_AGE_MS).toISOString(), {
      flights: true,
      hotels: true,
    });
    expect(offerSnapshot([newest, atLimit], BOTH)?.id).toBe("old");
  });

  it("falls back to the newest check when the only complete one is past the age limit", () => {
    const newest = snap("new", NEWEST, { flights: true });
    const tooOld = snap("old", new Date(Date.parse(NEWEST) - OFFER_SNAPSHOT_MAX_AGE_MS - 1000).toISOString(), {
      flights: true,
      hotels: true,
    });
    expect(offerSnapshot([newest, tooOld], BOTH)?.id).toBe("new");
  });

  it("orders by created_at rather than array position", () => {
    const complete = snap("new", NEWEST, { flights: true, hotels: true });
    const older = snap("old", OLDER, { flights: true, hotels: true });
    expect(offerSnapshot([older, complete], BOTH)?.id).toBe("new");
  });

  it("orders by time, not string, when only one timestamp has fractional seconds", () => {
    // As strings "…12:00:00.500Z" sorts before "…12:00:00Z"; as times it is later.
    const later = snap("later", "2026-07-02T12:00:00.500Z", { flights: true, hotels: true });
    const earlier = snap("earlier", "2026-07-02T12:00:00Z", { flights: true, hotels: true });
    expect(offerSnapshot([earlier, later], BOTH)?.id).toBe("later");
  });

  it("treats null offer lists as missing", () => {
    const nulls = { id: "new", created_at: NEWEST, flight_offers: null, hotel_offers: null } as unknown as PriceSnapshot;
    const complete = snap("old", OLDER, { flights: true, hotels: true });
    expect(offerSnapshot([nulls, complete], BOTH)?.id).toBe("old");
  });
});

describe("trackedSides", () => {
  it("tracks flights unless turned off, and hotels only with hotel prefs", () => {
    expect(trackedSides({ hotel_prefs: { rooms: 1 } })).toEqual(BOTH);
    expect(trackedSides({ track_flights: false, hotel_prefs: { rooms: 1 } })).toEqual({
      trackFlights: false,
      trackHotels: true,
    });
    expect(trackedSides({ hotel_prefs: null })).toEqual({ trackFlights: true, trackHotels: false });
    expect(trackedSides({ hotel_prefs: { rooms: 1 }, track_hotels: false })).toEqual({
      trackFlights: true,
      trackHotels: false,
    });
  });

  it("counts a bought side as untracked even while its stored flag is still on", () => {
    expect(
      trackedSides({ track_flights: true, hotel_prefs: { rooms: 1 }, purchases: [{ kind: "flight" }] }),
    ).toEqual({ trackFlights: false, trackHotels: true });
    expect(trackedSides({ hotel_prefs: { rooms: 1 }, purchases: [{ kind: "hotel" }] })).toEqual({
      trackFlights: true,
      trackHotels: false,
    });
  });

  it("treats a missing trip as flights only", () => {
    expect(trackedSides(null)).toEqual({ trackFlights: true, trackHotels: false });
    expect(trackedSides(undefined)).toEqual({ trackFlights: true, trackHotels: false });
  });
});

describe("tripOffers", () => {
  it("lists both sides from one offer check", () => {
    const flightOnly = snap("new", NEWEST, { flights: true });
    const complete = snap("old", OLDER, { flights: true, hotels: true });
    const offers = tripOffers([flightOnly, complete], { hotel_prefs: { rooms: 1 } });
    expect(offers.flights.map((f) => f.id)).toEqual(["old-f"]);
    expect(offers.hotels.map((h) => h.id)).toEqual(["old-h"]);
  });

  it("uses the newest check for a trip that tracks flights only", () => {
    const flightOnly = snap("new", NEWEST, { flights: true });
    const complete = snap("old", OLDER, { flights: true, hotels: true });
    const offers = tripOffers([flightOnly, complete], { hotel_prefs: null });
    expect(offers.flights.map((f) => f.id)).toEqual(["new-f"]);
    expect(offers.hotels).toEqual([]);
  });

  it("is empty with no history", () => {
    expect(tripOffers([], null)).toEqual({ flights: [], hotels: [] });
  });
});
