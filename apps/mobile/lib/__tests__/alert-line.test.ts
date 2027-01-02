import { test } from "node:test";
import assert from "node:assert/strict";
import {
  alertDraft,
  alertEditProblem,
  alertFieldLabel,
  alertGap,
  alertListLine,
  alertPrefs,
  alertPrices,
  alertSummary,
  parseAlertPrice,
  type PriceAlert,
} from "../alert-line";

const same: typeof assert.deepEqual = assert.deepEqual;

const PRICES = { total: 14_758, flight: 900, hotel: null };
const total = (threshold_value: string | null): PriceAlert => ({ threshold_type: "trip_total", threshold_value });

test("the summary names what the alert waits for", () => {
  same(alertSummary(null), "No price alert");
  same(alertSummary(total(null)), "Alert me on any drop");
  same(alertSummary(total("15000.00")), "Alert me below $15,000");
  same(alertSummary(total("185.25")), "Alert me below $185.25");
  same(alertSummary({ threshold_type: "flight_total", threshold_value: "900" }), "Alert me when flights are below $900");
  same(alertSummary({ threshold_type: "hotel_total" }), "Alert me when the hotel drops");
  same(alertFieldLabel("hotel_total"), "Alert me when the hotel is below");
});

test("the gap compares the watched price with the alert", () => {
  same(alertGap(total("15000"), PRICES), { text: "$242 below your alert", reached: true });
  same(alertGap(total("14000"), PRICES, { named: true }), { text: "$758 above your $14,000 alert", reached: false });
  same(alertGap(total("14758"), PRICES), { text: "At your alert", reached: true });
  same(alertGap(total("14757.75"), PRICES, { named: true }), { text: "Just above your $14,757.75 alert", reached: false });
  same(alertGap(total("14758.25"), PRICES, { named: true }), { text: "Just below your $14,758.25 alert", reached: true });
  same(alertGap({ threshold_type: "flight_total", threshold_value: "899.75" }, PRICES), { text: "Flights just above your alert", reached: false });
  same(alertListLine(total("185.25"), { ...PRICES, total: null }), { text: "Alert below $185.25", reached: false });
  same(alertGap({ threshold_type: "flight_total", threshold_value: "900" }, PRICES), {
    text: "Flights at your alert",
    reached: true,
  });
});

test("there is no gap for any drop, no alert or no price", () => {
  same(alertGap(total("0"), PRICES), null);
  same(alertGap(null, PRICES), null);
  same(alertGap({ threshold_type: "hotel_total", threshold_value: "500" }, PRICES), null);
});

test("the list shows the alert price while there is no price", () => {
  same(alertListLine(total("15000"), PRICES), { text: "$242 below your $15,000 alert", reached: true });
  same(alertListLine(total("15000"), { ...PRICES, total: null }), { text: "Alert below $15,000", reached: false });
  same(alertListLine(total(null), PRICES), null);
});

test("a typed price may have a dollar sign, commas and cents", () => {
  same(parseAlertPrice(" $15,000 "), 15_000);
  same(parseAlertPrice("899.50"), 899.5);
  same(parseAlertPrice("185,25"), 185.25);
  for (const bad of ["", "0", "-5", "abc", "1.234", "999999999"]) same(parseAlertPrice(bad), null);
});

test("a total with one of two sides missing is no total", () => {
  const partial = { total: 900, flight: 900, hotel: null };
  same(alertPrices(partial, { trackFlights: true, trackHotels: true }).total, null);
  same(alertPrices(partial, { trackFlights: true, trackHotels: false }).total, 900);
  same(alertPrices({ total: 1200, flight: 900, hotel: 300 }, { trackFlights: true, trackHotels: true }).total, 1200);
});

const prefs = (threshold_type: "trip_total" | "flight_total" | "hotel_total", threshold_value: string) => ({
  threshold_type,
  threshold_value,
});

test("the editor starts from the alert in force, else the saved one", () => {
  const start = alertDraft({ alert: total("15000.00") });
  same([start.type, start.price], ["trip_total", "15000"]);
  const saved = alertDraft({ alert: null, notification_prefs: prefs("flight_total", "900.50") });
  same([saved.type, saved.price], ["flight_total", "900.5"]);
  same(alertDraft({ alert: null, notification_prefs: null }).price, "");
});

test("with a side bought and no alert left, it watches the side still open", () => {
  const draft = alertDraft({
    alert: null,
    notification_prefs: prefs("flight_total", "900"),
    purchases: [{ kind: "flight", price: "850" }],
  });
  same([draft.type, draft.price], ["hotel_total", ""]);
  same(alertPrefs(draft, { kind: "below", price: 500 }), {
    threshold_type: "hotel_total",
    threshold_value: 500,
    notify_without_threshold: false,
    email_enabled: true,
  });
  // Turning it off keeps the flight alert for an undo.
  same(alertPrefs(draft, { kind: "off" }).threshold_type, "flight_total");
});

test("a change saves as the trip's notification prefs", () => {
  const draft = alertDraft({ alert: total("15000"), notification_prefs: prefs("trip_total", "15000.00") });
  const saved = (threshold_value: number, notify_without_threshold: boolean, email_enabled: boolean) => ({
    threshold_type: "trip_total",
    threshold_value,
    notify_without_threshold,
    email_enabled,
  });
  same(alertPrefs(draft, { kind: "below", price: 14_500 }), saved(14_500, false, true));
  same(alertPrefs(draft, { kind: "any" }), saved(0, true, true));
  same(alertPrefs(draft, { kind: "off" }), saved(15_000, false, false));
});

test("after a purchase a change is still the trip's budget, so an undo brings it back", () => {
  const draft = alertDraft({
    alert: { threshold_type: "hotel_total", threshold_value: "2999.90" },
    notification_prefs: prefs("trip_total", "15000"),
    purchases: [{ kind: "flight", price: "12000.10" }],
  });
  same([draft.type, draft.price], ["hotel_total", "2999.9"]);
  const saved = alertPrefs(draft, { kind: "below", price: 2_500 });
  same([saved.threshold_type, saved.threshold_value], ["trip_total", 14_500.1]);
  same(alertPrefs(draft, { kind: "off" }).threshold_value, 15_000);
});

test("the alert editor says what is wrong with the price", () => {
  same(["", "0", "0.00"].map(alertEditProblem), Array(3).fill("Enter a price above $0"));
  same(["99999999", "100000000"].map(alertEditProblem), [null, "Enter a price up to $99,999,999"]);
  same(["1,850,25", "-5", "abc"].map(alertEditProblem), Array(3).fill("Enter a price like 185.25 or 185,25"));
  same(alertEditProblem("185,25"), null);
});
