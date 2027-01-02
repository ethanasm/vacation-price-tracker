// The same cases as apps/web/src/__tests__/lib/compare.test.ts; keep the two in step.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  allowanceText,
  bestDays,
  calendarMonths,
  calendarNote,
  type Comparison,
  comparesTrip,
  costText,
  coversText,
  dayNote,
  dayViews,
  detailFlights,
  draftOf,
  emptyDraft,
  fareLine,
  firstChoice,
  keepsText,
  keptFrom,
  moveRoute,
  type NearbyStart,
  offersNearby,
  outcomeText,
  prefsText,
  readDraft,
  savingText,
  type Week,
  stayLine,
  switchDates,
  trackedText,
  weekName,
  windowProblem,
} from "../compare";

/** The matchers the web's copy of these cases uses. */
const expect = (got: unknown) => ({
  toBe: (want: unknown) => assert.equal(got, want),
  toEqual: (want: unknown) => assert.deepEqual(got, want),
  toBeNull: () => assert.equal(got, null),
  toContain: (want: string) => assert.ok(String(got).includes(want), `${got} has ${want}`),
  toHaveLength: (want: number) => assert.equal((got as unknown[]).length, want),
  toMatchObject: (want: object) => assert.partialDeepStrictEqual(got, want),
});

const TODAY = "2027-03-01";
const CHECKED = "2027-03-01T13:00:00Z";
const NOW = new Date("2027-03-02T20:00:00Z");
const SEARCH: Comparison["search"] = {
  origin: "SFO",
  destination: "MUC",
  first_day: "2027-09-11",
  last_day: "2027-09-14",
  nights: 8,
  adults: 2,
  flight_prefs: {
    airlines: ["UA"],
    stops_mode: "any",
    cabin: "economy",
    include_basic_fares: false,
    include_agency_fares: false,
  },
  hotel: {
    city: "Munich",
    token: "t",
    name: "Hof",
    rooms: 1,
    adults_per_room: 2,
    min_stars: 4,
  },
};
const LEFT = { used: 0, left: 2, resets_at: "2027-04-01T12:00:00Z" };
const HOTEL = {
  token: "t",
  name: "Hof",
  key: null,
  check_in: "2027-09-14",
  check_out: "2027-09-21",
  nights: 7,
  rooms: 1,
  seller: "Booking",
  room_total: "1850",
  total: "1850",
};
const back = (day: string) => `2027-09-${Number(day.slice(8)) + 8}`;
const week = (depart: string, over: Partial<Week> = {}): Week => ({
  depart,
  back: back(depart),
  status: "verified",
  flights: "1390",
  total: "3240",
  hotel: HOTEL,
  ...over,
});
const totals: [string, string | null][] = [
  ["2027-09-11", "4090"],
  ["2027-09-12", "3730"],
  ["2027-09-13", "3080"],
  ["2027-09-14", null],
];
const comparison = (
  weeks: Week[],
  over: Partial<Comparison> = {},
  stopped: null | "limit" | "no_hotels" = null,
): Comparison => ({
  id: "c1",
  status: "done",
  search: SEARCH,
  result: {
    provider: "searchapi",
    days: totals.map(([depart, total]) => ({
      depart,
      back: back(depart),
      total,
      status: total ? "estimated" : "unknown",
    })),
    weeks,
    searches: 9,
    done: true,
    stopped,
  },
  trips: {},
  created_at: "2027-03-01T10:00:00Z",
  expires_at: "2027-03-02T10:00:00Z",
  comparisons: LEFT,
  ...over,
});
const START: NearbyStart = {
  trip_id: "t1",
  name: "Munich",
  depart: "2027-09-12",
  back: "2027-09-20",
  search: { ...SEARCH, first_day: "2027-09-05", last_day: "2027-09-19" },
  tracked: { total: "3670.40", nights: 7, checked_at: CHECKED },
};

