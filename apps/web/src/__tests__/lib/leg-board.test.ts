import {
  flightSeries,
  heroLabel,
  isPricing,
  groupingAction,
  separatedLeg,
  legRowState,
  needsBoardLoad,
  needsOneWayLoad,
  oneWayLoadKey,
  separateFare,
  compareText,
  boardComplete,
  carrierNames,
  optionCarriers,
  shownOption,
  priceColumnLabel,
  optionGroups,
  boardLoadText,
  priceOnRow,
  providerTag,
  ticketHeading,
  fareText,
  listNote,
  ticketPriceShown,
  twoTicketNote,
  pricingListText,
  shownBasisKey,
  withPick,
  routeChain,
  rowSummary,
  itinerarySteps,
  layoverMinutes,
  layoverText,
  otherDay,
  type LegBoard,
  type TripLegDetail,
  type TripTicketOut,
} from "@/lib/leg-board";

const option = (key: string, label = key) => ({ key, label, price: "1446.00", price_kind: "from", stops: 0 });
const board = (keys: string[], extra: Partial<LegBoard> = {}): LegBoard => ({
  created_at: "2027-05-01T06:00:00Z",
  stale: false,
  partial: false,
  one_way_listed: false,
  assumes_label: null,
  options: keys.map((k) => option(k)),
  ...extra,
});
const boardWithout = (key: string) => board([`not-${key}`]);

function leg(overrides: Partial<TripLegDetail> = {}): TripLegDetail {
  return {
    id: "leg-0",
    position: 0,
    origin: "SFO",
    destination: "NRT",
    depart_date: "2027-05-04",
    ticket_id: "t-0",
    picked_key: null,
    picked_label: null,
    board: board(["k", "j"]),
    ...overrides,
  };
}

function ticket(overrides: Partial<TripTicketOut> = {}): TripTicketOut {
  return { id: "t-0", position: 0, kind: "round_trip", leg_ids: ["leg-0", "leg-1"], status: "ok", ...overrides };
}

test.each([
  [{ picked_key: "k", picked_label: "UA837" }, { status: "ok" }, false, "picked"],
  [{ picked_key: null }, { status: "ok" }, false, "cheapest"],
  [{ picked_key: "k", board: boardWithout("k") }, { status: "pick_not_found" }, false, "pick_not_listed"],
  [{ picked_key: "k" }, { status: "pick_not_found" }, false, "picked"],
  [{ picked_key: "k" }, { status: "pricing" }, false, "pricing"],
  [{ picked_key: null, board: null }, { status: "pending" }, false, "pending"],
  [{ picked_key: null, board: null }, { status: "failed" }, false, "no_price"],
  [{ picked_key: null }, { status: "failed" }, false, "failed"],
  [{ picked_key: null, board: null }, { status: "paused" }, false, "no_price"],
  [{ picked_key: "k", board: board(["k"], { stale: true }) }, { status: "ok" }, false, "stale_return"],
  [{ picked_key: "k" }, { status: "ok" }, true, "bought"],
] as const)("legRowState %#", (legPart, ticketPart, bought, expected) => {
  expect(legRowState(leg(legPart as Partial<TripLegDetail>), ticket(ticketPart as Partial<TripTicketOut>), bought)).toBe(
    expected,
  );
});

test("a leg with no ticket yet is pending", () => {
  expect(legRowState(leg(), undefined, false)).toBe("pending");
});

test("row summaries use the design's copy", () => {
  expect(rowSummary(leg({ picked_label: "UA837" }), "picked")).toBe("UA837");
  expect(rowSummary(leg({ board: board(["2027-05-04:NH7"]) }), "cheapest")).toBe("Cheapest today: 2027-05-04:NH7");
  expect(rowSummary(leg({ board: null }), "cheapest")).toBe("Checking prices");
  expect(rowSummary(leg({ picked_label: "UA34" }), "pick_not_listed")).toBe("UA34 was not listed today");
  expect(rowSummary(leg({ picked_label: "UA34" }), "pricing")).toBe("UA34");
  expect(rowSummary(leg({ board: board(["NH7"]) }), "pricing")).toBe("Cheapest today: NH7");
  expect(rowSummary(leg({ board: null }), "pricing")).toBe("Checking prices");
  expect(rowSummary(leg(), "failed")).toBe("Couldn't price this. Try again");
  expect(rowSummary(leg(), "no_price")).toBe("No price today");
  expect(rowSummary(leg(), "pending")).toBe("Not priced yet");
  expect(rowSummary(leg({ board: board([], { stale: true, assumes_label: "UA837" }) }), "stale_return", "NH7")).toBe(
    "Updating for NH7",
  );
  expect(rowSummary(leg({ board: board([], { stale: true, assumes_label: "UA837" }) }), "stale_return")).toBe(
    "Updating for UA837",
  );
  expect(rowSummary(leg({ picked_label: "UA837" }), "bought")).toBe("UA837");
  expect(rowSummary(leg(), "bought")).toBe("Bought");
});

