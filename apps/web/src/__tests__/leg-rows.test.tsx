import { fireEvent, render, screen, within } from "@testing-library/react";
import { LegRows, type LegRowsTrip } from "@/components/trip/leg-rows";

const seg = (n: string, day: string) => ({
  carrier_code: n.slice(0, 2),
  flight_number: n,
  departure_airport: "SFO",
  arrival_airport: "NRT",
  departure_time: `${day}T11:45:00`,
  arrival_time: `${day}T15:00:00`,
  duration_minutes: 615,
});
const opt = (n: string, day: string, price: string) => ({
  key: `${day}:${n}`,
  label: n,
  price,
  price_kind: "from",
  departure_time: `${day}T11:45:00`,
  arrival_time: `${day}T15:00:00`,
  duration_minutes: 615,
  stops: 0,
  segments: [seg(n, day)],
});

function trip(overrides: Partial<LegRowsTrip> = {}): LegRowsTrip {
  return {
    purchases: [],
    legs: [
      {
        id: "leg-0",
        position: 0,
        origin: "SFO",
        destination: "NRT",
        depart_date: "2027-05-04",
        ticket_id: "t-0",
        picked_key: "2027-05-04:UA837",
        picked_label: "UA837",
        board: {
          created_at: "2027-05-01T06:00:00Z",
          stale: false,
          options: [opt("UA837", "2027-05-04", "1446.00"), opt("NH7", "2027-05-04", "1510.00")],
        },
      },
      {
        id: "leg-1",
        position: 1,
        origin: "NRT",
        destination: "SFO",
        depart_date: "2027-05-18",
        ticket_id: "t-0",
        picked_key: null,
        picked_label: null,
        board: { created_at: "2027-05-01T06:00:00Z", stale: false, options: [opt("UA838", "2027-05-18", "1446.00")] },
      },
    ],
    tickets: [{ id: "t-0", position: 0, kind: "round_trip", leg_ids: ["leg-0", "leg-1"], status: "ok", price: "1446.00" }],
    ...overrides,
  } as LegRowsTrip;
}

const handlers = () => ({ onPick: jest.fn(), onGrouping: jest.fn(), onRetry: jest.fn() });

test("rows are buttons and options are radios", () => {
  render(<LegRows trip={trip()} busyLegId={null} {...handlers()} />);
  const row = screen.getByTestId("leg-row-0");
  expect(row.tagName).toBe("BUTTON");
  expect(row).toHaveTextContent("UA837");
  expect(screen.getByTestId("leg-row-1")).toHaveTextContent("Cheapest today: United UA838");
  fireEvent.click(row);
  const group = screen.getByRole("radiogroup", { name: "Flights from SFO to NRT on May 4" });
  const radios = within(group).getAllByRole("radio");
  expect(radios).toHaveLength(2);
  expect(radios[0]).toHaveAttribute("aria-checked", "true");
  expect(radios[0]).toHaveTextContent("Your pick");
  expect(within(group).getByText("Round trip from")).toBeInTheDocument();
});

test("opens one row at a time and marks it aria-expanded", () => {
  render(<LegRows trip={trip()} busyLegId={null} {...handlers()} />);
  const first = screen.getByTestId("leg-row-0");
  const second = screen.getByTestId("leg-row-1");
  expect(first).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(first);
  expect(first).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(second);
  expect(first).toHaveAttribute("aria-expanded", "false");
  expect(second).toHaveAttribute("aria-expanded", "true");
  expect(screen.getAllByRole("radiogroup")).toHaveLength(1);
  fireEvent.click(second);
  expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
});

test("choosing an option calls onPick with its key", () => {
  const h = handlers();
  render(<LegRows trip={trip()} busyLegId={null} {...h} />);
  fireEvent.click(screen.getByTestId("leg-row-0"));
  fireEvent.click(screen.getByTestId("leg-option-0-1"));
  expect(h.onPick).toHaveBeenCalledWith("leg-0", "2027-05-04:NH7");
});

