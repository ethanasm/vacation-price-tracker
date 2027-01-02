// The same cases as apps/web/src/__tests__/lib/new-trip.test.ts; keep the two in step.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addFlight,
  asksStay,
  capacityText,
  droppedText,
  editFlight,
  editTrip,
  emptyTrip,
  expiryText,
  fareSummary,
  formOf,
  isStarted,
  lostPicks,
  moveDeparture,
  type NewTrip,
  pauseProblem,
  readForm,
  recap,
  removeFlight,
  switchKind,
  tripName,
  tripPayload,
  tripProblem,
  windowSearch,
} from "../new-trip";

const TODAY = "2027-01-02";
const PLACES: Record<string, string> = {
  MUC: "Munich",
  SFO: "San Francisco",
  VIE: "Vienna",
  LHR: "London",
  MUN: "Maturín",
  SAN: "San Diego",
  NEW: "New Orleans",
  BAR: "Qionghai",
  JFK: "New York",
  BCN: "Barcelona",
};
const place = (code: string) => PLACES[code] ?? null;
const munich = (change: Partial<NewTrip> = {}): NewTrip => ({
  ...emptyTrip(TODAY),
  origin: "SFO",
  destination: "MUC",
  city: "Munich",
  depart: "2027-09-18",
  back: "2027-09-26",
  checkIn: "2027-09-18",
  checkOut: "2027-09-26",
  ...change,
});
const tour = (change: Partial<NewTrip> = {}): NewTrip =>
  munich({
    kind: "multi_city",
    flights: [
      { origin: "SFO", destination: "VIE", date: "2027-10-03" },
      { origin: "VIE", destination: "LHR", date: "2027-10-07" },
      { origin: "LHR", destination: "SFO", date: "2027-10-15" },
    ],
    city: "Vienna",
    checkIn: "2027-10-04",
    checkOut: "2027-10-07",
    ...change,
  });

