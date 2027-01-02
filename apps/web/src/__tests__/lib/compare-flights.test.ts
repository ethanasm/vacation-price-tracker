import {
  type ChartLine,
  chartLines,
  choiceLabel,
  comparedDays,
  type ComparedSet,
  type CompareOptions,
  difference,
  legNames,
  linesShape,
  optionRows,
  priceOn,
  rowDetails,
  rowFacts,
  showAllLabel,
  spokenDay,
  unbroken,
} from "@/lib/compare-flights";

const check = (day: number, hotel: string | null = null, hour = 13) => ({
  id: `c${day}-${hour}`,
  created_at: `2027-07-${String(day).padStart(2, "0")}T${hour}:00:00Z`,
  flight_price: "900",
  hotel_price: hotel,
});
const flight = (leg_id: string, label: string, leaves: string | null, lands: string | null, stops: number | null = 0) => ({
  leg_id,
  key: label,
  label,
  departure_time: leaves && `2027-09-18T${leaves}:00`,
  arrival_time: lands && `2027-09-18T${lands}:00`,
  stops,
  carriers: [label.slice(0, 2)],
});
const delta: ComparedSet = {
  id: "s1",
  slot: 0,
  flights: [flight("l1", "DL1383", "07:00", "17:28", 1), flight("l2", "DL2015", null, null, null)],
  prices: { "c1-13": "800", "c3-13": "820", "c3-16": "810" },
};
const names = (code: string) => ({ UA: "United", DL: "Delta" })[code] ?? code;
const point = (day: number, value: number) => ({
  day: `2027-07-${String(day).padStart(2, "0")}`,
  label: `Jul ${day}`,
  value,
});
const BOX = { width: 324, height: 168, right: 24 };
const daysOf = (lines: ChartLine[]) => linesShape(lines.map((line) => line.points), null, BOX).days;
const leg = (id: string, origin: string, destination: string, key: string | null) => ({
  id,
  position: 0,
  origin,
  destination,
  depart_date: "2027-09-18",
  picked_key: key,
  picked_label: key,
  board: {
    created_at: "2027-07-03T13:00:00Z",
    stale: false,
    options: [
      { ...flight(id, "UA1196", "08:05", "16:20"), price: "900", price_kind: "from", stop_airports: [], segments: [] },
    ],
  },
});
const LEGS = [leg("l1", "SFO", "MCO", "UA1196"), leg("l2", "MCO", "SFO", "UA2207")];
type Trip = Parameters<typeof chartLines>[0];
const trip = (over: object = {}) => ({ legs: LEGS, compared_flights: [delta], ...over }) as unknown as Trip;

describe("comparedDays", () => {
  it("draws each day's cheapest check and keeps the last one apart", () => {
    const history = [check(1), check(2), check(3), check(3, null, 16)];
    expect(comparedDays(delta, history, false)).toEqual({ points: [point(1, 800), point(3, 810)], latest: 810 });
    expect(comparedDays({ prices: { "c3-13": "700", "c3-16": "750" } }, [...history].reverse(), false)).toEqual({
      points: [point(3, 700)],
      latest: 750,
    });
    expect(comparedDays({}, history, false)).toEqual({ points: [], latest: null });
  });

  it("adds each check's own hotel, and leaves out a check without one", () => {
    expect(comparedDays(delta, [check(1, "100"), check(3)], true).points).toEqual([point(1, 900)]);
    // The tracked total stands on the flights alone then too.
    expect(comparedDays(delta, [check(1)], true).points).toEqual([point(1, 800)]);
  });
});

