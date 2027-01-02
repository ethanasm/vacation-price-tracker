import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pausedFlightsLine,
  flightSeries,
  anyFlightPicked,
  isPricing,
  groupingAction,
  ticketTripTotal,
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
  routeLine,
  rowSummary,
  itinerarySteps,
  layoverMinutes,
  layoverText,
  otherDay,
  type LegBoard,
  type TripLegDetail,
  type TripTicketOut,
} from '../leg-board';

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

const ROW_STATE_CASES = [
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
] as const;

ROW_STATE_CASES.forEach(([legPart, ticketPart, bought, expected], index) => {
  test(`legRowState ${index}`, () => {
    assert.equal(
      legRowState(leg(legPart as Partial<TripLegDetail>), ticket(ticketPart as Partial<TripTicketOut>), bought),
      expected,
    );
  });
});

test("a leg with no ticket yet is pending", () => {
  assert.equal(legRowState(leg(), undefined, false), "pending");
});

test("row summaries use the design's copy", () => {
  assert.equal(rowSummary(leg({ picked_label: "UA837" }), "picked"), "UA837");
  assert.equal(rowSummary(leg({ board: board(["2027-05-04:NH7"]) }), "cheapest"), "Cheapest today: 2027-05-04:NH7");
  assert.equal(rowSummary(leg({ board: null }), "cheapest"), "Checking prices");
  assert.equal(rowSummary(leg({ picked_label: "UA34" }), "pick_not_listed"), "UA34 was not listed today");
  assert.equal(rowSummary(leg({ picked_label: "UA34" }), "pricing"), "UA34");
  assert.equal(rowSummary(leg({ board: board(["NH7"]) }), "pricing"), "Cheapest today: NH7");
  assert.equal(rowSummary(leg({ board: null }), "pricing"), "Checking prices");
  assert.equal(rowSummary(leg(), "failed"), "Couldn't price this. Try again");
  assert.equal(rowSummary(leg(), "no_price"), "No price today");
  assert.equal(rowSummary(leg(), "pending"), "Not priced yet");
  assert.equal(rowSummary(leg({ board: board([], { stale: true, assumes_label: "UA837" }) }), "stale_return", "NH7"), 
    "Updating for NH7",
  );
  assert.equal(rowSummary(leg({ board: board([], { stale: true, assumes_label: "UA837" }) }), "stale_return"), 
    "Updating for UA837",
  );
  assert.equal(rowSummary(leg({ picked_label: "UA837" }), "bought"), "UA837");
  assert.equal(rowSummary(leg(), "bought"), "Bought");
});

test("price column labels", () => {
  const outbound = leg();
  const inbound = leg({ id: "leg-1", position: 1 });
  assert.equal(priceColumnLabel(ticket({ kind: "one_way", leg_ids: ["leg-0"] }), outbound, outbound.board ?? null), "Price");
  assert.equal(priceColumnLabel(ticket(), outbound, outbound.board ?? null), "Round trip from");
  assert.equal(priceColumnLabel(ticket(), inbound, board([], { assumes_label: "UA837" })), "Round trip total with UA837");
  assert.equal(priceColumnLabel(ticket(), inbound, null), "Round trip total");
  assert.equal(priceColumnLabel(ticket({ kind: "multi_city" }), inbound, null), "Total with your other flights");
});

test("routeChain", () => {
  const roundTripLegs = [
    { origin: "SFO", destination: "NRT" },
    { origin: "NRT", destination: "SFO" },
  ];
  assert.deepEqual(routeChain(roundTripLegs), ["SFO", "NRT", "SFO"]);
  assert.deepEqual(routeChain([{ origin: "SFO", destination: "NRT" }, { origin: "KIX", destination: "SFO" }]), [
    "SFO",
    "NRT",
    "KIX",
    "SFO",
  ]);
  assert.deepEqual(routeChain([]), []);
});

test("anyFlightPicked", () => {
  const picked = leg({ picked_key: "k" });
  assert.equal(anyFlightPicked([picked, picked]), true);
  assert.equal(anyFlightPicked([picked, leg()]), true);
  assert.equal(anyFlightPicked([leg(), leg()]), false);
  assert.equal(anyFlightPicked([]), false);
});