describe("the days", () => {
  it("shows a verified price over the estimate, and the trip's own price on its own day", () => {
    const days = dayViews(comparison([week("2027-09-13")]), START);
    expect(days.map(({ state, total }) => [state, total])).toEqual([
      ["estimate", 4090],
      ["original", 3670.4],
      ["verified", 3240],
      ["unavailable", null],
    ]);
    expect(firstChoice(days, false)?.depart).toBe("2027-09-13");
  });

  it("never shows an estimate for a day whose check failed", () => {
    const [, , day] = dayViews(
      comparison([
        week("2027-09-13", {
          status: "unavailable",
          reason: "no_hotel",
          total: null,
        }),
      ]),
    );
    expect([day.state, day.total]).toEqual(["unavailable", null]);
    expect(dayNote(day, false)).toBe("No hotel was for sale for these nights.");
  });

  it("keeps a day it has no answer for apart from one without a price while it runs", () => {
    const days = dayViews(
      comparison([week("2027-09-13", { status: "checking", total: null })], {
        status: "running",
      }),
    );
    expect(days.map(({ state }) => state)).toEqual([
      "estimate",
      "estimate",
      "checking",
      "waiting",
    ]);
    expect(bestDays(days, true).map(({ total }) => total)).toEqual([3080]);
    expect(bestDays(days, false)).toEqual([]);
    expect(days.map((day) => dayNote(day, true))).toContain(
      "Looking up a price for every departure.",
    );
  });

  it("starts on the cheapest estimate, or the first day, when nothing is verified", () => {
    const days = dayViews(comparison([]));
    expect(firstChoice(days, false)?.depart).toBe("2027-09-13");
    expect(firstChoice([days[3]], false)?.depart).toBe("2027-09-14");
    expect(firstChoice([], false)).toBeNull();
    expect(days.map((day) => dayNote(day, false))).toEqual([
      "Only verified dates can be tracked.",
      "Only verified dates can be tracked.",
      "Only verified dates can be tracked.",
      "No price was returned for this departure.",
    ]);
  });

  it("says why there is nothing to track, and that it was free", () => {
    expect(outcomeText(comparison([]))).toBe(
      "No dates could be verified. This didn't use a comparison.",
    );
    expect(outcomeText(comparison([], {}, "no_hotels"))).toContain(
      "No hotels were found",
    );
    expect(outcomeText(comparison([], {}, "limit"))).toContain("limit ran out");
    expect(
      outcomeText(comparison([week("2027-09-13")], {}, "limit")),
    ).toContain("ended early");
    expect(outcomeText(comparison([week("2027-09-13")]))).toBeNull();
    expect(outcomeText(comparison([], { status: "running" }))).toBeNull();
  });
});

describe("a week against the trip's price", () => {
  const verified = (over: Partial<Week> = {}) =>
    dayViews(comparison([week("2027-09-13", over)]))[2];

  it("says how much less or more the shown prices are", () => {
    expect(savingText(verified(), START.tracked, NOW)).toEqual({
      text: "$430 less than your tracked price",
      tone: "less",
    });
    expect(savingText(verified({ total: "3700" }), START.tracked, NOW)).toEqual({
      text: "$30 more than your tracked price",
      tone: "more",
    });
    expect(savingText(verified({ total: "3670" }), START.tracked, NOW)?.text).toBe(
      "Same as your tracked price",
    );
  });

  it("dates an old tracked price, and measures nothing against it", () => {
    const later = new Date("2027-03-03T02:00:00Z");
    expect(trackedText(START.tracked, NOW)).toBe("$3,670 tracked");
    expect(trackedText(START.tracked, later)).toBe("$3,670 on Mar 1");
    expect(trackedText(null, later)).toBeNull();
    expect(savingText(verified(), START.tracked, later)).toBeNull();
  });

  it("claims no saving when the hotel nights differ or aren't known", () => {
    expect(
      savingText(verified({ hotel: { ...HOTEL, nights: 6 } }), START.tracked, NOW)
        ?.text,
    ).toBe("6 hotel nights. Your tracked price has 7.");
    expect(savingText(verified(), { total: "3670", nights: null, checked_at: CHECKED }, NOW)).toBeNull();
    expect(savingText(verified(), null, NOW)).toBeNull();
    expect(savingText(dayViews(comparison([]))[0], START.tracked, NOW)).toBeNull();
  });
});