test("price column labels", () => {
  const outbound = leg();
  const inbound = leg({ id: "leg-1", position: 1 });
  expect(priceColumnLabel(ticket({ kind: "one_way", leg_ids: ["leg-0"] }), outbound, outbound.board ?? null)).toBe("Price");
  expect(priceColumnLabel(ticket(), outbound, outbound.board ?? null)).toBe("Round trip from");
  expect(priceColumnLabel(ticket(), inbound, board([], { assumes_label: "UA837" }))).toBe("Round trip total with UA837");
  expect(priceColumnLabel(ticket(), inbound, null)).toBe("Round trip total");
  expect(priceColumnLabel(ticket({ kind: "multi_city" }), inbound, null)).toBe("Total with your other flights");
});

test("provider tag names a fallback source on a round trip", () => {
  expect(providerTag(ticket({ provider: "skiplagged" }))).toBe("via Skiplagged today");
  expect(providerTag(ticket({ provider: "kiwi" }))).toBe("via Kiwi today, may be two tickets");
  expect(providerTag(ticket({ provider: "fast_flights" }))).toBeNull();
  expect(providerTag(ticket({ provider: null }))).toBeNull();
  expect(providerTag(ticket({ kind: "one_way", provider: "skiplagged" }))).toBeNull();
});

test("routeChain", () => {
  const roundTripLegs = [
    { origin: "SFO", destination: "NRT" },
    { origin: "NRT", destination: "SFO" },
  ];
  expect(routeChain(roundTripLegs)).toEqual(["SFO", "NRT", "SFO"]);
  expect(routeChain([{ origin: "SFO", destination: "NRT" }, { origin: "KIX", destination: "SFO" }])).toEqual([
    "SFO",
    "NRT",
    "KIX",
    "SFO",
  ]);
  expect(routeChain([])).toEqual([]);
});

test("heroLabel", () => {
  const picked = leg({ picked_key: "k" });
  expect(heroLabel([picked, picked], true)).toBe("Your pick, flights and hotel");
  expect(heroLabel([picked, leg()], true)).toBe("Cheapest right now, flights and hotel");
  expect(heroLabel([picked], false)).toBe("Your pick, flights");
  expect(heroLabel([], false)).toBe("Cheapest right now, flights");
});

test("flightSeries keeps every check with the trip's key, across a gap", () => {
  const history = [
    { id: "4", created_at: "2027-05-04", flight_basis_key: "k2" },
    { id: "3", created_at: "2027-05-03", flight_basis_key: "k2" },
    { id: "2", created_at: "2027-05-02", flight_basis_key: "k1" },
    { id: "1", created_at: "2027-05-01", flight_basis_key: "k2" },
  ];
  expect(flightSeries(history, "k2").map((s) => s.id)).toEqual(["4", "3", "1"]);
  expect(flightSeries(history, "k9")).toEqual([]);
  expect(flightSeries(history, null)).toEqual([]);
});

test("isPricing", () => {
  expect(isPricing([ticket(), ticket({ status: "pricing" })])).toBe(true);
  expect(isPricing([ticket({ status: "pending" })])).toBe(false);
  expect(isPricing([ticket()])).toBe(false);
});

test("groupingAction: split a shared ticket, join a separate one, nothing for a lone shared leg", () => {
  expect(groupingAction(ticket({ position: 0, leg_ids: ["a", "b"] }))).toBe("split");
  expect(groupingAction(ticket({ position: 1, leg_ids: ["b"] }))).toBe("join");
  expect(groupingAction(ticket({ position: 0, leg_ids: ["a"] }))).toBeNull();
  expect(groupingAction(undefined)).toBeNull();
});

