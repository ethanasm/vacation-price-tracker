import {
  flightSeries,
  allFlightsPicked,
  anyFlightPicked,
  isPricing,
  groupingAction,
  separatedLeg,
  legRowState,
  carrierNames,
  optionCarriers,
  shownOption,
  priceColumnLabel,
  flightsCount,
  priceOnRow,
  ticketHeading,
  fareText,
  listNote,
  optionPrice,
  ticketPriceShown,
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

test("allFlightsPicked", () => {
  const picked = leg({ picked_key: "k" });
  expect(allFlightsPicked([picked, picked])).toBe(true);
  expect(allFlightsPicked([picked, leg()])).toBe(false);
  expect(allFlightsPicked([])).toBe(false);
});

test("anyFlightPicked", () => {
  const picked = leg({ picked_key: "k" });
  expect(anyFlightPicked([picked, picked])).toBe(true);
  expect(anyFlightPicked([picked, leg()])).toBe(true);
  expect(anyFlightPicked([leg(), leg()])).toBe(false);
  expect(anyFlightPicked([])).toBe(false);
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

test("a multi-city leg's price is for one ticket with the other flights", () => {
  const middle = leg({ id: "leg-1", position: 1 });
  const multi = ticket({ kind: "multi_city", leg_ids: ["leg-0", "leg-1", "leg-2"] });
  expect(priceColumnLabel(multi, leg(), leg().board ?? null)).toBe("One ticket from");
  expect(priceColumnLabel(multi, middle, null)).toBe("Total with your other flights");
});

test("only a flight on its own ticket carries the price on its row", () => {
  expect(priceOnRow(ticket({ kind: "one_way", leg_ids: ["leg-0"] }))).toBe(true);
  expect(priceOnRow(ticket())).toBe(false);
  expect(priceOnRow(ticket({ kind: "multi_city", leg_ids: ["a", "b", "c"] }))).toBe(false);
});

test("a ticket's price shows when every flight on it is priced", () => {
  const priced = ticket({ price: "860.00" });
  expect(ticketPriceShown(priced, ["cheapest", "picked"])).toBe("price");
  expect(ticketPriceShown(priced, ["picked", "cheapest", "stale_return"])).toBe("price");
  expect(ticketPriceShown(priced, ["picked", "pricing"])).toBe("pricing");
  expect(ticketPriceShown(ticket({ status: "pricing", price: "860.00" }), ["picked"])).toBe("price");
  expect(ticketPriceShown(ticket({ status: "pricing", price: null }), ["picked"])).toBe("pricing");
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
  expect(rowSummary(leg({ picked_label: "UA837" }), "pricing", null, "United")).toBe("United UA837");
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

test("a multi-city pick that isn't sold on one ticket says so", () => {
  const multi = ticket({ kind: "multi_city", leg_ids: ["leg-0", "leg-1"], status: "pick_not_found" });
  const missing = leg({ picked_key: "k", picked_label: "F9 1234", board: boardWithout("k") });
  expect(legRowState(missing, multi, false)).toBe("not_on_one_ticket");
  expect(rowSummary(missing, "not_on_one_ticket")).toBe("F9 1234 isn't sold on one ticket with your other flights");
  // A listed pick stays a pick; one-way and round-trip tickets keep their own states.
  const total = leg({ picked_key: "k", board: { ...board([]), options: [{ ...option("k"), price_kind: "total" }] } });
  expect(legRowState(total, multi, false)).toBe("picked");
  expect(legRowState(leg({ picked_key: "k", board: boardWithout("k") }), ticket({ status: "pick_not_found" }), false)).toBe(
    "pick_not_listed",
  );
});

test("while pricing, only a list priced for another pick says it is updating", () => {
  const pricing = ticket({ status: "pricing" });
  const stale = leg({ board: board(["k"], { stale: true }) });
  expect(pricingListText(leg(), pricing)).toBe(null);
  expect(pricingListText(stale, pricing, "NH7")).toBe("Getting prices with NH7. This usually takes under 30 seconds");
  expect(pricingListText(stale, pricing)).toBe("Getting prices with your new pick. This usually takes under 30 seconds");
  expect(pricingListText(stale, ticket())).toBe(null);
  expect(pricingListText(leg(), ticket({ status: "pricing", kind: "one_way" }))).toBe(null);
  // Picking the last flight changes no list, on a multi-city ticket either.
  expect(pricingListText(leg(), ticket({ status: "pricing", kind: "multi_city" }))).toBe(null);
  expect(listNote(stale, ticket({ status: "failed" }), false)).toBe(
    "Couldn't get prices with your new pick. These are from before it.",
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
    expect(fareText(ticket({ status: "pricing" }), usd)).toBe("Checking who sells these flights at your fare settings");
    expect(fareText(ticket(), usd)).toBeNull();
    expect(fareText(ticket({ fare: { ...fare, left_out_price: "10758" } }), usd)).toBe(
      "United Business, seat selection included. Your settings leave out a $10758 fare",
    );
    expect(fareText(undefined, usd)).toBeNull();
  });

  test.each([
    [{ name: "Base Business", seat: "fee" as const, basic: true }, "United Base Business for $10758, where seat selection costs extra"],
    [{ name: "Basic", seat: "none" as const, basic: true }, "United Basic for $10758, which has no seat selection"],
    [{ name: "Basic", seat: "unknown" as const, basic: true }, "United Basic for $10758, a basic fare"],
    [{ seller: "eDreams", name: null, sold_by_airline: false }, "eDreams for $10758, a travel agency's fare"],
  ])("a cheaper fare the settings leave out is named with the reason", (other, text) => {
    const leftOut = { ...fare, left_out_price: "10758", left_out: { ...fare, ...other } };
    expect(fareText(ticket({ fare: leftOut }), usd)).toBe(
      `United Business, seat selection included. Your settings leave out ${text}`,
    );
  });

  test("the flight the ticket is priced for shows the ticket's price, and the others read from", () => {
    const search = ticket({ provider: "searchapi", price: "3096" });
    const picked = leg({ picked_key: "k", picked_label: "k", board: board(["k", "j"]) });
    const [k, j] = picked.board!.options!;
    expect(optionPrice(k, picked, search, false)).toEqual({ price: "3096", from: false });
    expect(optionPrice(j, picked, search, false)).toEqual({ price: j.price, from: true });
    // While a pick saves, or when its fare is not known, only the list's price is.
    expect(optionPrice(k, picked, search, true)).toEqual({ price: k.price, from: true });
    expect(optionPrice(k, picked, { ...search, status: "pricing", price: null }, false)).toEqual({ price: k.price, from: true });
    expect(optionPrice(k, picked, { ...search, status: "no_fare", price: null }, false)).toEqual({ price: k.price, from: true });
    // Nothing picked: the price is for the flight marked priced.
    const open = leg({ board: board(["k", "j"]) });
    open.board!.options![1].priced = true;
    expect(open.board!.options!.map((o) => optionPrice(o, open, search, false).from)).toEqual([true, false]);
    expect(optionPrice(k, picked, ticket({ provider: "kiwi", price: "3096" }), false)).toEqual({ price: k.price, from: false });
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
    const search = ticket({ provider: "searchapi", price: "900" });
    expect(listNote(leg({ board: board(["k"]) }), search, false)).toMatch(/^“From” is the lowest price from any seller/);
    // Every fare is known: nothing says from.
    const known = board(["k", "j"]);
    known.options!.forEach((option) => {
      option.fare_price = "950";
    });
    expect(optionPrice(known.options![1], leg({ picked_key: "k", board: known }), search, false)).toEqual({ price: "950", from: false });
    expect(listNote(leg({ picked_key: "k", board: known }), search, false)).toBeNull();
    expect(listNote(leg({ board: board(["k"]) }), ticket({ provider: "kiwi" }), false)).toBeNull();
    const multi = ticket({ kind: "multi_city", provider: "searchapi" });
    expect(priceColumnLabel(multi, leg(), board(["k"]))).toBe("One ticket");
    expect(priceColumnLabel(ticket({ provider: "searchapi" }), leg(), board(["k"]))).toBe("Round trip");
  });
});

test("flightsCount says how many flights a list has", () => {
  expect(flightsCount(board(["k", "j"]))).toBe("2 flights");
  expect(flightsCount(board(["k"]))).toBe("1 flight");
  expect(flightsCount(null)).toBe("0 flights");
});