test("flightSeries keeps every check with the trip's key, across a gap", () => {
  const history = [
    { id: "4", created_at: "2027-05-04", flight_basis_key: "k2" },
    { id: "3", created_at: "2027-05-03", flight_basis_key: "k2" },
    { id: "2", created_at: "2027-05-02", flight_basis_key: "k1" },
    { id: "1", created_at: "2027-05-01", flight_basis_key: "k2" },
  ];
  assert.deepEqual(flightSeries(history, "k2").map((s) => s.id), ["4", "3", "1"]);
  assert.deepEqual(flightSeries(history, "k9"), []);
  assert.deepEqual(flightSeries(history, null), []);
});

test("isPricing", () => {
  assert.equal(isPricing([ticket(), ticket({ status: "pricing" })]), true);
  assert.equal(isPricing([ticket({ status: "pending" })]), false);
  assert.equal(isPricing([ticket()]), false);
});

test("routeLine: the legs' chain when on, else origin and destination with the trip's arrow", () => {
  const legs = [
    { origin: 'SFO', destination: 'NRT' },
    { origin: 'KIX', destination: 'SFO' },
  ];
  const round = { origin_airport: 'SFO', destination_code: 'NRT', return_date: '2027-05-18', legs };
  assert.equal(routeLine(round, true), 'SFO → NRT → KIX → SFO');
  assert.equal(routeLine(round, false), 'SFO ↔ NRT');
  assert.equal(routeLine({ ...round, return_date: null }, false), 'SFO → NRT');
  assert.equal(routeLine({ ...round, legs: [] }, true), 'SFO ↔ NRT');
});

test("groupingAction: split a shared ticket, join a separate one, nothing for a lone shared leg", () => {
  assert.equal(groupingAction(ticket({ position: 0, leg_ids: ["a", "b"] })), "split");
  assert.equal(groupingAction(ticket({ position: 1, leg_ids: ["b"] })), "join");
  assert.equal(groupingAction(ticket({ position: 0, leg_ids: ["a"] })), null);
  assert.equal(groupingAction(undefined), null);
});

test("separatedLeg is the first leg off the shared ticket", () => {
  const tickets = [ticket({ id: "t-0", position: 0, leg_ids: ["b"] }), ticket({ id: "t-1", position: 1, leg_ids: ["a"] })];
  const legs = [{ id: "a", ticket_id: "t-1" }, { id: "b", ticket_id: "t-0" }];
  assert.equal(separatedLeg(legs, tickets)?.id, "a");
  assert.equal(separatedLeg([{ id: "b", ticket_id: "t-0" }], tickets), undefined);
});

test("ticketTripTotal: any tracked side without a price means no total", () => {
  assert.equal(ticketTripTotal(1446, 900, { trackFlights: true, trackHotels: true }), 2346);
  assert.equal(ticketTripTotal(1446, 900, { trackFlights: true, trackHotels: false }), 1446);
  // An alert is held to this, so it keeps its cents.
  assert.equal(ticketTripTotal(1820.1, 1850.2, { trackFlights: true, trackHotels: true }), 3670.3);
  assert.equal(ticketTripTotal(1446, null, { trackFlights: true, trackHotels: false }), 1446);
  assert.equal(ticketTripTotal(1446, null, { trackFlights: true, trackHotels: true }), null);
  assert.equal(ticketTripTotal(null, 900, { trackFlights: true, trackHotels: true }), null);
  assert.equal(ticketTripTotal(null, 0, { trackFlights: true, trackHotels: false }), null);
  assert.equal(ticketTripTotal(null, 900, { trackFlights: false, trackHotels: true }), 900);
  assert.equal(ticketTripTotal(null, null, { trackFlights: false, trackHotels: true }), null);
});

test("a multi-city leg's price is for one ticket with the other flights", () => {
  const multi = ticket({ kind: "multi_city", leg_ids: ["leg-0", "leg-1", "leg-2"] });
  assert.equal(priceColumnLabel(multi, leg(), leg().board ?? null), "One ticket from");
  assert.equal(priceColumnLabel(multi, leg({ id: "leg-2", position: 2 }), null), "Total with your other flights");
});

test("pausedFlightsLine gives the last price and its date, in the viewer's day", () => {
  // 23:59 on Dec 12 on the viewer's clock, whatever day it is in UTC.
  const lateOnTheTwelfth = new Date(2026, 11, 12, 23, 59).toISOString();
  assert.deepEqual(
    pausedFlightsLine({ last_flight_price: "1476.59", last_flight_price_at: lateOnTheTwelfth }),
    { title: "Flight prices for this trip are paused", detail: "Last price $1,477 on Dec 12" },
  );
  assert.deepEqual(pausedFlightsLine({ last_flight_price: null, last_flight_price_at: null }), {
    title: "Flight prices for this trip are paused",
    detail: null,
  });
  assert.deepEqual(pausedFlightsLine({ last_flight_price: "900.00", last_flight_price_at: null }), {
    title: "Flight prices for this trip are paused",
    detail: "Last price $900",
  });
});

