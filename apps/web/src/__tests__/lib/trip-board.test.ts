import type { LegOption, TripLegDetail, TripTicketOut } from "@/lib/leg-board";
import {
  airportChange,
  alertFollows,
  alertStatus,
  breakfastLine,
  chartShape,
  cheapestWaits,
  dateSpan,
  dayBefore,
  daySpan,
  flightChips,
  flightName,
  forTravelers,
  hotelChips,
  hotelFacts,
  isNarrowed,
  landsLater,
  legView,
  lowestOf,
  NO_NARROWING,
  narrowFlights,
  narrowHotels,
  nearestDot,
  noPriceNote,
  priceMove,
  targetLabel,
  recentPoints,
  stopsLine,
  ticketTitle,
  toggleChip,
  typicalOf,
} from "@/lib/trip-board";

const point = (day: string, value: number) => ({ day, label: day, value });
const names: Record<string, string> = { UA: "United", LH: "Lufthansa", KL: "KLM" };
const nameOf = (code: string) => names[code] ?? code;

const option = (over: Partial<LegOption> & { key: string }): LegOption => ({
  label: over.key,
  price: "1000",
  price_kind: "from",
  departure_time: "2027-09-18T16:35:00",
  arrival_time: "2027-09-19T12:30:00",
  duration_minutes: 655,
  stops: 0,
  stop_airports: [],
  carriers: [over.key.slice(0, 2)],
  segments: [],
  ...over,
});

const ticket = (over: Partial<TripTicketOut> = {}): TripTicketOut => ({
  id: "t1",
  position: 0,
  kind: "round_trip",
  leg_ids: ["l1", "l2"],
  price: "1820",
  status: "ok",
  ...over,
});

const leg = (over: Partial<TripLegDetail> = {}, options: LegOption[] = [option({ key: "UA194" })]): TripLegDetail => ({
  id: "l1",
  position: 0,
  origin: "SFO",
  destination: "MUC",
  depart_date: "2027-09-18",
  ticket_id: "t1",
  picked_key: "UA194",
  picked_label: "UA194",
  board: { created_at: "2027-07-15T13:00:00Z", stale: false, assumes_label: null, options },
  ...over,
});

describe("history", () => {
  it("keeps priced days within 30 days of the newest", () => {
    const rows = [
      { day: "2027-06-01", label: "a", total: 10 },
      { day: "2027-06-20", label: "b", total: undefined },
      { day: "2027-07-14", label: "c", total: 30 },
    ];
    expect(recentPoints(rows, (row) => row.total).map((p) => p.label)).toEqual(["c"]);
    expect(recentPoints([], () => 1)).toEqual([]);
  });

  it("finds the lowest, the day before and the middle price, and gives no middle from a few days", () => {
    const points = [5, 3, 9, 7, 3].map((value, i) => point(`2027-07-0${i + 1}`, value));
    expect(lowestOf(points)?.day).toBe("2027-07-02");
    expect(lowestOf([])).toBeNull();
    expect(dayBefore(points)?.value).toBe(7);
    expect(dayBefore(points.slice(0, 1))).toBeNull();
    expect(typicalOf(points)).toBe(5);
    expect(typicalOf([...points, point("2027-07-06", 7)])).toBe(6);
    expect(typicalOf(points.slice(0, 4))).toBeNull();
  });

  it("says how a price moved", () => {
    expect(priceMove(3670, 3610)).toEqual({ direction: "up", text: "↑ $60", spoken: "Up $60" });
    expect(priceMove(1820, 1860)?.text).toBe("↓ $40");
    expect(priceMove(5, 5)?.direction).toBe("flat");
    expect(priceMove(null, 5)).toBeNull();
    expect(priceMove(5, undefined)).toBeNull();
  });
});