test("Track the cheapest calls onPick(legId, null), shown only with a pick", () => {
  const h = handlers();
  render(<LegRows trip={trip()} busyLegId={null} {...h} />);
  fireEvent.click(screen.getByTestId("leg-row-1"));
  expect(screen.queryByTestId("leg-track-cheapest-1")).not.toBeInTheDocument();
  fireEvent.click(screen.getByTestId("leg-row-0"));
  fireEvent.click(screen.getByTestId("leg-track-cheapest-0"));
  expect(h.onPick).toHaveBeenCalledWith("leg-0", null);
});

test("book separately and book together", () => {
  const h = handlers();
  const { rerender } = render(<LegRows trip={trip()} busyLegId={null} {...h} />);
  fireEvent.click(screen.getByTestId("leg-row-1"));
  fireEvent.click(screen.getByTestId("leg-book-separately-1"));
  expect(h.onGrouping).toHaveBeenCalledWith("leg-1", true);

  const split = trip();
  const splitLegs = split.legs ?? [];
  splitLegs[1] = { ...splitLegs[1], ticket_id: "t-1" };
  split.tickets = [
    { id: "t-0", position: 0, kind: "one_way", leg_ids: ["leg-0"], status: "ok" },
    { id: "t-1", position: 1, kind: "one_way", leg_ids: ["leg-1"], status: "ok" },
  ];
  rerender(<LegRows trip={split} busyLegId={null} {...h} />);
  const together = screen.getByTestId("leg-book-separately-1");
  expect(together).toHaveTextContent("Book with the other flights");
  fireEvent.click(together);
  expect(h.onGrouping).toHaveBeenCalledWith("leg-1", false);
  // Leg 0 is on the shared ticket: it has nothing to rejoin.
  fireEvent.click(screen.getByTestId("leg-row-0"));
  expect(screen.queryByTestId("leg-book-separately-0")).not.toBeInTheDocument();
});

test("a failed ticket offers a retry; a busy leg locks its options", () => {
  const h = handlers();
  const failed = trip({
    tickets: [{ id: "t-0", position: 0, kind: "round_trip", leg_ids: ["leg-0", "leg-1"], status: "failed" }],
  } as Partial<LegRowsTrip>);
  render(<LegRows trip={failed} busyLegId="leg-0" {...h} />);
  expect(screen.getByTestId("leg-row-0")).toHaveTextContent("Couldn't price this. Try again");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(h.onRetry).toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("leg-row-0"));
  fireEvent.click(screen.getByTestId("leg-option-0-1"));
  expect(h.onPick).not.toHaveBeenCalled();
});

test("bought flights show no board", () => {
  render(
    <LegRows
      trip={trip({ purchases: [{ kind: "flight" }] })}
      busyLegId={null}
      {...handlers()}
    />,
  );
  fireEvent.click(screen.getByTestId("leg-row-0"));
  expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
});

test("a never-priced ticket offers a check without polling copy", () => {
  const h = handlers();
  const pending = trip({
    tickets: [{ id: "t-0", position: 0, kind: "round_trip", leg_ids: ["leg-0", "leg-1"], status: "pending" }],
  } as Partial<LegRowsTrip>);
  render(<LegRows trip={pending} busyLegId={null} {...h} />);
  expect(screen.getByTestId("leg-row-0")).toHaveTextContent("Not priced yet");
  // No check has saved a price, so there is nothing to say "again" about.
  expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Check now" }));
  expect(h.onRetry).toHaveBeenCalledTimes(1);
});

test("a shared ticket's price is shown once, over the rows", () => {
  render(<LegRows trip={trip()} busyLegId={null} {...handlers()} />);
  const price = screen.getByTestId("ticket-price-0");
  expect(price).toHaveTextContent("One ticket for both flights");
  expect(price).toHaveTextContent("$1,446");
  expect(screen.getByTestId("leg-row-0")).not.toHaveTextContent("$");
  expect(screen.getByTestId("leg-row-1")).not.toHaveTextContent("$");
});

test("a flight booked on its own keeps its price on its row", () => {
  const split = trip({
    tickets: [
      { id: "t-0", position: 0, kind: "one_way", leg_ids: ["leg-0"], status: "ok", price: "900.00" },
      { id: "t-1", position: 1, kind: "one_way", leg_ids: ["leg-1"], status: "pricing", price: null },
    ],
  } as Partial<LegRowsTrip>);
  split.legs![1].ticket_id = "t-1";
  render(<LegRows trip={split} busyLegId={null} {...handlers()} />);
  expect(screen.queryByTestId("ticket-price-0")).not.toBeInTheDocument();
  expect(screen.getByTestId("leg-row-0")).toHaveTextContent("$900");
  expect(screen.getByTestId("leg-row-1")).toHaveTextContent("Pricing");
  expect(screen.getByTestId("leg-row-1")).not.toHaveTextContent("$");
});