test("only a flight on its own ticket carries the price on its row", () => {
  assert.equal(priceOnRow(ticket({ kind: "one_way", leg_ids: ["leg-0"] })), true);
  assert.equal(priceOnRow(ticket()), false);
  assert.equal(priceOnRow(ticket({ kind: "multi_city", leg_ids: ["a", "b", "c"] })), false);
});

test("a ticket's price shows when every flight on it is priced", () => {
  const priced = ticket({ price: "860.00" });
  assert.equal(ticketPriceShown(priced, ["cheapest", "picked", "stale_return"]), "price");
  assert.equal(ticketPriceShown(priced, ["picked", "pricing"]), "pricing");
  assert.equal(ticketPriceShown(ticket({ status: "pricing", price: "860.00" }), ["pricing"]), "price");
  assert.equal(ticketPriceShown(ticket({ status: "pricing", price: null }), ["cheapest"]), "pricing");
  assert.equal(ticketPriceShown(priced, ["picked", "pick_not_listed"]), null);
  assert.equal(ticketPriceShown(priced, ["failed", "failed"]), null);
  assert.equal(ticketPriceShown(ticket({ price: null }), ["cheapest"]), null);
  assert.equal(ticketPriceShown(undefined, ["cheapest"]), null);
  assert.equal(ticketPriceShown(priced, []), null);
});

test("a shared ticket's heading names the flights it covers", () => {
  const legs = [
    { id: "a", origin: "SFO", destination: "NRT" },
    { id: "b", origin: "NRT", destination: "KIX" },
    { id: "c", origin: "KIX", destination: "SFO" },
  ];
  assert.equal(ticketHeading(ticket({ leg_ids: ["a", "b"] }), legs.slice(0, 2)), "One ticket for both flights");
  assert.equal(ticketHeading(ticket({ leg_ids: ["a", "b", "c"] }), legs), "One ticket for all 3 flights");
  assert.equal(ticketHeading(ticket({ leg_ids: ["a", "c"] }), legs), "One ticket for SFO to NRT and KIX to SFO");
  assert.equal(
    ticketHeading(ticket({ leg_ids: ["a", "b", "c"] }), [...legs, { id: "d", origin: "SFO", destination: "LAX" }]),
    "One ticket for SFO to NRT, NRT to KIX and KIX to SFO",
  );
});

test("rowSummary puts the airline before the flight numbers", () => {
  assert.equal(rowSummary(leg({ picked_label: "UA837" }), "picked", null, "United"), "United UA837");
  assert.equal(rowSummary(leg({ board: board(["NH7"]) }), "cheapest", null, "ANA"), "Cheapest today: ANA NH7");
  assert.equal(rowSummary(leg({ board: board(["NH7"]) }), "pricing", null, "ANA"), "Cheapest today: ANA NH7");
  assert.equal(rowSummary(leg({ picked_label: "UA837" }), "bought", null, "United"), "United UA837");
  assert.equal(rowSummary(leg(), "failed", null, "United"), "Couldn't price this. Try again");
});

test("the shown option is the pick, or the cheapest without one", () => {
  assert.equal(shownOption(leg({ picked_key: "j" }))?.key, "j");
  assert.equal(shownOption(leg({ board: board(["k", "j"]) }))?.key, "k");
  assert.equal(shownOption(leg({ picked_key: "gone" })), undefined);
});

test("an option's carriers come from its list, else its segments, each once", () => {
  assert.deepEqual(optionCarriers({ carriers: ["sk", "LH", "SK"] }), ["SK", "LH"]);
  assert.deepEqual(optionCarriers({ carriers: [], segments: [{ carrier_code: "UA" }, { carrier_code: "UA" }] }), ["UA"]);
  assert.deepEqual(optionCarriers(undefined), []);
});

test("carrier names join with an ampersand", () => {
  const nameOf = (code: string) => ({ SK: "SAS", LH: "Lufthansa", UA: "United" })[code] ?? code;
  assert.equal(carrierNames([], nameOf), null);
  assert.equal(carrierNames(["SK", "LH"], nameOf), "SAS & Lufthansa");
  assert.equal(carrierNames(["SK", "LH", "UA"], nameOf), "SAS, Lufthansa & United");
});

