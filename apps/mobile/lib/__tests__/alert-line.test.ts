import { test } from "node:test";
import assert from "node:assert/strict";
import {
  alertDraft,
  alertFieldLabel,
  alertGap,
  alertListLine,
  alertPrefs,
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
  same(alertSummary({ threshold_type: "flight_total", threshold_value: "900" }), "Alert me when flights are below $900");
  same(alertSummary({ threshold_type: "hotel_total" }), "Alert me when the hotel drops");
  same(alertFieldLabel("hotel_total"), "Alert me when the hotel is below");
});

test("the gap compares the watched price with the alert", () => {
  same(alertGap(total("15000"), PRICES), { text: "$242 below your alert", reached: true });
  same(alertGap(total("14000"), PRICES, { named: true }), { text: "$758 above your $14,000 alert", reached: false });
  same(alertGap(total("14758"), PRICES), { text: "At your alert", reached: true });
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
  for (const bad of ["", "0", "-5", "abc", "1.234", "999999999"]) same(parseAlertPrice(bad), null);
});

test("the editor starts from the alert in force, else the saved one", () => {
  same(alertDraft({ alert: total("15000.00") }), { type: "trip_total", price: "15000" });
  same(alertDraft({ alert: null, notification_prefs: { threshold_type: "flight_total", threshold_value: "900.50" } }), {
    type: "flight_total",
    price: "900.5",
  });
  same(alertDraft({ alert: null, notification_prefs: null }), { type: "trip_total", price: "" });
});

test("with a side bought and no alert left, it watches the side still open", () => {
  const prefs = { threshold_type: "flight_total" as const, threshold_value: "900" };
  same(alertDraft({ alert: null, notification_prefs: prefs, purchases: [{ kind: "flight" }] }), {
    type: "hotel_total",
    price: "",
  });
  same(alertDraft({ alert: null, notification_prefs: prefs, purchases: [{ kind: "hotel" }] }).type, "flight_total");
});

test("a change saves as the trip's notification prefs", () => {
  const saved = (threshold_value: number, notify_without_threshold: boolean, email_enabled: boolean) => ({
    threshold_type: "trip_total",
    threshold_value,
    notify_without_threshold,
    email_enabled,
  });
  same(alertPrefs("trip_total", { kind: "below", price: 15_000 }), saved(15_000, false, true));
  same(alertPrefs("trip_total", { kind: "any" }), saved(0, true, true));
  same(alertPrefs("trip_total", { kind: "off", price: 15_000 }), saved(15_000, false, false));
  same(alertPrefs("trip_total", { kind: "off", price: null }), saved(0, false, false));
});