test("the flight line keeps each time whole", () => {
  render(<LegRows trip={trip()} busyLegId={null} {...handlers()} />);
  const line = screen.getByTestId("leg-flight-0");
  expect(line).toHaveTextContent("United UA837, 11:45 AM to 3:00 PM, nonstop");
  const pieces = Array.from(line.querySelectorAll(".whitespace-nowrap")).map((el) => el.textContent);
  expect(pieces).toEqual(["11:45 AM to 3:00 PM", "nonstop"]);
});

test("bought flights show no ticket price", () => {
  render(<LegRows trip={trip({ purchases: [{ kind: "flight" }] })} busyLegId={null} {...handlers()} />);
  expect(screen.queryByTestId("ticket-price-0")).not.toBeInTheDocument();
});

test("rows and options name the airline and show its logo", () => {
  const { container } = render(<LegRows trip={trip()} busyLegId={null} {...handlers()} />);
  expect(screen.getByTestId("leg-flight-0")).toHaveTextContent("United UA837");
  expect(container.querySelector('[data-testid="leg-row-0"] img[src*="/UA.png"]')).not.toBeNull();
  fireEvent.click(screen.getByTestId("leg-row-0"));
  expect(screen.getByTestId("leg-option-0-0")).toHaveTextContent("United UA837");
  expect(screen.getByTestId("leg-option-0-1")).toHaveTextContent("ANA NH7");
  expect(screen.getByTestId("leg-option-0-1").querySelector('img[src*="/NH.png"]')).not.toBeNull();
});

test("a mixed itinerary names both airlines and shows both logos", () => {
  const mixed = trip();
  mixed.legs![1].board!.options = [{ ...opt("UA838", "2027-05-18", "1446.00"), label: "NH96 + UA876", carriers: ["NH", "UA"] }];
  render(<LegRows trip={mixed} busyLegId={null} {...handlers()} />);
  expect(screen.getByTestId("leg-flight-1")).toHaveTextContent("Cheapest today: ANA & United NH96 + UA876");
  fireEvent.click(screen.getByTestId("leg-row-1"));
  const option = screen.getByTestId("leg-option-1-0");
  expect(option).toHaveTextContent("ANA & United NH96 + UA876");
  const logos = Array.from(option.querySelectorAll("img")).map((img) => img.getAttribute("src"));
  expect(logos.some((src) => src?.endsWith("/NH.png"))).toBe(true);
  expect(logos.some((src) => src?.endsWith("/UA.png"))).toBe(true);
});

/** Three legs: legs 0 and 2 on one multi-city ticket, leg 1 on its own. */
function interleaved(shared: Record<string, unknown> = {}): LegRowsTrip {
  const base = trip();
  const third = { ...base.legs![1], id: "leg-2", position: 2, origin: "KIX", destination: "SFO", ticket_id: "t-0" };
  const middle = { ...base.legs![1], origin: "NRT", destination: "KIX", ticket_id: "t-1" };
  return {
    purchases: [],
    legs: [base.legs![0], middle, third],
    tickets: [
      { id: "t-0", position: 0, kind: "multi_city", leg_ids: ["leg-0", "leg-2"], status: "ok", price: "1477.00", ...shared },
      { id: "t-1", position: 1, kind: "one_way", leg_ids: ["leg-1"], status: "ok", price: "74.00" },
    ],
  } as LegRowsTrip;
}

test("interleaved tickets: one heading for the shared ticket, the separate leg keeps its price", () => {
  render(<LegRows trip={interleaved()} busyLegId={null} {...handlers()} />);
  expect(screen.getAllByTestId(/^ticket-price-/)).toHaveLength(1);
  expect(screen.getByTestId("ticket-price-0")).toHaveTextContent("One ticket for SFO to NRT and KIX to SFO$1,477");
  expect(screen.getByTestId("leg-row-1")).toHaveTextContent("$74");
  expect(screen.getByTestId("leg-row-0")).not.toHaveTextContent("$");
  expect(screen.getByTestId("leg-row-2")).not.toHaveTextContent("$");
});

