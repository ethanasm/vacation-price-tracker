import type { PriceSnapshot } from "../../lib/api";
import { offerSnapshot } from "../../lib/offer-snapshot";

const BOTH = { trackFlights: true, trackHotels: true };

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
    const newest = snap("new", "2026-07-02T12:00:00Z", { flights: true, hotels: true });
    const older = snap("old", "2026-07-01T12:00:00Z", { flights: true, hotels: true });
    expect(offerSnapshot([newest, older], BOTH)?.id).toBe("new");
  });

  it("skips a newest check that missed the hotel and reads both sides from the older complete one", () => {
    const flightOnly = snap("new", "2026-07-02T12:00:00Z", { flights: true });
    const complete = snap("old", "2026-07-01T12:00:00Z", { flights: true, hotels: true });
    expect(offerSnapshot([flightOnly, complete], BOTH)?.id).toBe("old");
  });

  it("skips a newest check that missed the flight", () => {
    const hotelOnly = snap("new", "2026-07-02T12:00:00Z", { hotels: true });
    const complete = snap("old", "2026-07-01T12:00:00Z", { flights: true, hotels: true });
    expect(offerSnapshot([hotelOnly, complete], BOTH)?.id).toBe("old");
  });

  it("does not require offers for an untracked side", () => {
    const flightOnly = snap("new", "2026-07-02T12:00:00Z", { flights: true });
    const complete = snap("old", "2026-07-01T12:00:00Z", { flights: true, hotels: true });
    expect(offerSnapshot([flightOnly, complete], { trackFlights: true, trackHotels: false })?.id).toBe("new");
    const hotelOnly = snap("new", "2026-07-02T12:00:00Z", { hotels: true });
    expect(offerSnapshot([hotelOnly, complete], { trackFlights: false, trackHotels: true })?.id).toBe("new");
  });

  it("falls back to the newest check when none found every tracked side", () => {
    const newest = snap("new", "2026-07-02T12:00:00Z", { flights: true });
    const older = snap("old", "2026-07-01T12:00:00Z", { hotels: true });
    expect(offerSnapshot([older, newest], BOTH)?.id).toBe("new");
  });

  it("orders by created_at rather than array position", () => {
    const complete = snap("new", "2026-07-02T12:00:00Z", { flights: true, hotels: true });
    const older = snap("old", "2026-07-01T12:00:00Z", { flights: true, hotels: true });
    expect(offerSnapshot([older, complete], BOTH)?.id).toBe("new");
  });

  it("treats null offer lists as missing", () => {
    const nulls = { id: "new", created_at: "2026-07-02T12:00:00Z", flight_offers: null, hotel_offers: null } as unknown as PriceSnapshot;
    const complete = snap("old", "2026-07-01T12:00:00Z", { flights: true, hotels: true });
    expect(offerSnapshot([nulls, complete], BOTH)?.id).toBe("old");
  });
});