// itinerary steps
const flight = (from: string, to: string, dep: string | null, arr: string | null) => ({
  flight_number: `XX${from}`,
  departure_airport: from,
  arrival_airport: to,
  departure_time: dep,
  arrival_time: arr,
});

test("a layover comes from the two local times and their offsets", () => {
  assert.equal(layoverMinutes("2027-08-21T11:50:00+02:00", "2027-08-21T13:00:00+02:00"), 70);
  // Offsets differ across a time zone change at the same airport's clock: still exact.
  assert.equal(layoverMinutes("2027-08-21T23:30-01:00", "2027-08-22T01:00+00:00"), 30);
});

test("times without offsets are read on the same clock", () => {
  assert.equal(layoverMinutes("2027-03-14T01:30:00", "2027-03-14T03:00:00"), 90);
});

test("a missing time, mixed offsets or a gap that is not positive give no layover", () => {
  assert.equal(layoverMinutes(null, "2027-08-21T13:00:00"), null);
  assert.equal(layoverMinutes("2027-08-21T11:50:00", undefined), null);
  assert.equal(layoverMinutes("2027-08-21T11:50:00+02:00", "2027-08-21T13:00:00"), null);
  assert.equal(layoverMinutes("2027-08-21T13:00:00", "2027-08-21T13:00:00"), null);
  assert.equal(layoverMinutes("garbage", "2027-08-21T13:00:00"), null);
});

test("steps put each layover between its two flights", () => {
  const steps = itinerarySteps({
    segments: [
      flight("SFO", "CPH", "2027-08-20T16:35:00-07:00", "2027-08-21T11:50:00+02:00"),
      flight("CPH", "BER", "2027-08-21T13:00:00+02:00", "2027-08-21T14:00:00+02:00"),
    ],
  });
  assert.deepEqual(steps.map((s) => s.kind), ["flight", "layover", "flight"]);
  assert.deepEqual(steps[1], { kind: "layover", minutes: 70, airport: "CPH", changeTo: null });
  assert.equal(layoverText(steps[1] as Extract<(typeof steps)[number], { kind: "layover" }>), "1h 10m in CPH");
});

test("a layover without both times is left out", () => {
  const steps = itinerarySteps({ segments: [flight("SFO", "CPH", "2027-08-20T16:35:00", null), flight("CPH", "BER", null, null)] });
  assert.deepEqual(steps.map((s) => s.kind), ["flight", "flight"]);
});

test("a change of airport is named", () => {
  const steps = itinerarySteps({
    segments: [flight("SFO", "LHR", "2027-08-20T16:35:00", "2027-08-21T11:00:00"), flight("LGW", "BER", "2027-08-21T13:30:00", null)],
  });
  const layover = steps[1] as Extract<(typeof steps)[number], { kind: "layover" }>;
  assert.deepEqual(layover, { kind: "layover", minutes: 150, airport: "LHR", changeTo: "LGW" });
  assert.equal(layoverText(layover), "2h 30m, change to LGW");
  assert.equal(layoverText({ kind: "layover", minutes: 45, airport: "DEN", changeTo: null }), "45m in DEN");
  assert.equal(layoverText({ kind: "layover", minutes: 120, airport: "DEN", changeTo: null }), "2h in DEN");
});

test("no option or no segments give no steps", () => {
  assert.deepEqual(itinerarySteps(undefined), []);
  assert.deepEqual(itinerarySteps({ segments: [] }), []);
});

test("a time on another day than the leg names that day", () => {
  assert.equal(otherDay("2027-08-21T11:50:00+02:00", "2027-08-20"), "Sat");
  assert.equal(otherDay("2027-08-20T16:35:00-07:00", "2027-08-20"), null);
  assert.equal(otherDay(null, "2027-08-20"), null);
  assert.equal(otherDay("bad", "2027-08-20"), null);
});

test("a multi-city pick that isn't sold on one ticket says so", () => {
  const multi = ticket({ kind: "multi_city", leg_ids: ["leg-0", "leg-1"], status: "pick_not_found" });
  const missing = leg({ picked_key: "k", picked_label: "F9 1234", board: boardWithout("k") });
  assert.equal(legRowState(missing, multi, false), "not_on_one_ticket");
  assert.equal(rowSummary(missing, "not_on_one_ticket"), "F9 1234 isn't sold on one ticket with your other flights");
  // A listed pick stays a pick; one-way and round-trip tickets keep their own states.
  const total = leg({ picked_key: "k", board: { ...board([]), options: [{ ...option("k"), price_kind: "total" }] } });
  assert.equal(legRowState(total, multi, false), "picked");
  assert.equal(
    legRowState(leg({ picked_key: "k", board: boardWithout("k") }), ticket({ status: "pick_not_found" }), false),
    "pick_not_listed",
  );
});

