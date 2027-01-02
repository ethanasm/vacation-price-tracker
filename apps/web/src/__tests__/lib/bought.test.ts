import type { Purchase, TripDetail } from "@/lib/api";
import { budgetLines, costLines, paymentsNote, remainingAlert, sideFacts, soldName } from "@/lib/bought";

const hotel = { id: "p1", kind: "hotel", price: "1850.25" } as Purchase;
const trip = (over: Record<string, unknown> = {}) =>
  ({
    depart_date: "2027-09-18",
    return_date: "2027-09-26",
    adults: 2,
    flight_prefs: { cabin: "business" },
    hotel_prefs: { rooms: 1, check_in: "2027-09-19", check_out: "2027-09-26" },
    notification_prefs: { threshold_type: "trip_total", threshold_value: "3600", notify_without_threshold: false, email_enabled: true },
    alert: { threshold_type: "flight_total", threshold_value: "1749.75" },
    purchases: [hotel],
    ...over,
  }) as unknown as TripDetail;
const prefs = (over: Record<string, unknown>) => ({ notification_prefs: { ...trip().notification_prefs, ...over } });

it("names what each side is for", () => {
  expect(sideFacts(trip(), "flight")).toBe("Sep 18–26 · 2 adults · Business");
  expect(sideFacts(trip(), "hotel")).toBe("Sep 19–26 · 7 nights · 1 room");
  expect(sideFacts(trip({ hotel_prefs: { rooms: 2 } }), "hotel")).toBe("Sep 18–26 · 8 nights · 2 rooms");
  expect(sideFacts(trip({ return_date: null, adults: 1, flight_prefs: null }), "flight")).toBe("Sep 18 · 1 adult · Economy");
});

it("counts what is paid toward a whole-trip budget only", () => {
  expect(budgetLines(trip())).toEqual([
    { label: "Already paid", amount: "$1,850.25" },
    { label: "Trip budget", amount: "$3,600" },
  ]);
  const paidOnly = [{ label: "Already paid", amount: "$1,850.25" }];
  expect(budgetLines(trip(prefs({ threshold_type: "flight_total" })))).toEqual(paidOnly);
  expect(budgetLines(trip(prefs({ notify_without_threshold: true })))).toEqual(paidOnly);
  expect(budgetLines(trip(prefs({ email_enabled: false })))).toEqual(paidOnly);
  expect(budgetLines(trip(prefs({ threshold_value: "0" })))).toEqual(paidOnly);
  expect(budgetLines(trip({ purchases: [] }))).toEqual([]);
});

it("lists added costs, and what the trip comes to once every price is known", () => {
  const receipt = (estimated_total: string | null, costs = ["80.5"]) => ({
    receipt: { extra_costs: costs.map((amount, i) => ({ id: `e${i}`, label: "Train", amount })), estimated_total },
  });
  const open = { complete: true, allBought: false };
  expect(costLines(trip({ purchases: [], ...receipt("3750.5") }), open)).toEqual([
    { label: "Train", amount: "$80.50" },
    { label: "Estimated total", amount: "$3,750.50" },
  ]);
  const labels = (over: Record<string, unknown>, state = open) => costLines(trip(over), state).map(({ label }) => label);
  expect(labels(receipt("3670", []))).toEqual(["Already paid", "Trip budget", "Estimated total"]);
  expect(labels(receipt("3750"), { ...open, complete: false })).toEqual(["Already paid", "Trip budget", "Train"]);
  expect(labels({ purchases: [], ...receipt("3670", []) })).toEqual([]);
  expect(labels({ receipt: null })).toEqual(["Already paid", "Trip budget"]);
  expect(labels(receipt("3750"), { complete: true, allBought: true })).toEqual(["Train", "Estimated total"]);
  expect(labels(receipt("3670", []), { complete: true, allBought: true })).toEqual([]);
});

it("says what is still watched", () => {
  expect(remainingAlert(trip(), "on")).toBe("Flights under $1,749.75");
  expect(remainingAlert(trip({ alert: { threshold_type: "hotel_total", threshold_value: "900" } }), "on")).toBe("Hotel under $900");
  expect(remainingAlert(trip({ alert: { threshold_type: "trip_total", threshold_value: "900" } }), "on")).toBe("Trip under $900");
  expect(remainingAlert(trip({ alert: { threshold_type: "flight_total", threshold_value: null } }), "on")).toBe("Watching for price drops");
  expect(remainingAlert(trip(), "paused")).toBe("Price checks paused");
  expect(remainingAlert(trip(), "over")).toBe("Price checks ended");
  expect(remainingAlert(trip({ alert: null }), "on")).toBeNull();
  expect(remainingAlert(trip({ alert: null, purchases: [{ ...hotel, price: "3600" }] }), "on")).toBe("Alerts off · Budget used up");
  expect(remainingAlert(trip({ purchases: [] }), "on")).toBeNull();
});

it("says what paying changed", () => {
  expect(paymentsNote(trip(), false)).toBe("Payments count toward your $3,600 budget. Only unbought items get price checks.");
  expect(paymentsNote(trip(prefs({ threshold_type: "hotel_total" })), false)).toBe("Only unbought items get price checks.");
  expect(paymentsNote(trip(), true)).toBe("Everything is bought, so price checks have stopped.");
});

it("spaces flight numbers, never a hotel's name", () => {
  expect(soldName("flight", "United UA194 + UA195 / B61234")).toBe("United UA 194 + UA 195 / B6 1234");
  expect(soldName("hotel", "Hotel AB12")).toBe("Hotel AB12");
});
