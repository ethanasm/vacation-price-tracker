import { firstCheckCopy, noPriceYet } from "@/lib/first-check";

const TRIP = {
  status: "active",
  origin_airport: "SFO",
  destination_code: "MUC",
  legs: [],
  hotel_prefs: { city: "Munich" },
  notification_prefs: { email_enabled: true, notify_without_threshold: true, threshold_value: "0" },
};

const RUNNING = { trackFlights: true, checking: true };
const EMPTY = { flight_price: null, hotel_price: null };

test("the promise names the side the alert watches", () => {
  const line = (threshold_type: string, threshold_value: string) =>
    firstCheckCopy(
      { ...TRIP, notification_prefs: { ...TRIP.notification_prefs, threshold_type, threshold_value, notify_without_threshold: threshold_value === "0" } },
      [],
      RUNNING,
    ).lines[1];
  expect(line("flight_total", "900")).toMatch(/when the flight price is \$900 or less/);
  expect(line("hotel_total", "0")).toMatch(/when the hotel price drops/);
  expect(line("trip_total", "900")).toMatch(/when the price is \$900 or less/);
});

test("an alert that cannot reach the user is not promised", () => {
  const blocked = "Alerts are off for now.";
  const line = (trip: Parameters<typeof firstCheckCopy>[0]) => firstCheckCopy(trip, [], RUNNING).lines[1];
  expect(line({ ...TRIP, alert_blocked: blocked })).toBe(`After that, we check every day. ${blocked}`);
  // No alert, so nothing is blocked.
  const off = { ...TRIP.notification_prefs, email_enabled: false };
  expect(line({ ...TRIP, notification_prefs: off, alert_blocked: blocked })).toBe("After that, we check every day.");
});

test("a picked hotel no check lists keeps the page, where the pick is undone", () => {
  expect(noPriceYet(TRIP, [EMPTY])).toBe(true);
  expect(noPriceYet({ ...TRIP, picked_hotel: { key: "h1:kama", name: "Kama" } }, [EMPTY])).toBe(false);
});

test("an ended trip is not told that checks go on", () => {
  for (const history of [[], [EMPTY]])
    expect(firstCheckCopy({ ...TRIP, status: "expired" }, history, { trackFlights: true, checking: false })).toEqual({
      title: "No prices",
      lines: ["This trip's dates have passed, so it isn't checked any more."],
      canRetry: false,
    });
});