test("while pricing, only a list priced for another pick says it is updating", () => {
  const pricing = ticket({ status: "pricing" });
  const stale = leg({ board: board(["k"], { stale: true }) });
  assert.equal(pricingListText(leg(), pricing), null);
  assert.equal(pricingListText(stale, pricing, "NH7"), "Getting prices with NH7. This usually takes under 30 seconds");
  assert.equal(pricingListText(stale, pricing), "Getting prices with your new pick. This usually takes under 30 seconds");
  assert.equal(pricingListText(stale, ticket()), null);
  assert.equal(pricingListText(leg(), ticket({ status: "pricing", kind: "one_way" })), null);
  // Picking the last flight changes no list, on a multi-city ticket either.
  assert.equal(pricingListText(leg(), ticket({ status: "pricing", kind: "multi_city" })), null);
  assert.equal(
    listNote(stale, ticket({ status: "failed" }), false),
    "Couldn't get prices with your new pick. These are from before it.",
  );
  assert.equal(pricingListText(leg(), undefined), null);
});

test("while pricing, a stale return names no flight unless one is picked", () => {
  const stale = board(["k"], { stale: true });
  assert.equal(legRowState(leg({ board: stale }), ticket({ status: "pricing" }), false), "stale_return");
  assert.equal(legRowState(leg({ board: stale, picked_key: "k" }), ticket({ status: "pricing" }), false), "pricing");
});

test("withPick shows a pick on its leg only", () => {
  const trip = { name: "T", legs: [leg({ id: "a" }), leg({ id: "b" })] };
  const picked = withPick(trip, "a", "k");
  assert.equal(picked.name, "T");
  assert.equal(picked.legs[0].picked_key, "k");
  assert.equal(picked.legs[0].picked_label, "k");
  assert.equal(picked.legs[1], trip.legs[1]);
  assert.equal(withPick(trip, "a", "gone").legs[0].picked_label, "gone");
  assert.equal(withPick(picked, "a", null).legs[0].picked_label, null);
  assert.equal(withPick<{ legs?: TripLegDetail[] }>({}, "a", "k").legs?.length, 0);
});

test("the verdict and chart keep the last flights until the new pick has a check", () => {
  const history = [{ flight_basis_key: "old" }];
  assert.equal(shownBasisKey(history, "new", "old", true), "old");
  assert.equal(shownBasisKey([{ flight_basis_key: "new" }, ...history], "new", "old", true), "new");
  assert.equal(shownBasisKey(history, "new", "old", false), "new");
  assert.equal(shownBasisKey(history, "new", null, true), "new");
  assert.equal(shownBasisKey(history, null, "old", true), null);
});

const usd = (amount: string) => `$${amount}`;
const fare = { seller: "United", name: "Business", seat: "free" as const, basic: false, sold_by_airline: true };

test("the fare names its seller and whether a seat is included", () => {
  assert.equal(fareText(ticket({ fare }), usd), "United Business, seat selection included");
  assert.equal(fareText(ticket({ fare: { ...fare, name: null, seat: "unknown" } }), usd), "United, seat selection not listed");
  assert.equal(fareText(ticket({ fare: { ...fare, name: "Base Business", seat: "fee" } }), usd), "United Base Business, seat selection costs extra");
  assert.equal(fareText(ticket({ status: "failed", fare }), usd), null);
  assert.equal(fareText(ticket({ status: "pricing" }), usd), "Checking who sells these flights at your fare settings");
  assert.equal(fareText(ticket(), usd), null);
  assert.equal(
    fareText(ticket({ fare: { ...fare, left_out_price: "10758" } }), usd),
    "United Business, seat selection included. Your settings leave out a $10758 fare",
  );
  assert.equal(fareText(undefined, usd), null);
});

