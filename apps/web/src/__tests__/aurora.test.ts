import { AIRLINE_NAMES, airlineLogoUrl } from "@/lib/airlines";
import {
  airlineChip,
  operatingCarriers,
  multiCarrierSubtitle,
  stopsBadge,
  layoverLabel,
} from "@/lib/aurora";
import type { ApiFlightOffer, ApiFlightSegment } from "@/lib/api";

const seg = (over: Partial<ApiFlightSegment>): ApiFlightSegment => ({
  carrier_code: "UA", flight_number: "UA508",
  departure_airport: "SFO", arrival_airport: "DEN",
  departure_time: "2025-08-22T07:05:00", arrival_time: "2025-08-22T10:30:00",
  duration_minutes: 205, ...over,
});

const nonstop: ApiFlightOffer = {
  id: "as1", airline_code: "AS", price: "177", stops: 0, round_trip_total: false,
  itineraries: [{ direction: "outbound", stops: 0, segments: [seg({ carrier_code: "AS", flight_number: "AS1", arrival_airport: "RDM" })] }],
};
const oneStopMulti: ApiFlightOffer = {
  id: "ua1", airline_code: "UA", price: "154", stops: 1, round_trip_total: false,
  itineraries: [{ direction: "outbound", stops: 1, segments: [
    seg({ carrier_code: "UA", flight_number: "UA508", arrival_airport: "DEN", arrival_time: "2025-08-22T10:30:00" }),
    seg({ carrier_code: "AS", flight_number: "AS2201", departure_airport: "DEN", arrival_airport: "RDM", departure_time: "2025-08-22T11:40:00" }),
  ] }],
};

describe("airlineChip", () => {
  it("uses the carrier code as the monogram", () => {
    expect(airlineChip("AS")).toEqual({ initials: "AS" });
    expect(airlineChip("b6")).toEqual({ initials: "B6" });
    expect(airlineChip("F")).toEqual({ initials: "FF" });
    expect(airlineChip(null).initials).toBe("--");
  });
});

describe("airlineLogoUrl", () => {
  it("asks Logo.dev for the airline's logo by its website, and for an error when there is none", () => {
    const url = new URL(airlineLogoUrl(" ua ") ?? "");
    expect(url.origin + url.pathname).toBe("https://img.logo.dev/united.com");
    expect(url.searchParams.get("fallback")).toBe("404");
    expect(url.searchParams.get("redirect")).toBe("404");
    // Logo.dev's public key. The secret one starts with sk_.
    expect(url.searchParams.get("token")).toMatch(/^pk_/);
  });
  it("covers every airline we can name but AirAsia and Spirit", () => {
    expect(Object.keys(AIRLINE_NAMES).filter((code) => !airlineLogoUrl(code))).toEqual(["NK", "AK"]);
  });
  it("returns null for an airline we don't know", () => {
    expect(airlineLogoUrl("ZZ")).toBeNull();
    expect(airlineLogoUrl("")).toBeNull();
    expect(airlineLogoUrl(null)).toBeNull();
    expect(airlineLogoUrl(undefined)).toBeNull();
  });
});

describe("operatingCarriers + multiCarrierSubtitle", () => {
  it("single carrier → no subtitle", () => {
    expect(operatingCarriers(nonstop)).toEqual(["Alaska"]);
    expect(multiCarrierSubtitle(nonstop)).toBeNull();
  });
  it("two carriers → 'Operated by United & Alaska'", () => {
    expect(operatingCarriers(oneStopMulti)).toEqual(["United", "Alaska"]);
    expect(multiCarrierSubtitle(oneStopMulti)).toBe("Operated by United & Alaska");
  });
});

describe("stopsBadge", () => {
  it("non-stop → success NON-STOP", () => {
    expect(stopsBadge(nonstop)).toEqual({ label: "NON-STOP", tone: "success" });
  });
  it("one stop → warning with via airport", () => {
    expect(stopsBadge(oneStopMulti)).toEqual({ label: "1 STOP · DEN", tone: "warning" });
  });
  it("nonstop out with a connecting return is not NON-STOP; via names the return's connection", () => {
    // The API's `stops` is the worst leg, so it's 2 here even though outbound is nonstop.
    const connectingReturn: ApiFlightOffer = {
      ...nonstop, stops: 2,
      itineraries: [
        ...(nonstop.itineraries ?? []),
        { direction: "return", stops: 2, segments: [
          seg({ departure_airport: "KOA", arrival_airport: "HNL" }),
          seg({ departure_airport: "HNL", arrival_airport: "LIH" }),
          seg({ departure_airport: "LIH", arrival_airport: "SFO" }),
        ] },
      ],
    };
    expect(stopsBadge(connectingReturn)).toEqual({ label: "2 STOPS · HNL", tone: "warning" });
  });
  it("via names the leg with the most stops, outbound winning a tie", () => {
    const out = (via: string) => ({ direction: "outbound", stops: 1, segments: [
      seg({ arrival_airport: via }), seg({ departure_airport: via, arrival_airport: "KOA" }),
    ] });
    const back = (stops: number) => ({ direction: "return", stops, segments: [
      seg({ arrival_airport: "HNL" }), seg({ arrival_airport: "LIH" }), seg({ arrival_airport: "SFO" }),
    ].slice(0, stops + 1) });
    expect(stopsBadge({ ...nonstop, stops: 2, itineraries: [out("SEA"), back(2)] }).label).toBe("2 STOPS · HNL");
    expect(stopsBadge({ ...nonstop, stops: 1, itineraries: [out("SEA"), back(1)] }).label).toBe("1 STOP · SEA");
  });
  it("round-trip price with no itemized return: only the outbound is known nonstop", () => {
    expect(stopsBadge({ ...nonstop, round_trip_total: true })).toEqual({ label: "NON-STOP OUT", tone: "success" });
  });
});

describe("layoverLabel", () => {
  it("formats the layover with city + code", () => {
    const segments = oneStopMulti.itineraries?.[0]?.segments ?? [];
    const [a, b] = segments;
    expect(layoverLabel(a, b)).toBe("1h 10m layover in Denver (DEN)");
  });
  it("returns null when times are missing", () => {
    expect(layoverLabel({ ...seg({}), arrival_time: null }, seg({}))).toBeNull();
  });
});