describe("the calendar", () => {
  it("lays out each month and marks low, peak and verified days", () => {
    const [month] = calendarMonths(dayViews(comparison([week("2027-09-13")])));
    expect([month.title, month.blanks, month.cells.length]).toEqual([
      "September 2027",
      3,
      30,
    ]);
    expect(month.cells[0]).toBe(1);
    expect(
      month.cells
        .slice(10, 14)
        .map((cell) => typeof cell === "object" && cell.tone),
    ).toEqual(["peak", null, "verified", null]);
    expect(month.cells[10]).toMatchObject({
      spoken: "Sep 11, Estimate, $4,090, peak",
    });
    expect(month.cells[13]).toMatchObject({ spoken: "Sep 14, Unavailable" });
  });

  it("marks nothing when every price is the same", () => {
    const same = dayViews(comparison([])).map((day) => ({
      ...day,
      total: 100,
    }));
    const [month] = calendarMonths(same);
    expect(
      month.cells
        .slice(10, 14)
        .every((cell) => typeof cell === "object" && cell.tone === null),
    ).toBe(true);
  });

  it("says where the estimates come from", () => {
    expect(calendarNote(SEARCH)).toBe(
      "Select a departure for an 8-night trip. Unmarked prices are estimates.",
    );
    expect(
      calendarNote({
        ...SEARCH,
        hotel: {
          ...SEARCH.hotel,
          city: "Munich",
          token: null,
          rooms: 1,
          adults_per_room: 2,
        },
      }),
    ).toContain("three sample hotels");
  });
});

describe("words", () => {
  it("names what a price covers", () => {
    const sample = { hotel: { city: "Munich", rooms: 1, adults_per_room: 2 } };
    expect(coversText({ hotel: null }, "verified")).toBe("Flights");
    expect(coversText(sample, "estimate")).toBe("Flights + sample hotel");
    expect(coversText(sample, "verified")).toBe("Flights + hotel");
    expect(coversText(SEARCH, "estimate")).toBe("Flights + hotel");
  });

  it("says what starting uses, and no number for an account without a limit", () => {
    const cost = { days: 30, repeat: null, blocked: null, comparisons: LEFT };
    expect(costText(cost)).toBe("30 departures · Uses 1 comparison");
    expect(costText({ ...cost, days: 1, repeat: "c1" })).toBe(
      "1 departure · Free repeat",
    );
    expect(costText({ ...cost, comparisons: { used: 0, left: null } })).toBe(
      "30 departures",
    );
    expect(allowanceText(LEFT, "UTC")).toBe(
      "2 comparisons left · Resets Apr 1, 2027",
    );
    expect(allowanceText({ used: 1, left: 1 })).toBe("1 comparison left");
    expect(allowanceText({ used: 0, left: null })).toBeNull();
    expect(allowanceText(null)).toBeNull();
  });

  it("describes the flights, the fare and the stay", () => {
    const legs = [
      {
        label: "UA194",
        stops: 0,
        departure_time: "2027-09-13T16:35:00",
        arrival_time: "2027-09-14T12:30:00",
      },
      { label: "UA195", stops: 1, stop_airports: ["ORD"] },
    ];
    expect(detailFlights(week("2027-09-13", { legs }), SEARCH)).toEqual([
      {
        title: "Sep 13 · SFO → MUC",
        times: "4:35 PM – 12:30 PM +1 day",
        facts: "UA 194 · Nonstop",
      },
      {
        title: "Sep 21 · MUC → SFO",
        times: "Times not listed",
        facts: "UA 195 · 1 stop in ORD",
      },
    ]);
    const fare = {
      seller: "United",
      name: "Economy",
      seat: "unknown" as const,
      basic: false,
      sold_by_airline: true,
      changes: null,
      refunds: null,
    };
    expect(fareLine(fare)).toBe(
      "Direct from United, Economy · Seat selection not listed",
    );
    expect(
      fareLine({
        ...fare,
        seller: "Gotogate",
        name: null,
        sold_by_airline: false,
      }),
    ).toBe("Sold by Gotogate · Seat selection not listed");
    expect(fareLine(null)).toBeNull();
    expect(stayLine(HOTEL)).toBe("Sep 14–21 · 7 nights · 1 room");
  });

  it("names a saved week, within the server's 100 characters", () => {
    expect(
      weekName("Munich", { depart: "2027-09-08", back: "2027-09-16" }),
    ).toBe("Munich · Sep 8–16");
    expect(
      weekName("x".repeat(200), { depart: "2027-09-08", back: "2027-09-16" }),
    ).toHaveLength(100);
  });

  it("says what stays the same around a trip", () => {
    expect(keepsText(SEARCH)).toContain(
      "Keep your 8-night trip, travelers and hotel.",
    );
    expect(keepsText({ ...SEARCH, hotel: null })).toContain(
      "travelers and flight settings.",
    );
    expect(
      keepsText({
        ...SEARCH,
        hotel: { city: "Munich", rooms: 1, adults_per_room: 2 },
      }),
    ).toContain("travelers and hotel settings.");
  });
});