test("a ticket with no allowed fare says what was left out and which setting adds it", () => {
  const basic = { ...fare, name: "Basic Economy", seat: "fee" as const, basic: true, left_out_price: "880" };
  assert.equal(fareText(ticket({ status: "no_fare", price: null, fare: basic }), usd), "No fare fits your settings today. The cheapest left out is United Basic Economy for $880. To track it, include basic fares in Flight Preferences");
  const agency = { ...basic, seller: "eDreams", name: null, sold_by_airline: false, left_out_price: null };
  assert.equal(fareText(ticket({ status: "no_fare", price: null, fare: agency }), usd), "No fare fits your settings today. The cheapest left out is eDreams. To track it, include basic fares and travel agencies in Flight Preferences");
});

test("an unpicked row with no allowed fare says so; a picked one keeps its flight", () => {
  const none = ticket({ status: "no_fare", price: null });
  assert.equal(legRowState(leg(), none, false), "no_fare");
  assert.equal(rowSummary(leg(), "no_fare"), "No price for your fare settings today");
  assert.equal(legRowState(leg({ picked_key: "k", picked_label: "k" }), none, false), "picked");
});

test("the cheapest row shows the flight the price is for, not the lowest listed one", () => {
  const priced = leg({ board: board(["k", "j"]) });
  priced.board!.options![1].priced = true;
  assert.equal(shownOption(priced)?.key, "j");
  assert.equal(rowSummary(priced, "cheapest"), "Cheapest today: j");
});

test("lists say their prices are the lowest from any seller", () => {
  const search = ticket({ provider: "searchapi", price: "900" });
  assert.match(listNote(leg({ board: board(["k"]) }), search, false) ?? '', /^“From” is the lowest price from any seller/);
  const known = board(["k", "j"]);
  known.options!.forEach((option) => {
      option.fare_price = "950";
    });
  assert.deepEqual(optionPrice(known.options![1], leg({ picked_key: "k", board: known }), search, false), { price: "950", from: false });
  assert.equal(listNote(leg({ picked_key: "k", board: known }), search, false), null);
  assert.equal(listNote(leg({ board: board(["k"]) }), ticket({ provider: "kiwi" }), false), null);
  const multi = ticket({ kind: "multi_city", provider: "searchapi" });
  assert.equal(priceColumnLabel(multi, leg(), board(["k"])), "One ticket");
});

test("flightsCount says how many flights a list has", () => {
  assert.equal(flightsCount(board(["k", "j"])), "2 flights");
  assert.equal(flightsCount(board(["k"])), "1 flight");
  assert.equal(flightsCount(null), "0 flights");
});

test('a cheaper fare the settings leave out is named with the reason', () => {
  const usd = (amount: string) => `$${amount}`;
  const fare = { seller: 'United', name: 'First', seat: 'free' as const, basic: false, sold_by_airline: true };
  const text = (other: object) => fareText(ticket({ fare: { ...fare, left_out_price: '2756', left_out: { ...fare, ...other } } }), usd);
  const start = 'United First, seat selection included. Your settings leave out ';
  assert.equal(text({ name: 'Base First', seat: 'fee', basic: true }), `${start}United Base First for $2756, where seat selection costs extra`);
  assert.equal(text({ name: 'Basic', seat: 'none', basic: true }), `${start}United Basic for $2756, which has no seat selection`);
  assert.equal(text({ name: 'Basic', seat: 'unknown', basic: true }), `${start}United Basic for $2756, a basic fare`);
  assert.equal(text({ seller: 'eDreams', name: null, sold_by_airline: false }), `${start}eDreams for $2756, a travel agency's fare`);
});

test("the flight the ticket is priced for shows the ticket's price, and the others read from", () => {
  const search = ticket({ provider: 'searchapi', price: '3096' });
  const picked = leg({ picked_key: 'k', picked_label: 'k', board: board(['k', 'j']) });
  const [k, j] = picked.board!.options!;
  assert.deepEqual(optionPrice(k, picked, search, false), { price: '3096', from: false });
  assert.deepEqual(optionPrice(j, picked, search, false), { price: j.price, from: true });
  assert.deepEqual(optionPrice(k, picked, search, true), { price: k.price, from: true });
  assert.deepEqual(optionPrice(k, picked, { ...search, status: 'pricing', price: null }, false), { price: k.price, from: true });
  assert.deepEqual(optionPrice(k, picked, { ...search, status: 'no_fare', price: null }, false), { price: k.price, from: true });
  const open = leg({ board: board(['k', 'j']) });
  open.board!.options![1].priced = true;
  assert.deepEqual(open.board!.options!.map((o) => optionPrice(o, open, search, false).from), [true, false]);
  assert.deepEqual(optionPrice(k, picked, ticket({ provider: 'kiwi', price: '3096' }), false), { price: k.price, from: false });
});