test("a shared ticket with an unlisted pick or a failed check keeps its heading but shows no price", () => {
  const unlisted = trip({
    tickets: [{ id: "t-0", position: 0, kind: "round_trip", leg_ids: ["leg-0", "leg-1"], status: "pick_not_found", price: null }],
  } as Partial<LegRowsTrip>);
  unlisted.legs![0].picked_key = "2027-05-04:GONE";
  const { unmount } = render(<LegRows trip={unlisted} busyLegId={null} {...handlers()} />);
  expect(screen.getByTestId("ticket-price-0")).toHaveTextContent("One ticket for both flights");
  expect(screen.getByTestId("ticket-price-0")).not.toHaveTextContent("$");
  unmount();
  const failed = trip({
    tickets: [{ id: "t-0", position: 0, kind: "round_trip", leg_ids: ["leg-0", "leg-1"], status: "failed", price: "1446.00" }],
  } as Partial<LegRowsTrip>);
  render(<LegRows trip={failed} busyLegId={null} {...handlers()} />);
  expect(screen.getByTestId("ticket-price-0")).toHaveTextContent("One ticket for both flights");
  expect(screen.getByTestId("ticket-price-0")).not.toHaveTextContent("$");
});

test("a shared ticket being priced says Pricing once, over the rows", () => {
  const pricing = trip({
    tickets: [{ id: "t-0", position: 0, kind: "round_trip", leg_ids: ["leg-0", "leg-1"], status: "pricing", price: null }],
  } as Partial<LegRowsTrip>);
  render(<LegRows trip={pricing} busyLegId={null} {...handlers()} />);
  expect(screen.getByTestId("ticket-price-0")).toHaveTextContent("Pricing");
  expect(screen.getByTestId("ticket-price-0")).not.toHaveTextContent("$");
  expect(screen.getByTestId("leg-row-0")).not.toHaveTextContent("Pricing");
});

test("a fallback source's tag sits with the ticket price, not on the rows", () => {
  const fallback = trip({
    tickets: [{ id: "t-0", position: 0, kind: "round_trip", leg_ids: ["leg-0", "leg-1"], status: "ok", price: "1446.00", provider: "skiplagged" }],
  } as Partial<LegRowsTrip>);
  render(<LegRows trip={fallback} busyLegId={null} {...handlers()} />);
  expect(screen.getByTestId("ticket-price-0")).toHaveTextContent("via Skiplagged today");
  expect(screen.getByTestId("leg-row-0")).not.toHaveTextContent("Skiplagged");
});

test("a stale return names the outbound it updates for, without the return's times or logos", () => {
  const stale = trip();
  stale.legs![1].board!.stale = true;
  render(<LegRows trip={stale} busyLegId={null} {...handlers()} />);
  const row = screen.getByTestId("leg-row-1");
  expect(screen.getByTestId("leg-flight-1")).toHaveTextContent(/^Updating for UA837$/);
  expect(row.querySelector("img")).toBeNull();
});

test("a bought row with no pick shows no flight's logos", () => {
  const bought = trip({ purchases: [{ kind: "flight" }] });
  const { container } = render(<LegRows trip={bought} busyLegId={null} {...handlers()} />);
  expect(container.querySelector('[data-testid="leg-row-0"] img')).not.toBeNull();
  expect(container.querySelector('[data-testid="leg-row-1"] img')).toBeNull();
});