test("separatedLeg is the first leg off the shared ticket", () => {
  const tickets = [ticket({ id: "t-0", position: 0, leg_ids: ["b"] }), ticket({ id: "t-1", position: 1, leg_ids: ["a"] })];
  const legs = [{ id: "a", ticket_id: "t-1" }, { id: "b", ticket_id: "t-0" }];
  expect(separatedLeg(legs, tickets)?.id).toBe("a");
  expect(separatedLeg([{ id: "b", ticket_id: "t-0" }], tickets)).toBeUndefined();
});

test("a multi-city leg's price is the total with the other flights", () => {
  const middle = leg({ id: "leg-1", position: 1 });
  const multi = ticket({ kind: "multi_city", leg_ids: ["leg-0", "leg-1", "leg-2"] });
  expect(priceColumnLabel(multi, leg(), leg().board ?? null)).toBe("Total with your other flights");
  expect(priceColumnLabel(multi, middle, null)).toBe("Total with your other flights");
});

test("paused and loading_board rows", () => {
  const multi = ticket({ kind: "multi_city" });
  expect(legRowState(leg({ picked_key: "k" }), multi, false, { paused: true })).toBe("paused");
  expect(legRowState(leg(), multi, true, { paused: true })).toBe("bought");
  expect(legRowState(leg(), multi, false, { loadingBoard: true })).toBe("loading_board");
  expect(legRowState(leg(), multi, false, { paused: true, loadingBoard: true })).toBe("paused");
  expect(rowSummary(leg(), "paused")).toBe("Flight prices for this trip are paused");
  expect(rowSummary(leg({ picked_label: "UA837" }), "loading_board")).toBe("UA837");
  expect(rowSummary(leg({ board: board(["NH7"]) }), "loading_board")).toBe("Cheapest today: NH7");
  expect(rowSummary(leg({ board: null }), "loading_board")).toBe("Finding flights");
});

test("a multi-city leg needs its board loaded when it is partial or stale", () => {
  const multi = ticket({ kind: "multi_city" });
  expect(needsBoardLoad(leg({ board: board(["k"], { partial: true }) }), multi)).toBe(true);
  expect(needsBoardLoad(leg({ board: board(["k"], { stale: true }) }), multi)).toBe(true);
  expect(needsBoardLoad(leg({ board: board(["k"]) }), multi)).toBe(false);
  expect(needsBoardLoad(leg({ board: board(["k"], { partial: true }) }), ticket())).toBe(false);
  expect(needsBoardLoad(leg({ board: null }), ticket())).toBe(false);
  expect(needsBoardLoad(leg({ board: null }), undefined)).toBe(false);
});

test("a multi-city leg not priced yet loads nothing: there is no snapshot to fill a board from", () => {
  const multi = ticket({ kind: "multi_city" });
  expect(needsBoardLoad(leg({ board: null }), multi)).toBe(false);
  expect(needsBoardLoad(leg({ board: undefined }), multi)).toBe(false);
  expect(needsBoardLoad(leg({ board: null }), ticket({ kind: "multi_city", status: "pending" }))).toBe(false);
  expect(
    needsBoardLoad(leg({ board: board(["k"], { partial: true }) }), ticket({ kind: "multi_city", status: "pending" })),
  ).toBe(false);
});

test("boardComplete", () => {
  expect(boardComplete(leg({ board: board(["k"]) }))).toBe(true);
  expect(boardComplete(leg({ board: board(["k"], { partial: true }) }))).toBe(false);
  expect(boardComplete(leg({ board: null }))).toBe(false);
});

test("only a flight on its own ticket carries the price on its row", () => {
  expect(priceOnRow(ticket({ kind: "one_way", leg_ids: ["leg-0"] }))).toBe(true);
  expect(priceOnRow(ticket())).toBe(false);
  expect(priceOnRow(ticket({ kind: "multi_city", leg_ids: ["a", "b", "c"] }))).toBe(false);
});