describe("editing", () => {
  it("fills in the hotel's city from the destination until someone writes their own", () => {
    const first = editTrip(emptyTrip(TODAY), { destination: "MUC" }, place);
    assert.equal(first.city, "Munich");
    assert.equal(editTrip(first, { destination: "VIE" }, place).city, "Vienna");
    const own = editTrip(first, { city: "Dachau" }, place);
    assert.equal(editTrip(own, { destination: "VIE" }, place).city, "Dachau");
    assert.equal(editTrip(first, { destination: "XXX" }, place).city, "");
    assert.equal(editTrip(editTrip(own, { city: "" }, place), { destination: "VIE" }, place).city, "Vienna");
  });

  for (const [typed, code] of [
    ["Munich", "MUC"],
    ["San Francisco", "SFO"],
    ["New York", "JFK"],
    ["Barcelona", "BCN"],
  ] as const)
  it(`isn't misled by the airports on the way to ${typed}`, () => {
    let trip = emptyTrip(TODAY);
    for (let end = 1; end <= typed.length; end += 1)
      trip = editTrip(trip, { destination: typed.slice(0, end).toUpperCase() }, place);
    assert.equal(editTrip(trip, { destination: code }, place).city, typed);
  });

  it("keeps a draft's own name and its hidden hotel wishes, until it goes elsewhere", () => {
    const trip = munich({ name: "Oktoberfest", roomTypes: ["Suite"], views: ["City"] });
    assert.partialDeepStrictEqual(tripPayload(editTrip(trip, { adults: "3" }, place), place), {
      name: "Oktoberfest",
      hotel_prefs: { preferred_room_types: ["Suite"], preferred_views: ["City"] },
    });
    assert.equal(tripPayload(editTrip(trip, { destination: "VIE" }, place), place).name, "Vienna");
  });

  it("keeps the trip's length when the first day passes the last", () => {
    const next = editTrip(munich(), { depart: "2027-10-01" }, place);
    assert.equal(next.back, "2027-10-09");
    assert.deepEqual([next.checkIn, next.checkOut], ["2027-10-01", "2027-10-09"]);
    assert.equal(editTrip(munich(), { depart: "2027-09-20" }, place).back, "2027-09-26");
  });

  it("moves a stay that starts the day after the flight with the flight", () => {
    const trip = munich({ checkIn: "2027-09-19" });
    assert.equal(editTrip(trip, { depart: "2027-09-20" }, place).checkIn, "2027-09-21");
    assert.equal(editTrip(trip, { back: "2027-09-28" }, place).checkOut, "2027-09-28");
    // Too short for the old stay, so it becomes the trip's own days.
    const short = editTrip(trip, { back: "2027-09-19" }, place);
    assert.deepEqual([short.checkIn, short.checkOut], [
      "2027-09-18",
      "2027-09-19",
    ]);
    const typed = editTrip(munich({ checkIn: "" }), { back: "2027-09-27" }, place);
    assert.equal(typed.checkIn, "2027-09-18");
  });

  it("keeps enough rooms until someone picks their own", () => {
    const five = editTrip(munich(), { adults: "5" }, place);
    assert.equal(five.rooms, "2");
    assert.equal(editTrip({ ...five, rooms: "3" }, { adults: "6" }, place).rooms, "3");
  });

  it("moves a one-way's stay with its flight", () => {
    const oneWay = switchKind(munich(), "one_way", place);
    assert.deepEqual([oneWay.checkIn, oneWay.checkOut], [
      "2027-09-18",
      "2027-09-23",
    ]);
    const moved = moveDeparture(
      { ...oneWay, checkIn: "2027-09-19" },
      "2027-09-28",
      place,
    );
    assert.deepEqual([moved.checkIn, moved.checkOut], ["2027-09-29", "2027-10-03"]);
    assert.equal(moveDeparture({ ...oneWay, checkIn: "" }, "2027-09-28", place).checkIn, "2027-09-28");
    assert.equal(moveDeparture(oneWay, "", place).checkIn, "2027-09-18");
    assert.equal(moveDeparture(munich(), "2027-09-19", place).checkIn, "2027-09-19");
  });

  it("turns one kind of trip into another and back", () => {
    const multi = switchKind(munich(), "multi_city", place);
    assert.deepEqual(multi.flights, [
      { origin: "SFO", destination: "MUC", date: "2027-09-18" },
      { origin: "MUC", destination: "", date: "2027-09-22" },
    ]);
    assert.deepEqual([multi.checkIn, multi.checkOut], ["2027-09-18", "2027-09-22"]);
    assert.equal(switchKind(multi, "multi_city", place), multi);
    const round = switchKind(tour(), "round_trip", place);
    assert.deepEqual([round.origin, round.destination, round.depart, round.back], [
      "SFO", "VIE", "2027-10-03", "2027-10-15",
    ]);
    const alone = switchKind(
      tour({ flights: [{ origin: "SFO", destination: "VIE", date: "2027-10-03" }] }),
      "hotel",
      place,
    );
    assert.equal(alone.back, "2027-10-08");
    assert.equal(switchKind(munich({ depart: "" }), "multi_city", place).flights[1].date, "");
  });

  it("carries a changed arrival into the next flight, and the stay with the days", () => {
    const next = editFlight(
      tour({ checkIn: "2027-10-03" }),
      0,
      { destination: "LHR" },
      place,
    );
    assert.equal(next.flights[1].origin, "LHR");
    assert.equal(next.city, "London");
    const later = editFlight(
      tour({ checkIn: "2027-10-03" }),
      1,
      { date: "2027-10-09" },
      place,
    );
    assert.equal(later.checkOut, "2027-10-09");
    assert.equal(editFlight(tour(), 1, { date: "2027-10-09" }, place).checkOut, "2027-10-07");
    const unchanged = tour();
    assert.equal(editFlight(unchanged, 9, {}, place), unchanged);
  });

  it("adds and removes flights between two and six", () => {
    let trip = addFlight(tour());
    assert.deepEqual(trip.flights[3], {
      origin: "SFO",
      destination: "",
      date: "2027-10-18",
    });
    trip = addFlight(addFlight(trip));
    assert.equal(trip.flights.length, 6);
    assert.equal(addFlight(trip), trip);
    assert.deepEqual(addFlight({ ...tour(), flights: [] }).flights, [
      { origin: "", destination: "", date: "" },
    ]);
    const two = removeFlight(tour(), 1, place);
    assert.equal(two.checkOut, "2027-10-15");
    assert.equal(removeFlight(two, 0, place), two);
    assert.equal(removeFlight(tour(), 2, place).checkIn, "2027-10-04");
  });
});