// Matrix's booking details for SAS SK936 + SK1677, SFO to BER on Aug 20 (recorded 2026-12-12).
const sas = {
  key: "2027-08-20:SK936,SK1677",
  label: "SK936 + SK1677",
  price: "860.00",
  price_kind: "total",
  departure_time: "2027-08-20T16:35:00-07:00",
  arrival_time: "2027-08-21T14:00:00+02:00",
  duration_minutes: 745,
  stops: 1,
  stop_airports: ["CPH"],
  carriers: ["SK"],
  segments: [
    {
      carrier_code: "SK",
      flight_number: "SK936",
      departure_airport: "SFO",
      arrival_airport: "CPH",
      departure_time: "2027-08-20T16:35:00-07:00",
      arrival_time: "2027-08-21T11:50:00+02:00",
      duration_minutes: 615,
    },
    {
      carrier_code: "SK",
      flight_number: "SK1677",
      departure_airport: "CPH",
      arrival_airport: "BER",
      departure_time: "2027-08-21T13:00:00+02:00",
      arrival_time: "2027-08-21T14:00:00+02:00",
      duration_minutes: 60,
    },
  ],
};

function berTrip(picked: string | null, options: object[] = [sas]): LegRowsTrip {
  return {
    purchases: [],
    legs: [
      {
        id: "leg-b",
        position: 0,
        origin: "SFO",
        destination: "BER",
        depart_date: "2027-08-20",
        ticket_id: "t-b",
        picked_key: picked,
        picked_label: picked ? "SK936 + SK1677" : null,
        board: { created_at: "2027-08-01T06:00:00Z", stale: false, partial: false, one_way_listed: false, options },
      },
    ],
    tickets: [{ id: "t-b", position: 0, kind: "multi_city", leg_ids: ["leg-b"], status: "ok", price: "860.00" }],
  } as LegRowsTrip;
}

const lufthansa = {
  ...sas,
  key: "2027-08-20:LH459,LH1952",
  label: "LH459 + LH1952",
  price: "1297.00",
  carriers: ["LH"],
  stop_airports: ["MUC"],
  segments: [
    { ...sas.segments[0], carrier_code: "LH", flight_number: "LH459", arrival_airport: "MUC" },
    { ...sas.segments[1], carrier_code: "LH", flight_number: "LH1952", departure_airport: "MUC" },
  ],
};

const flightLines = (testId: string) =>
  within(screen.getByTestId(testId))
    .getAllByRole("listitem")
    .map((li) => li.textContent);

test("an option's flights open on request, one line each with the layover between", () => {
  const h = handlers();
  render(<LegRows trip={berTrip(null)} busyLegId={null} {...h} />);
  fireEvent.click(screen.getByTestId("leg-row-0"));
  const toggle = screen.getByTestId("leg-option-flights-toggle-0-0");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(toggle).toHaveAccessibleName("Show flights of SK936 + SK1677");
  expect(screen.queryByTestId("leg-option-flights-0-0")).toBeNull();
  fireEvent.click(toggle);
  // Showing the flights is not picking the option.
  expect(h.onPick).not.toHaveBeenCalled();
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(toggle).toHaveAttribute("aria-controls", "leg-option-flights-0-0");
  expect(toggle).toHaveAccessibleName("Hide flights of SK936 + SK1677");
  expect(flightLines("leg-option-flights-0-0")).toEqual([
    "SK936SFO 4:35 PM →  to CPH 11:50 AM Sat",
    "1h 10m in CPH",
    "SK1677CPH 1:00 PM Sat →  to BER 2:00 PM Sat",
  ]);
  fireEvent.click(toggle);
  expect(screen.queryByTestId("leg-option-flights-0-0")).toBeNull();
});

test("the detail repeats neither the airline nor the price", () => {
  render(<LegRows trip={berTrip(null)} busyLegId={null} {...handlers()} />);
  fireEvent.click(screen.getByTestId("leg-row-0"));
  fireEvent.click(screen.getByTestId("leg-option-flights-toggle-0-0"));
  const detail = screen.getByTestId("leg-option-flights-0-0");
  expect(detail).not.toHaveTextContent("SAS");
  expect(detail).not.toHaveTextContent("$");
});

test("options start collapsed, the pick included, and only one shows its flights", () => {
  render(<LegRows trip={berTrip(sas.key, [sas, lufthansa])} busyLegId={null} {...handlers()} />);
  fireEvent.click(screen.getByTestId("leg-row-0"));
  expect(screen.queryByTestId("leg-option-flights-0-0")).toBeNull();
  fireEvent.click(screen.getByTestId("leg-option-flights-toggle-0-0"));
  fireEvent.click(screen.getByTestId("leg-option-flights-toggle-0-1"));
  expect(screen.queryByTestId("leg-option-flights-0-0")).toBeNull();
  expect(screen.getByTestId("leg-option-flights-toggle-0-0")).toHaveAttribute("aria-expanded", "false");
  expect(flightLines("leg-option-flights-0-1")[0]).toBe("LH459SFO 4:35 PM →  to MUC 11:50 AM Sat");
});

