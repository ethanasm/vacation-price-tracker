import {
  flightSeries,
  heroLabel,
  isPricing,
  groupingAction,
  separatedLeg,
  legRowState,
  needsBoardLoad,
  boardComplete,
  priceColumnLabel,
  providerTag,
  routeChain,
  rowSummary,
  type LegBoard,
  type TripLegDetail,
  type TripTicketOut,
} from "@/lib/leg-board";

const option = (key: string, label = key) => ({ key, label, price: "1446.00", price_kind: "from", stops: 0 });
const board = (keys: string[], extra: Partial<LegBoard> = {}): LegBoard => ({
  created_at: "2027-05-01T06:00:00Z",
  stale: false,
  partial: false,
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
  expect(rowSummary(leg({ board: null }), "cheapest")).toBe("Cheapest today:");
  expect(rowSummary(leg({ picked_label: "UA34" }), "pick_not_listed")).toBe("UA34 was not listed today");
  expect(rowSummary(leg({ picked_label: "UA34" }), "pricing")).toBe("UA34");
  expect(rowSummary(leg(), "pricing")).toBe("Pricing");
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
  expect(providerTag(ticket({ provider: "kiwi" }))).toBe("via Kiwi today");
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

test("flightSeries keeps the newest unbroken run with the trip's key", () => {
  const history = [
    { id: "4", created_at: "2027-05-04", flight_basis_key: "k2" },
    { id: "3", created_at: "2027-05-03", flight_basis_key: "k2" },
    { id: "2", created_at: "2027-05-02", flight_basis_key: "k1" },
    { id: "1", created_at: "2027-05-01", flight_basis_key: "k2" },
  ];
  expect(flightSeries(history, "k2").map((s) => s.id)).toEqual(["4", "3"]);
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
  expect(rowSummary(leg(), "loading_board")).toBe("Finding flights");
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