describe("the search form", () => {
  const filled = {
    ...emptyDraft(TODAY),
    origin: "sfo",
    destination: "MUC",
    city: "Munich",
  };
  const read = (over = {}, before: Comparison["search"] | null = null) =>
    readDraft({ ...filled, ...over }, before, TODAY);

  it("asks for the search it shows", () => {
    expect(read()).toMatchObject({
      search: {
        origin: "SFO",
        destination: "MUC",
        first_day: "2027-04-12",
        last_day: "2027-05-11",
        nights: 7,
        adults: 2,
        hotel: { city: "Munich", rooms: 1, adults_per_room: 2 },
      },
    });
    expect(read({ hotel: "off", rooms: "" })).toMatchObject({
      search: { hotel: null },
    });
    expect(read({ adults: "5", rooms: "2" })).toMatchObject({
      search: { hotel: { rooms: 2, adults_per_room: 3 } },
    });
  });

  it("reads exact dates as one departure", () => {
    expect(
      read({ exact: true, first: "2027-09-08", last: "2027-09-16" }),
    ).toMatchObject({
      search: { first_day: "2027-09-08", last_day: "2027-09-08", nights: 8 },
    });
  });

  it("gives back the search it was opened with, settings it doesn't show included", () => {
    expect(readDraft(draftOf(SEARCH, TODAY), SEARCH, TODAY)).toEqual({
      search: SEARCH,
    });
    const sample = {
      ...SEARCH,
      hotel: { city: "Munich", rooms: 1, adults_per_room: 2, min_stars: 4 },
    };
    expect(readDraft(draftOf(sample, TODAY), sample, TODAY)).toEqual({
      search: sample,
    });
  });

  it("shows a trip's airlines and stars, and leaves them with the old route", () => {
    const before = {
      ...SEARCH,
      hotel: { city: "Munich", rooms: 1, adults_per_room: 2, min_stars: 4 },
    };
    const draft = draftOf(before, TODAY);
    expect(keptFrom(before, draft)).toEqual({
      hotel: null,
      airlines: ["UA"],
      stars: 4,
    });
    expect(prefsText("Economy", draft.airlines)).toBe("Economy · Only United");
    expect(moveRoute(draft, { destination: "muc " }, () => null)).toEqual({
      ...draft,
      destination: "muc ",
    });
    const moved = moveRoute(draft, { destination: "CDG" }, () => "Paris");
    expect(keptFrom(before, moved)).toEqual({
      hotel: null,
      airlines: [],
      stars: null,
    });
    expect(readDraft(moved, before, TODAY)).toMatchObject({
      search: {
        flight_prefs: { airlines: [] },
        hotel: { city: "Paris", rooms: 1, adults_per_room: 2 },
      },
    });
    expect("min_stars" in (readDraft(moved, before, TODAY) as { search: { hotel: object } }).search.hotel).toBe(
      false,
    );
    expect(moveRoute(draft, { origin: "JFK" }, () => null)).toMatchObject({
      city: "Munich",
      airlines: [],
      stars: null,
    });
    const named = draftOf(SEARCH, TODAY);
    expect(keptFrom(SEARCH, { ...named, origin: "JFK" }).hotel).toBe(
      SEARCH.hotel?.name,
    );
    expect(moveRoute(named, { destination: "CDG" }, () => null).hotel).toBe(
      "sample",
    );
  });

  it("offers a limit of one stop as what it is priced like", () => {
    const one = {
      ...SEARCH,
      flight_prefs: { ...SEARCH.flight_prefs, stops_mode: "1-stop" },
    } as Comparison["search"];
    expect(draftOf(one, TODAY).stops).toBe("any");
  });

  it("moves an old search past the days gone by", () => {
    expect(draftOf(SEARCH, "2027-09-13")).toMatchObject({
      first: "2027-09-13",
      last: "2027-09-14",
    });
    expect(
      draftOf({ ...SEARCH, last_day: "2027-09-11", hotel: null }, "2027-09-20"),
    ).toMatchObject({
      exact: true,
      first: "2027-09-20",
      last: "2027-09-28",
      hotel: "off",
    });
  });

  const refusals: [object, string][] = [
    [{ origin: "" }, "Choose both airports."],
    [{ origin: "MUC" }, "Choose two different airports."],
    [{ first: "" }, "Enter both dates."],
    [{ exact: true, last: "" }, "Enter both dates."],
    [{ nights: "2" }, "Choose 3–14 nights away."],
    [{ nights: "4.5" }, "Choose 3–14 nights away."],
    [{ adults: "0" }, "Choose 1–9 adults."],
    [{ rooms: "0" }, "Choose 1–9 rooms."],
    [{ rooms: "3" }, "Allow 1–4 adults per room."],
    [{ city: " " }, "Enter the hotel's city."],
  ];
  for (const [over, problem] of refusals)
    it(`refuses ${JSON.stringify(over)}`, () => {
      expect(read(over)).toEqual({ problem });
    });

  it("keeps the window to what can be searched", () => {
    expect(windowProblem("2027-04-01", "2027-05-31", 7, TODAY)).toBe(
      "Select 1–60 departure days, including both dates.",
    );
    expect(windowProblem("2027-04-02", "2027-04-01", 7, TODAY)).toContain(
      "Select 1–60",
    );
    expect(windowProblem("2027-02-27", "2027-03-02", 7, TODAY)).toBe(
      "The first departure has passed.",
    );
    expect(windowProblem("2028-01-10", "2028-01-19", 7, TODAY)).toBe(
      "Prices don't reach that far yet. Depart by Jan 18, 2028.",
    );
    expect(windowProblem("2028-01-10", "2028-01-18", 7, TODAY)).toBeNull();
  });

  it("switches between exact dates and a window without losing the stay", () => {
    const exact = switchDates(filled, true);
    expect(exact).toMatchObject({ exact: true, last: "2027-04-19" });
    expect(switchDates({ ...exact, last: "2027-04-22" }, false)).toMatchObject({
      exact: false,
      nights: "10",
      last: "2027-05-11",
    });
    expect(switchDates({ ...exact, last: "" }, false)).toMatchObject({
      nights: "7",
    });
    expect(switchDates({ ...filled, first: "" }, true)).toMatchObject({
      exact: true,
      first: "",
    });
  });
});