test("a ticket's price shows when every flight on it is priced", () => {
  const priced = ticket({ price: "860.00" });
  expect(ticketPriceShown(priced, ["cheapest", "picked"])).toBe("price");
  expect(ticketPriceShown(priced, ["picked", "loading_board", "stale_return"])).toBe("price");
  expect(ticketPriceShown(priced, ["picked", "pricing"])).toBe("pricing");
  expect(ticketPriceShown(ticket({ status: "pricing", price: "860.00" }), ["loading_board"])).toBe("price");
  expect(ticketPriceShown(ticket({ status: "pricing", price: null }), ["loading_board"])).toBe("pricing");
  expect(ticketPriceShown(priced, ["picked", "pick_not_listed"])).toBeNull();
  expect(ticketPriceShown(priced, ["failed", "failed"])).toBeNull();
  expect(ticketPriceShown(ticket({ price: null }), ["cheapest"])).toBeNull();
  expect(ticketPriceShown(undefined, ["cheapest"])).toBeNull();
  expect(ticketPriceShown(priced, [])).toBeNull();
});

test("a shared ticket's heading names the flights it covers", () => {
  const legs = [
    { id: "a", origin: "SFO", destination: "NRT" },
    { id: "b", origin: "NRT", destination: "KIX" },
    { id: "c", origin: "KIX", destination: "SFO" },
  ];
  expect(ticketHeading(ticket({ leg_ids: ["a", "b"] }), legs.slice(0, 2))).toBe("One ticket for both flights");
  expect(ticketHeading(ticket({ leg_ids: ["a", "b", "c"] }), legs)).toBe("One ticket for all 3 flights");
  expect(ticketHeading(ticket({ leg_ids: ["a", "c"] }), legs)).toBe("One ticket for SFO to NRT and KIX to SFO");
  expect(
    ticketHeading(ticket({ leg_ids: ["a", "b", "c"] }), [...legs, { id: "d", origin: "SFO", destination: "LAX" }]),
  ).toBe("One ticket for SFO to NRT, NRT to KIX and KIX to SFO");
});

test("rowSummary puts the airline before the flight numbers", () => {
  expect(rowSummary(leg({ picked_label: "UA837" }), "picked", null, "United")).toBe("United UA837");
  expect(rowSummary(leg({ board: board(["NH7"]) }), "cheapest", null, "ANA")).toBe("Cheapest today: ANA NH7");
  expect(rowSummary(leg({ board: board(["NH7"]) }), "pricing", null, "ANA")).toBe("Cheapest today: ANA NH7");
  expect(rowSummary(leg({ picked_label: "UA837" }), "loading_board", null, "United")).toBe("United UA837");
  expect(rowSummary(leg({ picked_label: "UA837" }), "bought", null, "United")).toBe("United UA837");
  expect(rowSummary(leg(), "failed", null, "United")).toBe("Couldn't price this. Try again");
});

test("the shown option is the pick, or the cheapest without one", () => {
  expect(shownOption(leg({ picked_key: "j" }))?.key).toBe("j");
  expect(shownOption(leg())?.key).toBe("k");
  expect(shownOption(leg({ picked_key: "gone" }))).toBeUndefined();
  expect(shownOption(leg({ board: null }))).toBeUndefined();
});

test("an option's carriers come from its list, else its segments, each once", () => {
  expect(optionCarriers({ carriers: ["sk", "LH", "SK"] })).toEqual(["SK", "LH"]);
  expect(optionCarriers({ carriers: [], segments: [{ carrier_code: "UA" }, { carrier_code: null }, { carrier_code: "UA" }] })).toEqual(["UA"]);
  expect(optionCarriers(undefined)).toEqual([]);
});

test("carrier names join with an ampersand", () => {
  const nameOf = (code: string) => ({ SK: "SAS", LH: "Lufthansa", UA: "United" })[code] ?? code;
  expect(carrierNames([], nameOf)).toBeNull();
  expect(carrierNames(["SK"], nameOf)).toBe("SAS");
  expect(carrierNames(["SK", "LH"], nameOf)).toBe("SAS & Lufthansa");
  expect(carrierNames(["SK", "LH", "UA"], nameOf)).toBe("SAS, Lufthansa & United");
});