describe("problems", () => {
  for (const [_, trip, words] of [
    ["nothing wrong", munich(), null],
    ["no destination", munich({ destination: "" }), "Choose both airports"],
    ["nowhere to go", munich({ destination: "SFO" }), ""],
    ["back before leaving", munich({ back: "2027-09-18" }), ""],
    ["in the past", munich({ depart: "2026-12-01" }), ""],
    ["ten adults", munich({ adults: "10" }), "Choose 1–9 adults"],
    ["no adults", munich({ adults: "" }), "Choose 1–9 adults"],
    ["a crowded room", munich({ adults: "5" }), "Allow 1–4 adults per room"],
    ["no hotel city", munich({ city: " " }), "hotel's city"],
    ["in before landing", munich({ checkIn: "2027-09-17" }), "Check in after arrival"],
    ["out after leaving", munich({ checkOut: "2027-09-27" }), "Check in after arrival"],
    ["no hotel at all", munich({ hotel: false, checkIn: "" }), null],
    ["a tour", tour(), null],
    ["a flight out of order", tour({ flights: [...tour().flights].reverse() }), "flight 2"],
    ["a one-way", munich({ kind: "one_way" }), null],
    ["a hotel", munich({ kind: "hotel", origin: "" }), null],
    ["a window", munich({ flexible: true, first: "2027-09-11", last: "2027-10-10" }), null],
    ["a window too long", munich({ flexible: true, first: "2027-03-01", last: "2027-10-10" }), ""],
    ["a window too short a stay", munich({ flexible: true, first: "2027-09-11", last: "2027-10-10", nights: "2" }), ""],
  ] as [string, NewTrip, string | null][])
  it(`${_}`, () => {
    const problem = tripProblem(trip, TODAY);
    if (words === null) assert.equal(problem, null);
    else assert.ok(problem?.includes(words));
  });
});

describe("what it sends", () => {
  it("names the trip after where it goes", () => {
    assert.equal(tripName(munich(), place), "Munich");
    assert.equal(tripName(munich({ destination: "ZZZ" }), place), "ZZZ");
    assert.equal(tripName(tour(), place), "Vienna & London");
    const loop = { origin: "SFO", destination: "SFO", date: "" };
    assert.equal(tripName(tour({ flights: [loop] }), place), "San Francisco");
    assert.equal(tripName(tour({ flights: [] }), place), "");
  });

  it("leaves the stay out when it is the trip's own days, so it follows them", () => {
    assert.partialDeepStrictEqual(tripPayload(munich(), place), {
      name: "Munich",
      origin_airport: "SFO",
      destination_code: "MUC",
      is_round_trip: true,
      depart_date: "2027-09-18",
      return_date: "2027-09-26",
      adults: 2,
      legs: null,
      hotel_prefs: { city: "Munich", adults_per_room: 2, check_in: null, check_out: null },
      notification_prefs: { notify_without_threshold: true },
    });
    assert.partialDeepStrictEqual(tripPayload(munich({ checkIn: "2027-09-19" }), place).hotel_prefs, { check_in: "2027-09-19", check_out: "2027-09-26" });
  });

  it("sends the other kinds", () => {
    assert.partialDeepStrictEqual(tripPayload(tour({ hotel: false }), place), {
      is_round_trip: false,
      destination_code: "VIE",
      return_date: "2027-10-15",
      hotel_prefs: null,
      legs: [{ depart_date: "2027-10-03" }, {}, {}],
    });
    assert.equal(tripPayload(munich({ kind: "one_way", hotel: false }), place).return_date, null);
    const hotel = tripPayload(munich({ kind: "hotel", adults: "" , rooms: "" }), place);
    assert.partialDeepStrictEqual(hotel, { origin_airport: "SFO", track_flights: false, flight_prefs: null, adults: 1 });
    assert.equal(tripPayload(munich({ kind: "hotel", destination: "SFO" }), place).origin_airport, "LAX");
  });

  it("searches a window with the same settings", () => {
    assert.partialDeepStrictEqual(windowSearch(munich({ stops: "nonstop" })), {
      exact: false, hotel: "sample", stops: "nonstop", city: "Munich",
    });
    assert.equal(windowSearch(munich({ hotel: false })).hotel, "off");
  });
});