describe("chartShape", () => {
  const box = { width: 100, height: 50 };

  it("puts the target's label at the end the price line leaves free", () => {
    const box = { width: 342, height: 123 };
    const falling = chartShape([{ day: "2027-07-01", label: "", value: 100 }, { day: "2027-07-02", label: "", value: 97 }, { day: "2027-07-03", label: "", value: 92 }, { day: "2027-07-04", label: "", value: 80 }, { day: "2027-07-05", label: "", value: 60 }], 95, box);
    const rising = chartShape([{ day: "2027-07-01", label: "", value: 60 }, { day: "2027-07-02", label: "", value: 80 }, { day: "2027-07-03", label: "", value: 92 }, { day: "2027-07-04", label: "", value: 97 }, { day: "2027-07-05", label: "", value: 100 }], 95, box);
    const label = (shape: typeof falling) => targetLabel(shape, box);
    expect(label(falling)?.anchor).toBe("end");
    expect(label(rising)?.anchor).toBe("start");
    for (const shape of [falling, rising]) {
      const y = label(shape)?.y ?? 0;
      expect(y > 12 && y < box.height).toBe(true);
    }
    const flat = [100, 100].map((value, i) => ({ day: `2027-07-0${i + 1}`, label: "", value }));
    for (const target of [95, 99.9, 100, 105]) {
      const shape = chartShape(flat, target, box);
      const spot = label(shape);
      expect(Math.abs(shape.dots[0].y - ((spot?.y ?? 0) - 5)) > 7).toBe(true);
      expect((spot?.y ?? 0) > 12 && (spot?.y ?? 0) < box.height).toBe(true);
    }
    expect(targetLabel(chartShape([{ day: "2027-07-01", label: "", value: 60 }, { day: "2027-07-02", label: "", value: 80 }], null, box), box)).toBeNull();
  });

  it("spaces days by their distance and draws a target near the line", () => {
    const shape = chartShape([point("2027-07-01", 100), point("2027-07-02", 110), point("2027-07-11", 120)], 125, box);
    expect(shape.dots.map((dot) => dot.x)).toEqual([8, 16.4, 92]);
    expect(shape.dots[0].y).toBeGreaterThan(shape.dots[2].y);
    expect(shape.targetY).toBeLessThan(shape.dots[2].y);
    expect(shape.area.endsWith("V50 H8 Z")).toBe(true);
  });

  it("leaves out a target far from the prices, and handles one day or none", () => {
    expect(chartShape([point("2027-07-01", 100)], 5, box)).toMatchObject({ targetY: null, dots: [{ x: 92 }] });
    expect(chartShape([], 5, box).line).toBe("");
  });

  it("finds the dot nearest a pointer", () => {
    expect(nearestDot([{ x: 0 }, { x: 10 }, { x: 30 }], 18)).toBe(1);
  });
});

describe("alert", () => {
  const prices = { total: 3670, flight: 1820, hotel: 1850 };
  const at = (threshold_type: "trip_total" | "flight_total" | "hotel_total", value: string | null) => ({
    threshold_type,
    threshold_value: value,
  });

  it.each([
    [null, prices, "on", "Set a price alert"],
    [at("trip_total", "3600"), prices, "on", "$70 above $3,600 target"],
    [at("trip_total", "3700"), prices, "on", "$30 below $3,700 target"],
    [at("trip_total", "3670"), prices, "on", "At target"],
    [at("trip_total", "3670"), prices, "paused", "Alert paused"],
    [at("trip_total", "3670"), prices, "over", "Alert ended"],
    [at("trip_total", null), prices, "on", "Alert on any drop"],
    [at("trip_total", "3600"), { ...prices, total: null }, "on", "Edit alert"],
    [at("trip_total", "185.25"), prices, "on", "$3,485 above $185.25 target"],
    [at("trip_total", "3669.75"), prices, "on", "Just above $3,669.75 target"],
    [at("trip_total", "3670.25"), prices, "on", "Just below $3,670.25 target"],
    [at("flight_total", "1820"), prices, "on", "Flights at target"],
    [at("hotel_total", "1800"), prices, "on", "Hotel $50 above $1,800 target"],
  ] as const)("reads %j as its line", (alert, now, tracking, line) => {
    expect(alertStatus(alert, now, tracking)).toBe(line);
  });

  it("says what the alert follows, and waits rather than naming a missing price", () => {
    expect(alertFollows(at("trip_total", "3600"), prices, "on")).toBe("Your alert follows this price.");
    expect(alertFollows(at("trip_total", "3600"), { ...prices, total: null }, "on")).toBe(
      "Your alert is waiting for a complete price.",
    );
    expect(alertFollows(at("flight_total", "1"), prices, "on")).toContain("flights'");
    expect(alertFollows(at("hotel_total", "1"), prices, "on")).toContain("hotel's");
    expect(alertFollows(at("hotel_total", "1"), prices, "paused")).toBe("Your alert is paused.");
    expect(alertFollows(null, prices, "on")).toBe("No alert is set.");
    expect((["on", "paused", "over"] as const).map(noPriceNote)).toEqual(["Waiting for a price", "No price yet", "No price"]);
  });
});