describe("itinerary steps", () => {
  const flight = (from: string, to: string, dep: string | null, arr: string | null) => ({
    flight_number: `XX${from}`,
    departure_airport: from,
    arrival_airport: to,
    departure_time: dep,
    arrival_time: arr,
  });

  test("a layover comes from the two local times and their offsets", () => {
    expect(layoverMinutes("2027-08-21T11:50:00+02:00", "2027-08-21T13:00:00+02:00")).toBe(70);
    // Offsets differ across a time zone change at the same airport's clock: still exact.
    expect(layoverMinutes("2027-08-21T23:30-01:00", "2027-08-22T01:00+00:00")).toBe(30);
  });

  test("times without offsets are read on the same clock", () => {
    expect(layoverMinutes("2027-03-14T01:30:00", "2027-03-14T03:00:00")).toBe(90);
  });

  test("a missing time, mixed offsets or a gap that is not positive give no layover", () => {
    expect(layoverMinutes(null, "2027-08-21T13:00:00")).toBeNull();
    expect(layoverMinutes("2027-08-21T11:50:00", undefined)).toBeNull();
    expect(layoverMinutes("2027-08-21T11:50:00+02:00", "2027-08-21T13:00:00")).toBeNull();
    expect(layoverMinutes("2027-08-21T13:00:00", "2027-08-21T13:00:00")).toBeNull();
    expect(layoverMinutes("garbage", "2027-08-21T13:00:00")).toBeNull();
  });

  test("steps put each layover between its two flights", () => {
    const steps = itinerarySteps({
      segments: [
        flight("SFO", "CPH", "2027-08-20T16:35:00-07:00", "2027-08-21T11:50:00+02:00"),
        flight("CPH", "BER", "2027-08-21T13:00:00+02:00", "2027-08-21T14:00:00+02:00"),
      ],
    });
    expect(steps.map((s) => s.kind)).toEqual(["flight", "layover", "flight"]);
    expect(steps[1]).toEqual({ kind: "layover", minutes: 70, airport: "CPH", changeTo: null });
    expect(layoverText(steps[1] as Extract<(typeof steps)[number], { kind: "layover" }>)).toBe("1h 10m in CPH");
  });

  test("a layover without both times is left out", () => {
    const steps = itinerarySteps({ segments: [flight("SFO", "CPH", "2027-08-20T16:35:00", null), flight("CPH", "BER", null, null)] });
    expect(steps.map((s) => s.kind)).toEqual(["flight", "flight"]);
  });

  test("a change of airport is named", () => {
    const steps = itinerarySteps({
      segments: [flight("SFO", "LHR", "2027-08-20T16:35:00", "2027-08-21T11:00:00"), flight("LGW", "BER", "2027-08-21T13:30:00", null)],
    });
    const layover = steps[1] as Extract<(typeof steps)[number], { kind: "layover" }>;
    expect(layover).toEqual({ kind: "layover", minutes: 150, airport: "LHR", changeTo: "LGW" });
    expect(layoverText(layover)).toBe("2h 30m, change to LGW");
    expect(layoverText({ kind: "layover", minutes: 45, airport: "DEN", changeTo: null })).toBe("45m in DEN");
    expect(layoverText({ kind: "layover", minutes: 120, airport: "DEN", changeTo: null })).toBe("2h in DEN");
  });

  test("no option or no segments give no steps", () => {
    expect(itinerarySteps(undefined)).toEqual([]);
    expect(itinerarySteps({ segments: [] })).toEqual([]);
  });

  test("a time on another day than the leg names that day", () => {
    expect(otherDay("2027-08-21T11:50:00+02:00", "2027-08-20")).toBe("Sat");
    expect(otherDay("2027-08-20T16:35:00-07:00", "2027-08-20")).toBeNull();
    expect(otherDay(null, "2027-08-20")).toBeNull();
    expect(otherDay("bad", "2027-08-20")).toBeNull();
  });
});

