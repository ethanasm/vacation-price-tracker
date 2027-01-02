import { readFileSync } from "node:fs";
import { join } from "node:path";
import { searchAirports } from "../../lib/airport-search";
import { emptyTrip, tripPayload, tripProblem } from "../../lib/new-trip";
import {
  arrived,
  formFromRoute,
  PINPOINTS_URL,
  previewOf,
  readRoute,
  readWaiting,
  routeQuery,
  stillWaiting,
  WAIT_MS,
} from "../../lib/pinpoints";
import { placeForAirport } from "../../lib/trip-suggestions";

// Read, not imported: the website's image is built without apps/api, and its build checks the types of tests too.
const contract: { links: { query: string; draft: object }[] } = JSON.parse(
  readFileSync(join(__dirname, "../../../../api/tests/fixtures/pinpoints/contract.json"), "utf8"),
);
const TODAY = "2027-01-02";
const read = (query: string) => readRoute(new URLSearchParams(query), placeForAirport);
const route = (query: string) => {
  const found = read(`from=pinpoints&${query}`);
  if (!found) throw new Error("no route");
  return found;
};
const say = (query: string, today = TODAY) => previewOf(route(query), today, placeForAirport, () => "United");
const fill = (query: string, today = TODAY) => formFromRoute(route(query), today, placeForAirport);

it("keeps Western Sydney distinct from SYD in a Pinpoints link and typeahead", () => {
  const trip = fill("origin=AKL&dest=WSI&nonstop=1");
  expect(trip.destination).toBe("WSI");
  expect(searchAirports("WSI")[0]?.code).toBe("WSI");
});

it("reads every link Pinpoints agreed to send, and writes it again", () => {
  for (const { query, draft } of contract.links) {
    expect(read(query)).toEqual(draft);
    expect(read(routeQuery(draft as never))).toEqual(draft);
  }
});

it("finds no route in our own links, in a bare name, or in one that is too long", () => {
  expect(read("from=billing&origin=SFO")).toBeNull();
  expect(read("from=pinpoints")).toBeNull();
  expect(read(`from=pinpoints&origin=SFO&x=${"a".repeat(2048)}`)).toBeNull();
  expect(route("origin=SFO&return_to=nonsense").return_to).toBe(undefined);
  expect(route("origin=SFO&alliance=toString").alliance).toBe(undefined);
});

it("says what came along and what is still to be chosen", () => {
  expect(say("origin=BOS&dest=DEN&alliance=STAR_ALLIANCE&nonstop=1&month=04")).toEqual({
    kicker: "Round trip · Nonstop",
    title: "BOS → DEN",
    places: "Boston to Denver",
    month: "April 2027",
    carried: "Departure and destination airports, round trip and nonstop flights. April is a suggestion.",
    confirm: "Choose dates, travelers and a hotel. Star Alliance is a hint. No airline filter is applied.",
  });
  expect(say("origin=SFO&type=oneway&airline=UA").carried).toBe("Departure airport, one way and United flights.");
  expect(say("origin=SFO").confirm).toBe("Choose where you're going, dates, travelers and a hotel.");
  expect(say("dest=DEN").title).toBe("To DEN");
  expect(say("dest=DEN").confirm).toContain("Choose where you leave from, dates");
  const hotel = say("hotel_city=Denver&hotel_name=Test+Hyatt");
  expect(hotel.title).toBe("Denver");
  expect(hotel.kicker).toBe("Hotel");
  expect(hotel.confirm).toContain("Test Hyatt isn't picked yet.");
  expect(say("origin=SFO&dest=DEN&month=01", "2027-02-10").month).toBe("January 2028");
});