describe("back into the form", () => {
  const saved = (trip: NewTrip) => {
    const sent = tripPayload(trip, place);
    return {
      ...sent,
      legs: (sent.legs ?? [
        { origin: "SFO", destination: "MUC", depart_date: "2027-09-18" },
        { origin: "MUC", destination: "SFO", depart_date: "2027-09-26" },
      ]),
    } as unknown as Parameters<typeof formOf>[0];
  };
  for (const [_, trip] of [
    ["a round trip", munich({ airlines: ["LH"], stars: 4, basicFares: true })],
    ["its own stay", munich({ checkIn: "2027-09-19" })],
    ["a tour", tour()],
  ] as const)
  it(`comes back as it was sent: ${_}`, () => {
    assert.deepEqual(tripPayload(formOf(saved(trip), TODAY, place), place), tripPayload(trip, place));
  });

  it("reads the other kinds and what is missing", () => {
    const bare = { adults: 1, origin_airport: "SFO", destination_code: "MUC", depart_date: "2027-09-18" };
    const oneWay = formOf({ ...bare, return_date: null } as never, TODAY, place);
    assert.partialDeepStrictEqual(oneWay, { kind: "one_way", back: "2027-09-26", rooms: "1", cabin: "economy" });
    assert.partialDeepStrictEqual(formOf({ ...bare, track_flights: false } as never, TODAY, place), { kind: "hotel", origin: "" });
  });

  it("keeps a form on the device, and refuses what isn't one", () => {
    const trip = tour();
    assert.deepEqual(readForm(JSON.stringify(trip), TODAY), trip);
    for (const bad of [null, "", "{", "7", "null", "{}", JSON.stringify({ ...trip, kind: "boat" }), JSON.stringify({ ...trip, flights: [{}] }), JSON.stringify({ ...trip, stars: "4" }), JSON.stringify({ ...trip, airlines: "LH" })])
      assert.equal(readForm(bad, TODAY), null);
    assert.equal(isStarted(emptyTrip(TODAY)), false);
    assert.equal(isStarted(munich()), true);
    assert.equal(isStarted({ ...emptyTrip(TODAY), flights: [{ origin: "SFO", destination: "", date: "" }] }), true);
  });
});

describe("the itinerary card", () => {
  it("says what was filled in", () => {
    assert.partialDeepStrictEqual(recap(munich({ checkIn: "2027-09-19" }), null, place), {
      title: "SFO → MUC",
      party: "2 adults",
      flights: "Economy",
      stay: "1 room · 7 nights",
      checkIn: "Check in Sep 19 · Munich",
    });
    assert.partialDeepStrictEqual(recap(tour(), null, place), {
      title: "SFO → VIE → LHR → SFO",
      flights: "3 flights",
      stay: "1 room · 3 nights",
    });
    assert.partialDeepStrictEqual(recap(munich({ kind: "hotel" }), null, place), {
      title: "Munich",
      flights: null,
    });
    assert.partialDeepStrictEqual(recap(munich({ flexible: true, nights: "7", first: "2027-09-11", last: "2027-10-10" }), null, place), {
      when: "Sep 11 – Oct 10 · 7 nights away",
      stay: "1 room · up to 7 nights",
      checkIn: null,
    });
    assert.equal(recap(munich({ kind: "one_way", hotel: false }), null, place).stay, null);
    assert.partialDeepStrictEqual(recap(emptyTrip(TODAY), "Choose", place), {
      title: "Your trip",
      when: "Check your trip details",
      stay: null,
    });
  });

  it("sums up the folded preferences", () => {
    assert.equal(fareSummary(munich()), "Economy · Any stops · Direct sellers");
    assert.equal(fareSummary(munich({ stops: "nonstop", agencyFares: true })), "Economy · Nonstop · Agencies allowed");
  });

  it("asks for a stay with exact flights only", () => {
    assert.equal(asksStay(munich()), true);
    assert.equal(asksStay(munich({ flexible: true })), false);
    assert.equal(asksStay(munich({ kind: "hotel" })), false);
  });
});

