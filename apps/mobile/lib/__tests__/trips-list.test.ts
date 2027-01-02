// The same cases as apps/web/src/__tests__/lib/trips-list.test.ts; keep the two in step.
import { it } from "node:test";
import assert from "node:assert/strict";
import { activeText, comparisonRow, pacificTime, tripRoute, tripRow } from "../trips-list";

const NOW = new Date("2027-01-02T20:00:00Z");
const trip = (change: Record<string, unknown> = {}) =>
  ({
    id: "t1",
    name: "Munich",
    origin_airport: "SFO",
    destination_code: "MUC",
    depart_date: "2027-09-18",
    return_date: "2027-09-26",
    status: "active",
    track_flights: true,
    track_hotels: true,
    total_price: "3670.00",
    last_refreshed: "2027-01-02T13:05:00Z",
    receipt: { tracked_total: "3670", estimated_total: "3750", next_check_at: "2027-01-03T13:00:00Z", extra_costs: [] },
    purchases: [],
    ...change,
  }) as never as Parameters<typeof tripRow>[0];
const insight = (...prices: number[]) =>
  ({ verdict: { points: prices.map((price) => ({ price })) } }) as never as Parameters<typeof tripRow>[1];
const row = (change = {}, seen?: Parameters<typeof tripRow>[1]) => tripRow(trip(change), seen, NOW);
const both = [{ kind: "flight", price: "800" }, { kind: "hotel", price: "390" }];

it("says what a tracked trip costs, how it moved and when it is checked", () => {
  assert.deepEqual(row({}, insight(3730, 3670)), {
    month: "Sep",
    day: "18",
    name: "Munich",
    route: "SFO → MUC · Sep 18–26",
    status: "Flights + Hotel",
    tone: "plain",
    schedule: "Next check Jan 3, 5 AM",
    change: { text: "↓ $60", up: false, spoken: "Down $60" },
    price: "$3,670",
    about: "Tracked · $3,750 est.",
    done: false,
    missing: false,
  });
  assert.deepEqual(row({}, insight(3600, 3670)).change, { text: "↑ $70", up: true, spoken: "Up $70" });
});

it("leaves the change out unless it is the shown price's", () => {
  for (const seen of [insight(), insight(3670), insight(3670, 3670), insight(3800, 3700), undefined])
    assert.equal(row({}, seen).change, null);
  for (const change of [{ status: "paused" }, { purchases: [both[0]] }, { last_refreshed: "2026-12-30T13:00:00Z" }])
    assert.equal(row(change, insight(3730, 3670)).change, null);
});

for (const [_, change, wanted] of [
  ["late", { last_refreshed: "2026-12-30T13:00:00Z" }, { status: "Check delayed", tone: "warm", schedule: "Retry Jan 3, 5 AM", about: "Last known" }],
  ["failed", { status: "error" }, { status: "Check delayed" }],
  ["paused", { status: "paused" }, { status: "Paused", schedule: "Checks stopped", about: "Last known" }],
  ["over", { status: "expired" }, { status: "Ended", schedule: "Checks complete", about: "Last known" }],
  ["without a price", { total_price: null, receipt: null }, { status: "No quote yet", price: "—", about: "Waiting for a price", schedule: "Checked Jan 2, 5:05 AM" }],
  ["paused without a price", { status: "paused", total_price: null, receipt: null }, { status: "Paused", price: "—", about: "No price yet", schedule: "Checks stopped" }],
  ["over without a price", { status: "expired", total_price: null, receipt: null }, { status: "Ended", price: "—", about: "No price", schedule: "Checks complete" }],
  ["never checked", { total_price: null, receipt: null, last_refreshed: null }, { schedule: "Not checked yet" }],
  ["half bought", { purchases: [both[0]], receipt: null, total_price: "1850" }, { status: "Hotel", about: "Remaining · $800 paid" }],
  ["bought", { purchases: both }, { status: "Booked", tone: "good", schedule: "Checks complete", price: "$1,190", about: "Paid", done: true }],
  ["as estimated", { receipt: { tracked_total: "3670", estimated_total: "3670" } }, { about: "Tracked" }],
  ["one way", { return_date: null }, { route: "SFO → MUC · Sep 18" }],
] as [string, Record<string, unknown>, object][])
  it(`a trip that is ${_}`, () => {
  assert.partialDeepStrictEqual(row(change), wanted);
});

it("names the route", () => {
  const leg = (origin: string, destination: string) => ({ origin, destination });
  const route = (...legs: object[]) => tripRoute(trip({ legs }));
  assert.equal(route(leg("SFO", "MUC"), leg("MUC", "SFO")), "SFO → MUC");
  assert.equal(route(leg("SFO", "VIE"), leg("VIE", "LHR"), leg("LHR", "SFO")), "SFO → VIE → LHR → SFO");
  assert.equal(route(leg("SFO", "VIE"), leg("LHR", "SFO"), leg("SFO", "DEN")), "SFO → VIE → LHR → SFO → DEN");
  assert.equal(tripRoute(trip({ track_flights: false })), "Hotel only");
  assert.equal(tripRoute(trip({ track_flights: false, purchases: both })), "SFO → MUC");
});

it("counts the trips in use", () => {
  const trips = [trip(), trip({ status: "paused" }), trip({ status: "error" })];
  const plan = (change: object) => ({ subscriptions_enabled: true, trips_allowed: 3, state: "subscribed", until: null, ...change }) as never;
  assert.equal(activeText(trips, null), "2 active");
  assert.equal(activeText(trips, plan({ state: "free" })), "2 active");
  assert.equal(activeText(trips, plan({})), "2 of 3 active");
  assert.equal(activeText(trips, plan({ state: "trial", trips_allowed: 1, until: "2027-01-15T20:00:00Z" })), "2 of 1 active · Trial ends Jan 15");
});

it("leads back to the last date comparison", () => {
  const made = (status: string, destination = "MUC") => ({ status, search: { destination, first_day: "2027-09-11", last_day: "2027-10-10" } }) as never;
  const place = (code: string) => (code === "MUC" ? "Munich" : null);
  assert.equal(comparisonRow(null, place), null);
  assert.equal(comparisonRow(made("running"), place)?.title, "Checking your dates");
  assert.deepEqual(comparisonRow(made("done"), place), { title: "Last date comparison", about: "Munich · Sep 11 – Oct 10" });
  assert.ok(comparisonRow(made("done", "XXX"), place)?.about?.includes("XXX"));
});

it("writes times as Pacific", () => {
  assert.equal(pacificTime("2027-07-01T12:00:00Z"), "Jul 1, 5 AM");
  assert.equal(pacificTime("2027-07-01T12:30:00Z"), "Jul 1, 5:30 AM");
});