test("the price picks the option and the radio still says it", () => {
  const h = handlers();
  render(<LegRows trip={berTrip(null)} busyLegId={null} {...h} />);
  fireEvent.click(screen.getByTestId("leg-row-0"));
  expect(screen.getByTestId("leg-option-0-0")).toHaveTextContent("$860");
  fireEvent.click(screen.getByText("$860", { selector: "[aria-hidden='true']" }));
  expect(h.onPick).toHaveBeenCalledWith("leg-b", sas.key);
});

test("a flight time or layover the source did not list is left out", () => {
  const partial = {
    ...sas,
    segments: [
      { ...sas.segments[0], arrival_time: null },
      { ...sas.segments[1], departure_time: null },
    ],
  };
  render(<LegRows trip={berTrip(null, [partial])} busyLegId={null} {...handlers()} />);
  fireEvent.click(screen.getByTestId("leg-row-0"));
  fireEvent.click(screen.getByTestId("leg-option-flights-toggle-0-0"));
  expect(flightLines("leg-option-flights-0-0")).toEqual(["SK936SFO 4:35 PM →  to CPH", "SK1677CPH →  to BER 2:00 PM Sat"]);
});

test("a flight with only one known end says which end it is", () => {
  const ends = {
    ...sas,
    segments: [
      { carrier_code: "UA", flight_number: "UA1", departure_airport: "SFO", departure_time: "2027-08-20T08:00:00" },
      { carrier_code: "UA", flight_number: "UA2", arrival_airport: "BER", arrival_time: "2027-08-21T09:00:00" },
      { carrier_code: "UA", flight_number: "UA3" },
    ],
  };
  render(<LegRows trip={berTrip(null, [ends])} busyLegId={null} {...handlers()} />);
  fireEvent.click(screen.getByTestId("leg-row-0"));
  fireEvent.click(screen.getByTestId("leg-option-flights-toggle-0-0"));
  expect(flightLines("leg-option-flights-0-0")).toEqual(["UA1From SFO 8:00 AM", "UA2To BER 9:00 AM Sat", "UA3"]);
});

test("a nonstop or an option without segments has nothing to open", () => {
  const nonstop = { ...sas, stops: 0, stop_airports: [], segments: [sas.segments[0]] };
  render(<LegRows trip={berTrip(null, [nonstop, { ...lufthansa, segments: [] }])} busyLegId={null} {...handlers()} />);
  fireEvent.click(screen.getByTestId("leg-row-0"));
  expect(screen.queryByTestId("leg-option-flights-toggle-0-0")).toBeNull();
  expect(screen.queryByTestId("leg-option-flights-toggle-0-1")).toBeNull();
});

test("a cheaper pair of one-ways sits under the round trip price and can be tracked instead", () => {
  const h = handlers();
  const cheaper = trip();
  const flight = (leg_id: string, label: string, price: string) => ({ leg_id, key: label, label, price, carriers: ["UA"] });
  cheaper.tickets![0].two_tickets = {
    total: "1246.00",
    savings: "200.00",
    flights: [flight("leg-0", "UA837", "600.00"), flight("leg-1", "UA838", "646.00")],
  };
  const { rerender } = render(<LegRows trip={cheaper} busyLegId={null} {...h} />);
  expect(screen.getByTestId("ticket-price-0")).toHaveTextContent("One ticket for both flights$1,446");
  expect(screen.getByTestId("two-tickets-0")).toHaveTextContent(
    "$200 less on two tickets: $1,246United UA837 for $600 and United UA838 for $646, each booked one-way",
  );
  fireEvent.click(screen.getByTestId("track-two-tickets-0"));
  expect(h.onGrouping).toHaveBeenCalledWith("leg-1", true);
  rerender(<LegRows trip={trip()} busyLegId={null} {...h} />);
  expect(screen.queryByTestId("two-tickets-0")).not.toBeInTheDocument();
});