describe("words", () => {
  it("spaces flight numbers", () => {
    expect(flightName("BA949 + BA285")).toBe("BA 949 + BA 285");
    expect(flightName("UA 194")).toBe("UA 194");
    expect(flightName("B6134")).toBe("B6 134");
  });

  it("shortens date ranges", () => {
    expect(dateSpan("2027-09-18", "2027-09-26")).toBe("Sep 18–26, 2027");
    expect(dateSpan("2027-09-28", "2027-10-04")).toBe("Sep 28 – Oct 4, 2027");
    expect(dateSpan("2027-12-28", "2028-01-04")).toBe("Dec 28, 2027 – Jan 4, 2028");
    expect(dateSpan("2027-09-18", null)).toBe("Sep 18, 2027");
    expect(daySpan("2027-09-18", "2027-09-26")).toBe("Sep 18–26");
  });

  it("counts travelers, stops and days", () => {
    expect([1, 2, 3].map(forTravelers)).toEqual([
      "Total for 1 traveler",
      "Total for both travelers",
      "Total for all 3 travelers",
    ]);
    expect(stopsLine({ stops: 0, stop_airports: [] })).toBe("Nonstop");
    expect(stopsLine({ stops: 1, stop_airports: ["AMS"] })).toBe("1 stop in AMS");
    expect(stopsLine({ stops: 2 } as LegOption)).toBe("2 stops");
    expect(landsLater(option({ key: "UA194" }))).toBe("+1 day");
    expect(landsLater(option({ key: "X", arrival_time: "2027-09-20T12:30:00" }))).toBe("+2 days");
    expect(landsLater(option({ key: "X", arrival_time: "2027-09-18T20:30:00" }))).toBeNull();
  });

  it("names tickets", () => {
    expect(ticketTitle(ticket(), 0, 1)).toBe("Round-trip flights");
    expect(ticketTitle(ticket({ kind: "multi_city" }), 0, 1)).toBe("2 flights, one ticket");
    expect(ticketTitle(ticket({ kind: "one_way", leg_ids: ["l1"] }), 0, 1)).toBe("Flight");
    expect(ticketTitle(ticket({ kind: "one_way", leg_ids: ["l1"] }), 0, 2)).toBe("Ticket 1 · One way");
    expect(ticketTitle(ticket({ kind: "multi_city" }), 1, 2)).toBe("Ticket 2 · 2 flights");
  });

  it("notices a change of airport", () => {
    const segment = (from: string, to: string) => ({ departure_airport: from, arrival_airport: to });
    expect(airportChange({ segments: [segment("LHR", "CDG"), segment("ORY", "FCO")] })).toBe("CDG → ORY");
    expect(airportChange({ segments: [segment("LHR", "CDG"), segment("CDG", "FCO")] })).toBeNull();
    expect(airportChange(undefined)).toBeNull();
  });
});

describe("legView", () => {
  it("says when nothing on sale fits the fare settings", () => {
    const view = legView({ ...leg(), picked_key: null, picked_label: null }, ticket({ status: "no_fare", price: null }), nameOf);
    expect(view).toMatchObject({ option: null, problem: "No price for your fare settings today" });
  });

  it("describes the saved flight and offers to compare", () => {
    const view = legView(leg(), ticket(), nameOf);
    expect(view.facts).toBe("United UA 194 · Nonstop · 10h 55m");
    expect(view).toMatchObject({ action: "Compare", actionCount: 1, problem: null, from: "SFO", to: "MUC" });
    expect(view.times?.later).toBe("+1 day");
  });

  it("names the flight that is gone and asks for that leg, without a count", () => {
    const gone = leg({ id: "l2", picked_key: "BA949", picked_label: "BA949 + BA285" });
    const view = legView(gone, ticket({ status: "pick_not_found", price: null }), nameOf);
    expect(view.problem).toBe("BA 949 + BA 285 unavailable");
    expect(view).toMatchObject({ action: "Choose return", actionCount: null, option: null, times: null });
    const first = legView({ ...gone, id: "l1" }, ticket({ status: "pick_not_found", price: null }), nameOf);
    expect(first.action).toBe("Choose departure");
  });

  it("waits while prices are on their way, and says so when there are none", () => {
    expect(legView(leg({ picked_key: null }, []), undefined, nameOf).waiting).toBe("Not priced yet");
    const pricing = legView(leg({}, []), ticket({ status: "pricing" }), nameOf);
    expect(pricing).toMatchObject({ waiting: "Checking this flight's price…", action: null });
    const none = legView(leg({ picked_key: null, picked_label: null }, []), ticket({ status: "ok", price: null }), nameOf);
    expect(none.problem).toBe("No price today");
  });

  it("marks the cheapest when nothing is picked", () => {
    expect(legView(leg({ picked_key: null, picked_label: null }), ticket(), nameOf).facts).toContain("Cheapest");
  });
});

