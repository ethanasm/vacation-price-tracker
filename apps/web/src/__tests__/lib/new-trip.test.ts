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
} from "@/lib/new-trip";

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
    expect(first.city).toBe("Munich");
    expect(editTrip(first, { destination: "VIE" }, place).city).toBe("Vienna");
    const own = editTrip(first, { city: "Dachau" }, place);
    expect(editTrip(own, { destination: "VIE" }, place).city).toBe("Dachau");
    expect(editTrip(first, { destination: "XXX" }, place).city).toBe("");
    expect(editTrip(editTrip(own, { city: "" }, place), { destination: "VIE" }, place).city).toBe("Vienna");
  });

  it.each([
    ["Munich", "MUC"],
    ["San Francisco", "SFO"],
    ["New York", "JFK"],
    ["Barcelona", "BCN"],
  ])("isn't misled by the airports on the way to %s", (typed, code) => {
    let trip = emptyTrip(TODAY);
    for (let end = 1; end <= typed.length; end += 1)
      trip = editTrip(trip, { destination: typed.slice(0, end).toUpperCase() }, place);
    expect(editTrip(trip, { destination: code }, place).city).toBe(typed);
  });

  it("keeps a draft's own name and its hidden hotel wishes, until it goes elsewhere", () => {
    const trip = munich({ name: "Oktoberfest", roomTypes: ["Suite"], views: ["City"] });
    expect(tripPayload(editTrip(trip, { adults: "3" }, place), place)).toMatchObject({
      name: "Oktoberfest",
      hotel_prefs: { preferred_room_types: ["Suite"], preferred_views: ["City"] },
    });
    expect(tripPayload(editTrip(trip, { destination: "VIE" }, place), place).name).toBe("Vienna");
  });

  it("keeps the trip's length when the first day passes the last", () => {
    const next = editTrip(munich(), { depart: "2027-10-01" }, place);
    expect(next.back).toBe("2027-10-09");
    expect([next.checkIn, next.checkOut]).toEqual(["2027-10-01", "2027-10-09"]);
    expect(editTrip(munich(), { depart: "2027-09-20" }, place).back).toBe(
      "2027-09-26",
    );
  });

  it("moves a stay that starts the day after the flight with the flight", () => {
    const trip = munich({ checkIn: "2027-09-19" });
    expect(editTrip(trip, { depart: "2027-09-20" }, place).checkIn).toBe(
      "2027-09-21",
    );
    expect(editTrip(trip, { back: "2027-09-28" }, place).checkOut).toBe(
      "2027-09-28",
    );
    // Too short for the old stay, so it becomes the trip's own days.
    const short = editTrip(trip, { back: "2027-09-19" }, place);
    expect([short.checkIn, short.checkOut]).toEqual([
      "2027-09-18",
      "2027-09-19",
    ]);
    const typed = editTrip(munich({ checkIn: "" }), { back: "2027-09-27" }, place);
    expect(typed.checkIn).toBe("2027-09-18");
  });

  it("keeps enough rooms until someone picks their own", () => {
    const five = editTrip(munich(), { adults: "5" }, place);
    expect(five.rooms).toBe("2");
    expect(editTrip({ ...five, rooms: "3" }, { adults: "6" }, place).rooms).toBe(
      "3",
    );
  });

  it("moves a one-way's stay with its flight", () => {
    const oneWay = switchKind(munich(), "one_way", place);
    expect([oneWay.checkIn, oneWay.checkOut]).toEqual([
      "2027-09-18",
      "2027-09-23",
    ]);
    const moved = moveDeparture(
      { ...oneWay, checkIn: "2027-09-19" },
      "2027-09-28",
      place,
    );
    expect([moved.checkIn, moved.checkOut]).toEqual(["2027-09-29", "2027-10-03"]);
    expect(moveDeparture({ ...oneWay, checkIn: "" }, "2027-09-28", place).checkIn).toBe("2027-09-28");
    expect(moveDeparture(oneWay, "", place).checkIn).toBe("2027-09-18");
    expect(moveDeparture(munich(), "2027-09-19", place).checkIn).toBe("2027-09-19");
  });

  it("turns one kind of trip into another and back", () => {
    const multi = switchKind(munich(), "multi_city", place);
    expect(multi.flights).toEqual([
      { origin: "SFO", destination: "MUC", date: "2027-09-18" },
      { origin: "MUC", destination: "", date: "2027-09-22" },
    ]);
    expect([multi.checkIn, multi.checkOut]).toEqual(["2027-09-18", "2027-09-22"]);
    expect(switchKind(multi, "multi_city", place)).toBe(multi);
    const round = switchKind(tour(), "round_trip", place);
    expect([round.origin, round.destination, round.depart, round.back]).toEqual([
      "SFO", "VIE", "2027-10-03", "2027-10-15",
    ]);
    const alone = switchKind(
      tour({ flights: [{ origin: "SFO", destination: "VIE", date: "2027-10-03" }] }),
      "hotel",
      place,
    );
    expect(alone.back).toBe("2027-10-08");
    expect(switchKind(munich({ depart: "" }), "multi_city", place).flights[1].date).toBe("");
  });

  it("carries a changed arrival into the next flight, and the stay with the days", () => {
    const next = editFlight(
      tour({ checkIn: "2027-10-03" }),
      0,
      { destination: "LHR" },
      place,
    );
    expect(next.flights[1].origin).toBe("LHR");
    expect(next.city).toBe("London");
    const later = editFlight(
      tour({ checkIn: "2027-10-03" }),
      1,
      { date: "2027-10-09" },
      place,
    );
    expect(later.checkOut).toBe("2027-10-09");
    expect(editFlight(tour(), 1, { date: "2027-10-09" }, place).checkOut).toBe("2027-10-07");
    const unchanged = tour();
    expect(editFlight(unchanged, 9, {}, place)).toBe(unchanged);
  });

  it("adds and removes flights between two and six", () => {
    let trip = addFlight(tour());
    expect(trip.flights[3]).toEqual({
      origin: "SFO",
      destination: "",
      date: "2027-10-18",
    });
    trip = addFlight(addFlight(trip));
    expect(trip.flights).toHaveLength(6);
    expect(addFlight(trip)).toBe(trip);
    expect(addFlight({ ...tour(), flights: [] }).flights).toEqual([
      { origin: "", destination: "", date: "" },
    ]);
    const two = removeFlight(tour(), 1, place);
    expect(two.checkOut).toBe("2027-10-15");
    expect(removeFlight(two, 0, place)).toBe(two);
    expect(removeFlight(tour(), 2, place).checkIn).toBe("2027-10-04");
  });
});