describe("a multi-city leg's one-ticket and separate fares", () => {
  const multi = ticket({ kind: "multi_city", leg_ids: ["leg-0", "leg-1"] });
  const fare = (key: string, price_kind: string) => ({ ...option(key), price_kind });
  const mixed = (kinds: string[]): LegBoard => ({
    ...board([]),
    options: kinds.map((kind, i) => fare(`k${i}`, kind)),
  });

  test("one-ticket totals first, then the flights sold separately, each with its own price heading", () => {
    const groups = optionGroups(multi, leg(), mixed(["total", "total", "one_way"]));
    expect(groups.map((g) => [g.label, g.priceLabel, g.separate, g.options.map((o) => o.key)])).toEqual([
      ["2 flights on one ticket", "Total with your other flights", false, ["k0", "k1"]],
      ["1 flight sold separately", "One way", true, ["k2"]],
    ]);
  });

  test("before Matrix answers, the list is the separate fares alone", () => {
    const groups = optionGroups(multi, leg(), mixed(["one_way", "one_way"]));
    expect(groups.map((g) => [g.label, g.priceLabel])).toEqual([["2 flights sold separately", "One way"]]);
  });

  test("a list with only one kind of price keeps the plain heading", () => {
    expect(optionGroups(multi, leg(), mixed(["total"])).map((g) => [g.label, g.priceLabel])).toEqual([
      ["1 flight", "Total with your other flights"],
    ]);
    const oneWay = ticket({ kind: "one_way", leg_ids: ["leg-0"] });
    expect(optionGroups(oneWay, leg(), mixed(["one_way", "one_way"])).map((g) => [g.label, g.priceLabel])).toEqual([
      ["2 flights", "Price"],
    ]);
  });

  test("an empty list is one empty group", () => {
    expect(optionGroups(multi, leg(), null)).toEqual([
      { label: "0 flights", priceLabel: "Total with your other flights", separate: false, options: [] },
    ]);
  });

  test("what the list says while the one-ticket prices load, and when they fail", () => {
    expect(boardLoadText("loading", false)).toBe("Finding flights. This takes up to a minute");
    expect(boardLoadText("loading", true)).toBe("Getting prices on one ticket. This takes up to a minute");
    expect(boardLoadText("failed", false)).toBe("Couldn't load flights.");
    expect(boardLoadText("failed", true)).toBe("Couldn't get prices on one ticket.");
  });
});

test("a multi-city pick Matrix can't sell on one ticket says so", () => {
  const multi = ticket({ kind: "multi_city", leg_ids: ["leg-0", "leg-1"], status: "pick_not_found" });
  const separate = { ...option("k"), price_kind: "one_way" };
  const listed = leg({ picked_key: "k", picked_label: "F9 1234", board: { ...board([]), options: [separate] } });
  expect(legRowState(listed, multi, false)).toBe("not_on_one_ticket");
  expect(legRowState(leg({ picked_key: "k", board: boardWithout("k") }), multi, false)).toBe("not_on_one_ticket");
  expect(rowSummary(listed, "not_on_one_ticket")).toBe("F9 1234 isn't sold on one ticket with your other flights");
  // A pick Matrix did price stays a pick; one-way and round-trip tickets keep their own states.
  const total = leg({ picked_key: "k", board: { ...board([]), options: [{ ...option("k"), price_kind: "total" }] } });
  expect(legRowState(total, multi, false)).toBe("picked");
  expect(legRowState(leg({ picked_key: "k", board: boardWithout("k") }), ticket({ status: "pick_not_found" }), false)).toBe(
    "pick_not_listed",
  );
});


describe("flights sold separately on a two-flight ticket", () => {
  const multi = ticket({ kind: "multi_city", leg_ids: ["leg-0", "leg-1"], price: "12157.00" });
  const listed = (yes: boolean): LegBoard => ({ ...board(["k"]), one_way_listed: yes });

  test("opening a leg asks for one-way fares while any leg of the ticket has none", () => {
    const legs = [leg({ board: listed(true) }), leg({ id: "leg-1", board: listed(false) })];
    expect(needsOneWayLoad(multi, legs)).toBe(true);
    expect(needsOneWayLoad(multi, [legs[0], leg({ id: "leg-1", board: listed(true) })])).toBe(false);
    // A leg not priced yet has no board to list onto; other kinds of ticket have no one-ticket rows.
    expect(needsOneWayLoad(multi, [legs[0], leg({ id: "leg-1", board: null })])).toBe(false);
    expect(needsOneWayLoad(ticket(), legs)).toBe(false);
    expect(needsOneWayLoad(ticket({ kind: "multi_city", status: "pending" }), legs)).toBe(false);
    expect(needsOneWayLoad(undefined, legs)).toBe(false);
  });

  test("a new price check's boards are a new ask", () => {
    const before = [leg({ board: listed(false) })];
    const after = [leg({ board: { ...listed(false), created_at: "2027-05-02T06:00:00Z" } })];
    expect(oneWayLoadKey(multi, before)).not.toBe(oneWayLoadKey(multi, after));
  });

  test("a separate flight's two-ticket total breaks into the other flight's fare and compares with one ticket", () => {
    const tp = { ...option("tp"), price: "4214.00", price_kind: "one_way", separate_total: "13142.00" };
    expect(separateFare(tp, multi)).toEqual({ total: 13142, otherFare: 8928, difference: 985 });
    // No one-ticket price to compare with while it is being priced, or when the pick isn't on one ticket.
    expect(separateFare(tp, { ...multi, status: "pricing" })?.difference).toBeNull();
    expect(separateFare(tp, { ...multi, status: "pick_not_found", price: null })?.difference).toBeNull();
    expect(separateFare({ ...tp, separate_total: null }, multi)).toBeNull();
    expect(separateFare({ ...tp, price_kind: "total" }, multi)).toBeNull();
  });

  test("the comparison with one ticket", () => {
    expect(compareText(985, "$985")).toBe("$985 more than one ticket");
    expect(compareText(-120, "$120")).toBe("$120 less than one ticket");
    expect(compareText(0, "$0")).toBe("Same as one ticket");
  });

  test("the separate group's heading says two tickets once the totals are known", () => {
    const rows: LegBoard = {
      ...board([]),
      options: [
        { ...option("k0"), price_kind: "total" },
        { ...option("k1"), price_kind: "one_way", separate_total: "13142.00" },
      ],
    };
    expect(optionGroups(multi, leg(), rows).map((g) => g.priceLabel)).toEqual([
      "Total with your other flights",
      "Total on two tickets",
    ]);
  });
});