describe("what an edit or a check let go", () => {
  it("names it", () => {
    const lost = (label: string, filled_with: string | null = null) => ({ label, filled_with });
    assert.deepEqual(droppedText([lost("LH459"), lost("LH458"), lost("Platzl Hotel")]), {
      text: "LH459, LH458 and Platzl Hotel don't fit your changes. Choose again below, or use the cheapest we found.",
      action: "Use the cheapest",
    });
    assert.deepEqual(droppedText([lost("LH459", "UA194")]), {
      text: "LH459 doesn't fit your changes. UA194 came with the other flight you chose. Keep it, or choose again below.",
      action: "Keep it",
    });
    assert.equal(droppedText([lost("LH459", "UA194"), lost("LH458", "UA195")]).action, "Keep them");
    assert.deepEqual(droppedText([lost("LH459", "UA194"), lost("Platzl Hotel")]), {
      text: "LH459 and Platzl Hotel don't fit your changes. UA194 came with the other flight you chose. Choose again below, or keep that and use the cheapest for the rest.",
      action: "Use the cheapest",
    });
  });

  it("finds the picks the last check no longer has", () => {
    const view = (state: string) => ({ state, problem: "Lufthansa LH 459 unavailable" }) as never;
    const rows = [{ legId: "a", view: view("pick_not_listed") }, { legId: "b", view: view("picked") }];
    assert.deepEqual(lostPicks(rows, { picked: "Platzl Hotel", listed: false, checking: false }), [
      { kind: "flight", legId: "a", text: "Lufthansa LH 459 unavailable." },
      { kind: "hotel", legId: null, text: "Platzl Hotel unavailable." },
    ]);
    assert.deepEqual(lostPicks([], { picked: "Platzl Hotel", listed: false, checking: true }), []);
  });
});

it("says when the review ends", () => {
  const now = new Date("2027-01-02T20:00:00Z");
  const zone = "America/Los_Angeles";
  assert.equal(expiryText("2027-01-02T20:30:00Z", now, zone), "Saved for review until 12:30 PM.");
  assert.equal(expiryText("2027-01-03T20:30:00Z", now, zone), "Saved for review until Jan 3, 12:30 PM.");
});

it("says why there is no room", () => {
  const full = (active: number, trial = false) => capacityText(active, { trial, allowed: active }, "No.");
  assert.ok(full(1, true)?.includes("Your trial includes one active trip."));
  assert.ok(full(1)?.includes("Your plan includes one"));
  assert.ok(full(2)?.includes("Both active trips"));
  assert.ok(full(3)?.includes("All three active trips"));
  assert.ok(full(4)?.includes("All 4 active trips"));
  // Places left, or nobody knows: the server's own reason.
  assert.equal(capacityText(1, { trial: false, allowed: 3 }, "Too many checks a day."), "Too many checks a day.");
  assert.equal(capacityText(1, null, "Full."), "Full.");
});

it("says a trip is still tracked only when the server said no", () => {
  assert.equal(pauseProblem("Full.", "Lisbon", 400), "Full. Lisbon is still tracked.");
  for (const status of [500, null])
    assert.equal(pauseProblem("Down.", "Lisbon", status), "Down. We don't know if Lisbon was paused. Try again to be sure.");
});