describe("chartLines", () => {
  const tracked = { points: [point(1, 900), point(2, 910), point(3, 905)], price: 905 };

  it("names the tracked flights and the compared ones, on the same 30 days", () => {
    const old = { ...point(1, 1000), day: "2027-05-01" };
    const [mine, other] = chartLines(trip(), { ...tracked, points: [old, ...tracked.points] }, [check(1), check(3)], false, names);
    expect(mine).toMatchObject({ id: null, slot: -1, name: "UA 1196 · UA 2207", airline: "United", latest: 905 });
    expect(mine.points).toEqual(tracked.points);
    expect(other).toMatchObject({ id: "s1", slot: 0, name: "DL 1383 · DL 2015", airline: "Delta", latest: 820 });
  });

  it("says so when the line follows each day's cheapest flights", () => {
    const [mine] = chartLines(trip({ legs: [LEGS[0], leg("l2", "MCO", "SFO", null)] }), tracked, [], false, names);
    expect(mine).toMatchObject({ name: "Cheapest flights", airline: null, flights: [] });
    expect(chartLines({} as Trip, { points: [], price: null }, [], false, names)).toHaveLength(1);
  });
});

describe("linesShape", () => {
  it("puts every line on the same days, dashes the days without a price and marks a later start", () => {
    const { days, lines } = linesShape([[point(1, 900), point(2, 910), point(3, 905)], [point(1, 800), point(3, 820)], [point(2, 950), point(3, 940)], []], null, BOX);
    expect(days.map(({ day, x }) => [day, x])).toEqual([["2027-07-01", 8], ["2027-07-02", 150], ["2027-07-03", 292]]);
    const [mine, gappy, late, none] = lines;
    expect(mine).toMatchObject({ gap: "", start: null });
    expect(mine.solid.match(/M/g)).toHaveLength(1);
    expect(gappy.dots[1]).toBeNull();
    expect(gappy.gap).toMatch(/^M8 [\d.]+L292 [\d.]+$/);
    expect(gappy.solid).not.toContain("L");
    expect(late.start).toEqual(late.dots[1]);
    expect(none).toMatchObject({ solid: "", end: null, start: null });
  });

  it("keeps the letters apart and on the chart", () => {
    const close = [900, 901, 902, 903].map((value) => [point(1, value), point(2, value)]);
    for (const last of [500, 1500]) {
      const { lines } = linesShape([...close.slice(0, 3), [point(1, last), point(2, last)]], null, BOX);
      const places = lines.map((line) => line.badge).sort((a, b) => a - b);
      for (const [i, place] of places.slice(1).entries()) expect(place - places[i]).toBeGreaterThanOrEqual(18);
      expect(places[0]).toBeGreaterThanOrEqual(9);
      expect(places[3]).toBeLessThanOrEqual(159);
    }
  });

  it("draws nothing without a price", () => {
    expect(linesShape([[]], 500, BOX)).toMatchObject({ days: [], targetY: null });
  });
});