test("while pricing, only a list priced for another pick says it is updating", () => {
  const pricing = ticket({ status: "pricing" });
  const stale = leg({ board: board(["k"], { stale: true }) });
  expect(pricingListText(leg(), pricing)).toBe(null);
  expect(pricingListText(stale, pricing, "NH7")).toBe("Getting return prices for NH7. This takes a few seconds");
  expect(pricingListText(stale, pricing)).toBe("Getting return prices for your new pick. This takes a few seconds");
  expect(pricingListText(stale, ticket())).toBe(null);
  expect(pricingListText(leg(), ticket({ status: "pricing", kind: "one_way" }))).toBe(null);
  expect(pricingListText(leg(), ticket({ status: "pricing", kind: "multi_city" }))).toBe(
    "Getting prices with your new pick. This takes up to a minute",
  );
  expect(pricingListText(leg(), undefined)).toBe(null);
});

test("while pricing, a stale return names no flight unless one is picked", () => {
  const stale = board(["k"], { stale: true });
  expect(legRowState(leg({ board: stale }), ticket({ status: "pricing" }), false)).toBe("stale_return");
  expect(legRowState(leg({ board: stale, picked_key: "k" }), ticket({ status: "pricing" }), false)).toBe("pricing");
});

test("withPick shows a pick on its leg only", () => {
  const trip = { name: "T", legs: [leg({ id: "a" }), leg({ id: "b" })] };
  const picked = withPick(trip, "a", "k");
  expect(picked.name).toBe("T");
  expect(picked.legs[0].picked_key).toBe("k");
  expect(picked.legs[0].picked_label).toBe("k");
  expect(picked.legs[1]).toBe(trip.legs[1]);
  expect(withPick(trip, "a", "gone").legs[0].picked_label).toBe("gone");
  expect(withPick(picked, "a", null).legs[0].picked_label).toBe(null);
  expect(withPick<{ legs?: TripLegDetail[] }>({}, "a", "k").legs?.length).toBe(0);
});

test("the verdict and chart keep the last flights until the new pick has a check", () => {
  const history = [{ flight_basis_key: "old" }];
  expect(shownBasisKey(history, "new", "old", true)).toBe("old");
  expect(shownBasisKey([{ flight_basis_key: "new" }, ...history], "new", "old", true)).toBe("new");
  expect(shownBasisKey(history, "new", "old", false)).toBe("new");
  expect(shownBasisKey(history, "new", null, true)).toBe("new");
  expect(shownBasisKey(history, null, "old", true)).toBe(null);
});

const twoTickets = {
  total: "1162",
  savings: "191",
  flights: [
    { leg_id: "leg-0", key: "a", label: "BA284", price: "563", carriers: ["BA"] },
    { leg_id: "leg-1", key: "b", label: "BA285", price: "599", carriers: [] },
  ],
};