it("fills in the form, and leaves the rest to be confirmed", () => {
  const form = fill("origin=BOS&dest=DEN&nonstop=1&month=04&airline=UA&name=Ski");
  expect([form.origin, form.destination, form.city, form.stops, form.name]).toEqual(["BOS", "DEN", "Denver", "nonstop", "Ski"]);
  expect([form.depart, form.back, form.checkIn]).toEqual(["2027-04-01", "2027-04-09", "2027-04-01"]);
  expect(form.airlines).toEqual(["UA"]);
  expect(tripProblem(form, TODAY)).toBeNull();
  expect(tripProblem(fill("origin=BOS&dest=DEN&type=oneway"), TODAY)).toBeNull();
  // An alliance is a hint, never a filter.
  expect(fill("origin=BOS&dest=DEN&alliance=ONEWORLD").airlines).toEqual([]);
  expect(fill("dest=DEN&hotel_city=Boulder").city).toBe("Boulder");
  // This month goes on from tomorrow. On its last day it is next year's, which isn't sold yet: the usual dates.
  expect(fill("origin=BOS&dest=DEN&month=01").depart).toBe("2027-01-03");
  expect(fill("origin=BOS&dest=DEN&month=12", "2027-12-31").depart).toBe(emptyTrip("2027-12-31").depart);
  expect(fill("origin=BOS&dest=DEN&month=01", "2027-02-02").depart).toBe(emptyTrip("2027-02-02").depart);
});

it("waits half an hour, for one account", () => {
  const waiting = arrived(route("origin=BOS&dest=DEN&return_to=https%3A%2F%2Fpinpoints.ethanasm.me%2F%3Ffly%3DBOS"), 1000);
  const mine = stillWaiting(waiting, "u1", 2000);
  expect(mine).toEqual({ ...waiting, owner: "u1" });
  expect(stillWaiting(waiting, null, 2000)).toEqual(waiting);
  const over = { ended: true, back: "https://pinpoints.ethanasm.me/?fly=BOS" };
  expect(stillWaiting(waiting, "u1", 1000 + WAIT_MS)).toEqual(over);
  expect(stillWaiting({ ...waiting, owner: "u1" }, "u2", 2000)).toEqual(over);
  expect(stillWaiting(arrived(route("origin=BOS"), 0), null, WAIT_MS)).toEqual({ ended: true, back: PINPOINTS_URL });
});

it("reads back only what it stored", () => {
  const waiting = { ...arrived(route("origin=BOS&dest=DEN&nonstop=1&month=04"), 1000), owner: "u1", stage: "later" as const };
  expect(readWaiting(JSON.stringify(waiting), placeForAirport)).toEqual(waiting);
  expect(readWaiting(JSON.stringify({ ...waiting, stage: "?", owner: 3 }), placeForAirport)).toEqual({ ...waiting, stage: "new", owner: null });
  for (const text of [null, "no", "{}", '{"route":{"source":"x"},"until":1}', '{"route":{},"until":"1"}'])
    expect(readWaiting(text, placeForAirport)).toBeNull();
});

it("keeps only the airline when a link also names an alliance, in the preview, the form and a kept route", () => {
  const both = read("from=pinpoints_ios&origin=BOS&dest=DEN&nonstop=1&month=04&airline=UA&alliance=STAR_ALLIANCE");
  const united = read("from=pinpoints_ios&origin=BOS&dest=DEN&nonstop=1&month=04&airline=UA");
  expect(both).toEqual(united);
  if (!both) throw new Error("no route");
  const kept = { ...arrived(both, 0), route: { ...both, alliance: "STAR_ALLIANCE" } };
  expect(readWaiting(JSON.stringify(kept), placeForAirport)?.route).toEqual(united);
  const said = previewOf(both, TODAY, placeForAirport, () => "United");
  expect(said.carried).toContain("United flights");
  expect(said.confirm).not.toContain("No airline filter");
  expect(tripPayload(formFromRoute(both, TODAY, placeForAirport), placeForAirport).flight_prefs?.airlines).toEqual(["UA"]);
  // A hotel has no flights to filter.
  expect(route("hotel_city=Denver&airline=UA&alliance=SKYTEAM")).toEqual(route("hotel_city=Denver"));
  // An airline that isn't one leaves the hint alone.
  expect(route("origin=BOS&airline=united&alliance=SKYTEAM")).toMatchObject({ alliance: "SKYTEAM" });
  expect(fill("origin=BOS&airline=united&alliance=SKYTEAM").airlines).toEqual([]);
});