it("recognises a trip's own comparison whatever its days, and no other", () => {
  expect(comparesTrip(comparison([]), START)).toBe(true);
  expect(comparesTrip({ search: { ...SEARCH, adults: 1 } }, START)).toBe(false);
  expect(comparesTrip({ search: { ...SEARCH, hotel: null } }, START)).toBe(
    false,
  );
});

describe("the trip page's link", () => {
  const trip = {
    status: "active",
    track_flights: true,
    depart_date: "2027-09-18",
    return_date: "2027-09-26",
    legs: [
      { origin: "SFO", destination: "MUC" },
      { origin: "MUC", destination: "SFO" },
    ],
    purchases: [],
  };
  it("is offered for a round trip with flights still to buy", () => {
    expect(offersNearby(trip, TODAY)).toBe(true);
  });
  const without: [string, object][] = [
    ["a paused trip", { status: "paused" }],
    ["a hotel-only trip", { track_flights: false }],
    ["a one-way trip", { return_date: null, legs: trip.legs.slice(0, 1) }],
    [
      "an open jaw",
      { legs: [trip.legs[0], { origin: "VIE", destination: "SFO" }] },
    ],
    ["something bought", { purchases: [{}] }],
    ["a weekend", { return_date: "2027-09-20" }],
    ["a day gone by", { depart_date: "2027-02-20", return_date: "2027-02-27" }],
    ["a day too far off", { depart_date: "2028-02-01", return_date: "2028-02-08" }],
  ];
  for (const [what, over] of without)
    it(`is left out for ${what}`, () => {
      expect(offersNearby({ ...trip, ...over }, TODAY)).toBe(false);
    });
});