describe("hotels", () => {
  const hotel = (name: string, price: string, over = {}) => ({ id: name, name, price, rating: 4, ...over });
  const list = [
    hotel("Hof", "1850", { review_rating: 4.7, breakfast: "included", address: "Altstadt" }),
    hotel("Motel", "1420", { review_rating: 4.4, breakfast: "extra", rating: 3 }),
    hotel("Inn", "1500"),
  ] as never[];

  it("describes a hotel", () => {
    expect(hotelFacts(list[0])).toBe("★ 4.7 · Altstadt");
    expect(hotelFacts(list[2])).toBe("4-star hotel");
    expect(hotelFacts({ rating: null, address: null } as never)).toBe("");
    expect(list.map(breakfastLine)).toEqual(["Breakfast included", "Breakfast costs extra", "Breakfast not listed"]);
  });

  it("offers only filters that would narrow the list", () => {
    expect(hotelChips(list).map((chip) => chip.id)).toEqual(["breakfast", "rated", "stars"]);
    expect(hotelChips([list[0]])).toEqual([]);
  });

  it("filters and sorts", () => {
    const shown = (query: string, chips: string[], sort: "price" | "rating") =>
      narrowHotels(list, { query, chips }, sort).map((h) => h.name);
    expect(shown("", [], "price")).toEqual(["Motel", "Inn", "Hof"]);
    expect(shown("", [], "rating")).toEqual(["Hof", "Motel", "Inn"]);
    expect(shown("alt", [], "price")).toEqual(["Hof"]);
    expect(shown("", ["rated", "breakfast"], "price")).toEqual(["Hof"]);
    expect(shown("", ["stars"], "price")).toEqual(["Inn", "Hof"]);
  });
});

describe("flights", () => {
  const list = [
    option({ key: "UA194", price: "1820" }),
    option({ key: "KL606", price: "1640", stops: 1, stop_airports: ["AMS"], departure_time: "2027-09-18T13:50:00", duration_minutes: 775 }),
    option({ key: "LH459", price: "1720", departure_time: null, duration_minutes: null }),
  ];
  const shown = (query: string, chips: string[], sort: "price" | "departure" | "duration" = "price") =>
    narrowFlights(list, { query, chips }, sort, (o) => Number(o.price), nameOf).map((o) => o.key);

  it("filters by words, nonstop and airline, and sorts", () => {
    expect(shown("", [])).toEqual(["KL606", "LH459", "UA194"]);
    expect(shown("ams", [])).toEqual(["KL606"]);
    expect(shown("lh 459", [])).toEqual(["LH459"]);
    expect(shown("", ["nonstop"])).toEqual(["LH459", "UA194"]);
    expect(shown("", ["airline:United"])).toEqual(["UA194"]);
    expect(shown("", [], "departure")).toEqual(["KL606", "UA194", "LH459"]);
    expect(shown("", [], "duration")).toEqual(["UA194", "KL606", "LH459"]);
  });

  it("offers nonstop and airlines only when they'd leave something out", () => {
    expect(flightChips(list, nameOf).map((chip) => chip.label)).toEqual(["Nonstop only", "United", "KLM", "Lufthansa"]);
    expect(flightChips([list[0]], nameOf)).toEqual([]);
  });

  it("tracks what narrows a list", () => {
    expect(isNarrowed(NO_NARROWING)).toBe(false);
    expect(isNarrowed({ query: " ", chips: ["a"] })).toBe(true);
    expect(toggleChip(toggleChip([], "a"), "a")).toEqual([]);
    expect(cheapestWaits(20, "flights")).toContain("all 20 flights");
  });
});
