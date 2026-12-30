import { airports } from "../data/airports";
import { BUSIEST_AIRPORTS, COUNTRY_NAMES, PLACES } from "../data/places";
import { findAirportByCode, searchAirports } from "../lib/airport-search";

const FIRST: [string, string[]][] = [
  ["Hawaii", ["HNL", "OGG", "KOA", "LIH"]],
  ["maui", ["OGG"]],
  ["NYC", ["JFK", "EWR", "LGA"]],
  ["new york", ["JFK", "LGA", "EWR"]],
  ["london", ["LHR", "LGW"]],
  ["san", ["SAN", "SFO"]],
  ["japan", ["HND", "NRT"]],
  ["zurich", ["ZRH"]],
  ["St. Lucia", ["UVF", "SLU"]],
  ["portland", ["PDX", "PWM"]],
  ["uk", ["LHR"]],
  ["og", ["OGG"]],
];

describe("searchAirports", () => {
  it.each(FIRST)("%s starts with its best airports", (query, codes) => {
    expect(searchAirports(query).slice(0, codes.length).map((r) => r.code)).toEqual(codes);
  });

  it("names the country, and finds nothing for one letter or a word no airport has", () => {
    expect(searchAirports("MUC")[0].country).toBe("Germany");
    expect(searchAirports("m")).toEqual([]);
    expect(searchAirports("zzzz")).toEqual([]);
  });

  it("lists only airports it has, and names every country", () => {
    const known = new Set(airports.map((a) => a.code));
    const listed = [...BUSIEST_AIRPORTS, ...PLACES.flatMap((p) => p.airports)];
    expect(listed.filter((code) => !known.has(code))).toEqual([]);
    expect(airports.filter((a) => !COUNTRY_NAMES[a.country])).toEqual([]);
  });
});

describe("findAirportByCode", () => {
  it("finds a full code in any case, and nothing else", () => {
    expect(findAirportByCode(" muc ")?.city).toBe("Munich");
    expect(findAirportByCode("MU")).toBeNull();
    expect(findAirportByCode("ZZZ")).toBeNull();
  });
});
