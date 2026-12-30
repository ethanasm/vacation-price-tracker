import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  ["sydney", ["SYD"]],
  ["manchester", ["MAN", "MHT"]],
  ["athens", ["ATH"]],
  ["florence", ["FLR"]],
  ["naples", ["NAP"]],
  ["bucharest", ["OTP"]],
  ["dallas", ["DFW", "DAL"]],
  ["hobart", ["HBA"]],
  ["san jose", ["SJC", "SJO"]],
  ["mexico city", ["MEX"]],
  ["nagoya", ["NGO"]],
  ["tromso", ["TOS"]],
  ["wroclaw", ["WRO"]],
  ["michigan", ["DTW"]],
  ["virginia", ["IAD", "DCA"]],
  ["ohio", ["CMH", "CLE"]],
  ["usa", ["ATL"]],
  ["russia", ["SVO", "LED"]],
  ["London, United Kingdom", ["LHR", "LGW"]],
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

describe("the iOS copy", () => {
  // The two apps share no package, so each has its own file. Only quotes, imports and header comments differ.
  const read = (path: string) => {
    const text = readFileSync(join(__dirname, "../../..", path), "utf8");
    return text
      .replace(/^\/\*\*[\s\S]*?\*\/\n/, "")
      .replace(/^import .*$/gm, "")
      .replace(/['"]/g, "'")
      .trim();
  };

  it.each([
    ["web/src/lib/ai-sharing.ts", "mobile/lib/ai-sharing.ts"],
    ["web/src/data/places.ts", "mobile/lib/places-data.ts"],
    ["web/src/lib/airport-search.ts", "mobile/lib/locations.ts"],
    ["web/src/lib/airlines.ts", "mobile/lib/airlines.ts"],
    ["web/src/lib/trip-filters.ts", "mobile/lib/trip-filters.ts"],
    ["web/src/lib/first-check.ts", "mobile/lib/first-check.ts"],
  ])("%s says the same as %s", (web, mobile) => {
    expect(read(web)).toBe(read(mobile));
  });
});