describe("problems", () => {
  it.each<[string, NewTrip, string | null]>([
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
  ])("%s", (_, trip, words) => {
    const problem = tripProblem(trip, TODAY);
    if (words === null) expect(problem).toBeNull();
    else expect(problem).toContain(words);
  });
});

describe("what it sends", () => {
  it("names the trip after where it goes", () => {
    expect(tripName(munich(), place)).toBe("Munich");
    expect(tripName(munich({ destination: "ZZZ" }), place)).toBe("ZZZ");
    expect(tripName(tour(), place)).toBe("Vienna & London");
    const loop = { origin: "SFO", destination: "SFO", date: "" };
    expect(tripName(tour({ flights: [loop] }), place)).toBe("San Francisco");
    expect(tripName(tour({ flights: [] }), place)).toBe("");
  });

  it("leaves the stay out when it is the trip's own days, so it follows them", () => {
    expect(tripPayload(munich(), place)).toMatchObject({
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
    expect(
      tripPayload(munich({ checkIn: "2027-09-19" }), place).hotel_prefs,
    ).toMatchObject({ check_in: "2027-09-19", check_out: "2027-09-26" });
  });

  it("sends the other kinds", () => {
    expect(tripPayload(tour({ hotel: false }), place)).toMatchObject({
      is_round_trip: false,
      destination_code: "VIE",
      return_date: "2027-10-15",
      hotel_prefs: null,
      legs: [{ depart_date: "2027-10-03" }, {}, {}],
    });
    expect(
      tripPayload(munich({ kind: "one_way", hotel: false }), place).return_date,
    ).toBeNull();
    const hotel = tripPayload(munich({ kind: "hotel", adults: "" , rooms: "" }), place);
    expect(hotel).toMatchObject({ origin_airport: "SFO", track_flights: false, flight_prefs: null, adults: 1 });
    expect(
      tripPayload(munich({ kind: "hotel", destination: "SFO" }), place).origin_airport,
    ).toBe("LAX");
  });

  it("searches a window with the same settings", () => {
    expect(windowSearch(munich({ stops: "nonstop" }))).toMatchObject({
      exact: false, hotel: "sample", stops: "nonstop", city: "Munich",
    });
    expect(windowSearch(munich({ hotel: false })).hotel).toBe("off");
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
  it.each([
    ["a round trip", munich({ airlines: ["LH"], stars: 4, basicFares: true })],
    ["its own stay", munich({ checkIn: "2027-09-19" })],
    ["a tour", tour()],
  ])("comes back as it was sent: %s", (_, trip) => {
    expect(tripPayload(formOf(saved(trip), TODAY, place), place)).toEqual(
      tripPayload(trip, place),
    );
  });

  it("reads the other kinds and what is missing", () => {
    const bare = { adults: 1, origin_airport: "SFO", destination_code: "MUC", depart_date: "2027-09-18" };
    const oneWay = formOf({ ...bare, return_date: null } as never, TODAY, place);
    expect(oneWay).toMatchObject({ kind: "one_way", back: "2027-09-26", rooms: "1", cabin: "economy" });
    expect(formOf({ ...bare, track_flights: false } as never, TODAY, place)).toMatchObject({ kind: "hotel", origin: "" });
  });

  it("keeps a form on the device, and refuses what isn't one", () => {
    const trip = tour();
    expect(readForm(JSON.stringify(trip), TODAY)).toEqual(trip);
    for (const bad of [null, "", "{", "7", "null", "{}", JSON.stringify({ ...trip, kind: "boat" }), JSON.stringify({ ...trip, flights: [{}] }), JSON.stringify({ ...trip, stars: "4" }), JSON.stringify({ ...trip, airlines: "LH" })])
      expect(readForm(bad, TODAY)).toBeNull();
    expect(isStarted(emptyTrip(TODAY))).toBe(false);
    expect(isStarted(munich())).toBe(true);
    expect(isStarted({ ...emptyTrip(TODAY), flights: [{ origin: "SFO", destination: "", date: "" }] })).toBe(true);
  });
});

describe("the itinerary card", () => {
  it("says what was filled in", () => {
    expect(recap(munich({ checkIn: "2027-09-19" }), null, place)).toMatchObject({
      title: "SFO → MUC",
      party: "2 adults",
      flights: "Economy",
      stay: "1 room · 7 nights",
      checkIn: "Check in Sep 19 · Munich",
    });
    expect(recap(tour(), null, place)).toMatchObject({
      title: "SFO → VIE → LHR → SFO",
      flights: "3 flights",
      stay: "1 room · 3 nights",
    });
    expect(recap(munich({ kind: "hotel" }), null, place)).toMatchObject({
      title: "Munich",
      flights: null,
    });
    expect(recap(munich({ flexible: true, nights: "7", first: "2027-09-11", last: "2027-10-10" }), null, place)).toMatchObject({
      when: "Sep 11 – Oct 10 · 7 nights away",
      stay: "1 room · up to 7 nights",
      checkIn: null,
    });
    expect(recap(munich({ kind: "one_way", hotel: false }), null, place).stay).toBeNull();
    expect(recap(emptyTrip(TODAY), "Choose", place)).toMatchObject({
      title: "Your trip",
      when: "Check your trip details",
      stay: null,
    });
  });

  it("sums up the folded preferences", () => {
    expect(fareSummary(munich())).toBe("Economy · Any stops · Direct sellers");
    expect(fareSummary(munich({ stops: "nonstop", agencyFares: true }))).toBe(
      "Economy · Nonstop · Agencies allowed",
    );
  });

  it("asks for a stay with exact flights only", () => {
    expect(asksStay(munich())).toBe(true);
    expect(asksStay(munich({ flexible: true }))).toBe(false);
    expect(asksStay(munich({ kind: "hotel" }))).toBe(false);
  });
});

describe("what an edit or a check let go", () => {
  it("names it", () => {
    const lost = (label: string, filled_with: string | null = null) => ({ label, filled_with });
    expect(droppedText([lost("LH459"), lost("LH458"), lost("Platzl Hotel")])).toEqual({
      text: "LH459, LH458 and Platzl Hotel don't fit your changes. Choose again below, or use the cheapest we found.",
      action: "Use the cheapest",
    });
    expect(droppedText([lost("LH459", "UA194")])).toEqual({
      text: "LH459 doesn't fit your changes. UA194 came with the other flight you chose. Keep it, or choose again below.",
      action: "Keep it",
    });
    expect(droppedText([lost("LH459", "UA194"), lost("LH458", "UA195")]).action).toBe("Keep them");
    expect(droppedText([lost("LH459", "UA194"), lost("Platzl Hotel")])).toEqual({
      text: "LH459 and Platzl Hotel don't fit your changes. UA194 came with the other flight you chose. Choose again below, or keep that and use the cheapest for the rest.",
      action: "Use the cheapest",
    });
  });

  it("finds the picks the last check no longer has", () => {
    const view = (state: string) => ({ state, problem: "Lufthansa LH 459 unavailable" }) as never;
    const rows = [{ legId: "a", view: view("pick_not_listed") }, { legId: "b", view: view("picked") }];
    expect(lostPicks(rows, { picked: "Platzl Hotel", listed: false, checking: false })).toEqual([
      { kind: "flight", legId: "a", text: "Lufthansa LH 459 unavailable." },
      { kind: "hotel", legId: null, text: "Platzl Hotel unavailable." },
    ]);
    expect(lostPicks([], { picked: "Platzl Hotel", listed: false, checking: true })).toEqual([]);
  });
});

it("says when the review ends", () => {
  const now = new Date("2027-01-02T20:00:00Z");
  const zone = "America/Los_Angeles";
  expect(expiryText("2027-01-02T20:30:00Z", now, zone)).toBe("Saved for review until 12:30 PM.");
  expect(expiryText("2027-01-03T20:30:00Z", now, zone)).toBe("Saved for review until Jan 3, 12:30 PM.");
});

it("says why there is no room", () => {
  const full = (active: number, trial = false) => capacityText(active, { trial, allowed: active }, "No.");
  expect(full(1, true)).toContain("Your trial includes one active trip.");
  expect(full(1)).toContain("Your plan includes one");
  expect(full(2)).toContain("Both active trips");
  expect(full(3)).toContain("All three active trips");
  expect(full(4)).toContain("All 4 active trips");
  // Places left, or nobody knows: the server's own reason.
  expect(capacityText(1, { trial: false, allowed: 3 }, "Too many checks a day.")).toBe("Too many checks a day.");
  expect(capacityText(1, null, "Full.")).toBe("Full.");
});

it("says a trip is still tracked only when the server said no", () => {
  expect(pauseProblem("Full.", "Lisbon", 400)).toBe("Full. Lisbon is still tracked.");
  for (const status of [500, null])
    expect(pauseProblem("Down.", "Lisbon", status)).toBe("Down. We don't know if Lisbon was paused. Try again to be sure.");
});