test("two cheaper tickets are named with their prices and what they save", () => {
  const note = (over: Partial<TripTicketOut>) =>
    twoTicketNote(ticket(over), (amount) => `$${amount}`, (code) => (code === "BA" ? "British Airways" : code));
  expect(note({ two_tickets: twoTickets })).toEqual({
    headline: "$191 less on two tickets: $1162",
    detail: "British Airways BA284 for $563 and BA285 for $599, each booked one-way",
    legId: "leg-1",
  });
  expect(note({ two_tickets: { ...twoTickets, savings: null } })?.headline).toBe("$1162 on two tickets");
  expect(note({})).toBe(null);
});

test("picked flights sold only on two tickets are not called missing", () => {
  const gone = leg({ picked_key: "k", board: boardWithout("k") });
  const unsold = ticket({ status: "pick_not_found", two_tickets: twoTickets });
  expect(legRowState(gone, unsold, false)).toBe("not_on_one_ticket");
  expect(legRowState(gone, { ...unsold, two_tickets: null }, false)).toBe("pick_not_listed");
});

test("a Kiwi round trip is not called one ticket", () => {
  const legs = [leg(), leg({ id: "leg-1", origin: "NRT", destination: "SFO" })];
  expect(ticketHeading(ticket({ provider: "kiwi" }), legs)).toBe("Both flights");
  expect(ticketHeading(ticket({ provider: "fast_flights" }), legs)).toBe("One ticket for both flights");
});

describe("SearchApi tickets", () => {
  const usd = (amount: string) => `$${amount}`;
  const fare = { seller: "United", name: "Business", seat: "free" as const, basic: false, sold_by_airline: true };

  test("the fare names its seller and whether a seat is included", () => {
    expect(fareText(ticket({ fare }), usd)).toBe("United Business, seat selection included");
    expect(fareText(ticket({ fare: { ...fare, name: null, seat: "unknown" } }), usd)).toBe("United, seat selection not listed");
    expect(fareText(ticket({ fare: { ...fare, name: "Base Business", seat: "fee" } }), usd)).toBe(
      "United Base Business, seat selection costs extra",
    );
    expect(fareText(ticket({ status: "failed", fare }), usd)).toBeNull();
    expect(fareText(ticket(), usd)).toBeNull();
    expect(fareText(ticket({ fare: { ...fare, left_out_price: "10758" } }), usd)).toBe(
      "United Business, seat selection included. Your settings leave out a $10758 fare",
    );
    expect(fareText(undefined, usd)).toBeNull();
  });

  test("a ticket with no allowed fare says what was left out and which setting adds it", () => {
    const basic = { ...fare, name: "Basic Economy", seat: "fee" as const, basic: true, left_out_price: "880" };
    expect(fareText(ticket({ status: "no_fare", price: null, fare: basic }), usd)).toBe(
      "No fare fits your settings today. The cheapest left out is United Basic Economy for $880. To track it, include basic fares in Flight Preferences",
    );
    const agency = { ...basic, seller: "eDreams", name: null, sold_by_airline: false, left_out_price: null };
    expect(fareText(ticket({ status: "no_fare", price: null, fare: agency }), usd)).toBe(
      "No fare fits your settings today. The cheapest left out is eDreams. To track it, include basic fares and travel agencies in Flight Preferences",
    );
  });

  test("an unpicked row with no allowed fare says so; a picked one keeps its flight", () => {
    const none = ticket({ status: "no_fare", price: null });
    expect(legRowState(leg(), none, false)).toBe("no_fare");
    expect(rowSummary(leg(), "no_fare")).toBe("No price for your fare settings today");
    expect(legRowState(leg({ picked_key: "k", picked_label: "k" }), none, false)).toBe("picked");
  });

  test("the cheapest row shows the flight the price is for, not the lowest listed one", () => {
    const priced = leg({ board: board(["k", "j"]) });
    priced.board!.options![1].priced = true;
    expect(shownOption(priced)?.key).toBe("j");
    expect(rowSummary(priced, "cheapest")).toBe("Cheapest today: j");
  });

  test("lists say their prices are the lowest from any seller", () => {
    expect(listNote(ticket({ provider: "searchapi" }))).toMatch(/^Lowest price from any seller/);
    expect(listNote(ticket({ provider: "kiwi" }))).toBeNull();
    const multi = ticket({ kind: "multi_city", provider: "searchapi" });
    expect(priceColumnLabel(multi, leg(), board(["k"]))).toBe("One ticket from");
    expect(providerTag(ticket({ kind: "round_trip", provider: "searchapi" }))).toBeNull();
  });
});