describe("a line's row", () => {
  const lines = chartLines(
    trip(),
    { points: [point(1, 900), point(2, 910), point(3, 905)], price: 907 },
    [check(1), check(3), check(3, null, 16)],
    false,
    names,
  );
  const days = daysOf(lines);

  it("compares whole dollars, as they are shown", () => {
    expect(difference(800, 993)).toEqual({ text: "$193 less", direction: "down" });
    expect(difference(900.4, 900)).toEqual({ text: "Same price", direction: "flat" });
    expect(difference(953, 900)).toEqual({ text: "$53 more", direction: "up" });
    expect(difference(null, 900)).toBeNull();
    expect(difference(900, null)).toBeNull();
  });

  it("shows the last check's price until a day is pointed at", () => {
    expect(lines.map((line) => priceOn(line, days, null))).toEqual([907, 810]);
    expect(lines.map((line) => priceOn(line, days, "2027-07-01"))).toEqual([900, 800]);
    expect(lines.map((line) => priceOn(line, days, "2027-07-02"))).toEqual([910, null]);
    // Not found on the newest day.
    expect(priceOn({ ...lines[1], points: [point(1, 800)] }, days, null)).toBeNull();
  });

  it("says what is known of its history", () => {
    expect(lines.map((line) => rowFacts(line, days))).toEqual(["Tracked · United", "Delta · 1 day missing"]);
    expect(rowFacts({ ...lines[1], points: [point(2, 800)] }, days)).toBe("Delta · since Jul 2");
    expect(rowFacts({ ...lines[1], points: [point(1, 800)] }, days)).toBe("Delta · 2 days missing");
    expect(rowFacts({ ...lines[1], points: [] }, days)).toBe("Delta");
  });

  it("opens to the flights' times and the lowest price", () => {
    expect(rowDetails(lines[1], legNames(LEGS))).toEqual(["Out 7:00 AM to 5:28 PM · 1 stop", "Back DL 2015", "Lowest $800 on Jul 1"]);
    // A picked flight the list doesn't show now goes by its name.
    expect(rowDetails({ ...lines[0], points: [] }, legNames(LEGS))).toEqual(["Out 8:05 AM to 4:20 PM · Nonstop", "Back UA 2207"]);
  });

  it("marks a landing on another day, and keeps a flight's name on one line", () => {
    const overnight = { ...flight("l1", "DL1", "22:00", "06:00"), arrival_time: "2027-09-19T06:00:00" };
    expect(rowDetails({ ...lines[1], flights: [overnight], points: [] }, ["Out"])).toEqual(["Out 10:00 PM to 6:00 AM +1 day · Nonstop"]);
    expect(unbroken("UA 65 + UA 1488 · LH 1")).toBe("UA\u00a065 + UA\u00a01488 · LH\u00a01");
  });

  it("names the legs of other trips by their airports", () => {
    expect(legNames([...LEGS, leg("l3", "SFO", "LAX", null)])).toEqual(["SFO → MCO", "MCO → SFO", "SFO → LAX"]);
    expect(legNames([LEGS[0]])).toEqual(["SFO → MCO"]);
  });

  it("reads a day out with every line", () => {
    expect(spokenDay(lines, days[1])).toBe("Jul 2, tracked $910, A no price");
  });
});

describe("the flights to add", () => {
  const found: CompareOptions = {
    legs: [
      { leg_id: "l1", flights: [flight("l1", "DL1383", "07:00", "17:28")] },
      { leg_id: "l2", flights: [flight("l2", "DL2015", "12:20", "18:01"), flight("l2", "DL640", null, null)] },
    ],
    options: [
      { keys: ["DL1383", "DL2015"], price: "800", check_id: "k1", priced_at: "2027-07-03T13:00:00Z", first_priced_at: "2027-07-01T13:00:00Z" },
      { keys: ["DL1383", "DL640"], price: "790", check_id: "k2", priced_at: "2027-07-03T13:00:00Z", first_priced_at: "2027-07-02T13:00:00Z" },
      { keys: ["DL1383", "DL9"], price: "700", check_id: "k3", priced_at: "2027-07-02T13:00:00Z", first_priced_at: "2027-07-01T13:00:00Z" },
    ],
  };
  const chart = { hotels: new Map([["k1", 100], ["k2", 100]]), firstDay: "2027-07-01", checkedDay: "2027-07-03" };

  it("lists each with the hotel, its times and how fresh it is", () => {
    const rows = optionRows(found, LEGS, [delta], chart);
    expect(rows.map(({ name, times, price, note, on }) => [name, times, price, note, on?.id])).toEqual([
      ["DL 1383 · DL 2015", "7:00 AM out · 12:20 PM back", 900, null, "s1"],
      ["DL 1383 · DL 640", "7:00 AM out", 890, "since Jul 2", undefined],
      ["DL 1383 · DL 9", "7:00 AM out", 700, "on Jul 2, flights only", undefined],
    ]);
    const multi = optionRows(found, [LEGS[0], leg("l2", "MCO", "LAX", null)], [], { ...chart, hotels: null, firstDay: null });
    expect(multi[0]).toMatchObject({ times: "SFO 7:00 AM · MCO 12:20 PM", price: 800, on: null });
  });

  it("names the choices", () => {
    expect(found.legs[1].flights.map(choiceLabel)).toEqual(["DL 2015 · 12:20 PM", "DL 640"]);
    expect(showAllLabel(found)).toBe("Show all 3");
    expect(showAllLabel({ ...found, more: true })).toBe("Show the 3 cheapest");
  });
});
