import {
  hotelOccupancy,
  nightsBetween,
  pickTripDate,
  placeForAirport,
  suggestTripName,
} from "../lib/trip-suggestions";

const may = (day: number) => new Date(2027, 4, day);
const MAX = new Date(2028, 3, 24);

describe("trip suggestions", () => {
  it("finds the city an airport serves", () => {
    expect(placeForAirport(" ogg ")).toBe("Kahului");
    expect(placeForAirport("ZZZ")).toBeUndefined();
    expect(placeForAirport("")).toBeUndefined();
  });

  it("names a trip from its place and dates", () => {
    expect(suggestTripName("Maui", undefined, undefined)).toBe("Maui");
    expect(suggestTripName("Maui", may(20), undefined)).toBe("Maui · May 20");
    expect(suggestTripName("Maui", may(20), may(27))).toBe("Maui · May 20–27");
    expect(suggestTripName("Maui", may(28), new Date(2027, 5, 3))).toBe("Maui · May 28 – Jun 3");
    expect(suggestTripName("x".repeat(200), may(20), undefined)).toHaveLength(100);
  });

  it.each([
    [1, 1, 1],
    [2, 1, 2],
    [4, 1, 4],
    [5, 2, 3],
    [9, 3, 3],
    [Number.NaN, 1, 1],
  ])("puts %s adults in %s rooms of %s", (adults, rooms, adultsPerRoom) => {
    expect(hotelOccupancy(adults)).toEqual({ rooms, adultsPerRoom });
  });

  it("counts nights", () => {
    expect(nightsBetween(may(10), may(17))).toBe(7);
    expect(nightsBetween(may(10), may(10))).toBeUndefined();
    expect(nightsBetween(undefined, may(10))).toBeUndefined();
  });

  it("drops a return that would land past the last bookable day", () => {
    const picked = pickTripDate("depart", new Date(2028, 3, 23), { depart: may(10), returns: may(17) }, MAX);
    expect(picked).toEqual({ depart: new Date(2028, 3, 23), returns: undefined, next: "return" });
  });

  it("keeps a return that is still after the new departure", () => {
    expect(pickTripDate("depart", may(12), { depart: may(10), returns: may(17) }, MAX)).toEqual({
      depart: may(12),
      returns: may(17),
      next: "return",
    });
  });
});
