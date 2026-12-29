/**
 * What each flight row of a trip says, from trip detail's legs and tickets.
 * Pure. Port of apps/web/src/lib/leg-board.ts, with identical behavior.
 */
import type { components } from './api/types';
import { formatMoneyString } from './aurora';
export { arrivalDays } from './aurora';
import { formatLocalShortDate } from './pair-verdict';

export type TripLegDetail = components["schemas"]["TripLegDetail"];
export type TripTicketOut = components["schemas"]["TripTicketOut"];
export type LegBoard = components["schemas"]["LegBoard"];
export type LegOption = components["schemas"]["LegOptionOut"];

export type LegRowState =
  | "picked"
  | "cheapest"
  | "pick_not_listed"
  | "not_on_one_ticket"
  | "pricing"
  | "failed"
  | "no_price"
  | "no_fare"
  | "pending"
  | "stale_return"
  | "bought";

const PROVIDER_NAMES: Record<string, string> = { skiplagged: "Skiplagged", kiwi: "Kiwi", fast_flights: "Google" };

function hasOptions(board: LegBoard | null | undefined): boolean {
  return Boolean(board && (board.options ?? []).length > 0);
}

export function legRowState(
  leg: TripLegDetail,
  ticket: TripTicketOut | undefined,
  flightsBought: boolean,
): LegRowState {
  if (flightsBought) return "bought";
  if (!ticket || ticket.status === "pending") return "pending";
  // Returns listed for another outbound name no flight until the new ones land.
  if (ticket.status === "pricing") return leg.board?.stale && !leg.picked_key ? "stale_return" : "pricing";
  if (ticket.status === "failed") return hasOptions(leg.board) || leg.picked_key ? "failed" : "no_price";
  if (ticket.status === "paused") return "no_price";
  if (ticket.status === "pick_not_found" && ticket.kind === "multi_city" && leg.picked_key) {
    // Matrix found no one ticket with this pick: a flight sold only on its own
    // (listed under "sold separately"), or one no longer sold at all.
    const pick = (leg.board?.options ?? []).find((option) => option.key === leg.picked_key);
    if (!pick || pick.price_kind === "one_way") return "not_on_one_ticket";
  }
  // The flights are sold today, each on its own ticket: "not listed" would be wrong.
  if (ticket.status === "pick_not_found" && ticket.two_tickets && leg.picked_key) return "not_on_one_ticket";
  if (
    ticket.status === "pick_not_found" &&
    leg.picked_key &&
    !(leg.board?.options ?? []).some((option) => option.key === leg.picked_key)
  ) {
    return "pick_not_listed";
  }
  if (leg.board?.stale) return "stale_return";
  if (ticket.status === "no_fare" && !leg.picked_key) return "no_fare";
  return leg.picked_key ? "picked" : "cheapest";
}

/**
 * The row's main line. ``outboundLabel`` is the round trip's current outbound
 * pick, for a stale return. ``airline`` names the shown flight's carriers
 * ("SAS"), put before its flight numbers.
 */
export function rowSummary(
  leg: TripLegDetail,
  state: LegRowState,
  outboundLabel?: string | null,
  airline?: string | null,
): string {
  const named = (label: string) => (airline ? `${airline} ${label}` : label);
  switch (state) {
    case "picked":
      return named(leg.picked_label ?? leg.picked_key ?? "");
    case "cheapest": {
      const cheapest = shownOption(leg);
      return cheapest ? `Cheapest today: ${named(cheapest.label)}` : "Checking prices";
    }
    case "pick_not_listed":
      return `${leg.picked_label ?? leg.picked_key} was not listed today`;
    case "not_on_one_ticket":
      return `${leg.picked_label ?? leg.picked_key} isn't sold on one ticket with your other flights`;
    case "pricing":
      return leg.picked_label ? named(leg.picked_label) : rowSummary(leg, "cheapest", null, airline);
    case "failed":
      return "Couldn't price this. Try again";
    case "no_price":
      return "No price today";
    case "no_fare":
      return "No price for your fare settings today";
    case "pending":
      return "Not priced yet";
    case "stale_return":
      return `Updating for ${outboundLabel ?? leg.board?.assumes_label ?? ""}`.trim();
    case "bought":
      return leg.picked_label ? named(leg.picked_label) : "Bought";
  }
}

/** What an option's price means on this leg. */
export function priceColumnLabel(ticket: TripTicketOut, leg: TripLegDetail, board: LegBoard | null): string {
  if (ticket.kind === "one_way") return "Price";
  if (ticket.kind === "round_trip") {
    if ((ticket.leg_ids ?? [])[0] === leg.id) return "Round trip from";
    return board?.assumes_label ? `Round trip total with ${board.assumes_label}` : "Round trip total";
  }
  // SearchApi lists a multi-city ticket flight by flight, each priced with the ones before it.
  if (ticket.provider === "searchapi" && (board?.options ?? [])[0]?.price_kind === "from") return "One ticket from";
  return "Total with your other flights";
}

export interface OptionGroup {
  label: string;
  priceLabel: string;
  /** Flights priced only on their own one-way ticket. */
  separate: boolean;
  options: LegOption[];
}

const flights = (n: number) => `${n} ${n === 1 ? "flight" : "flights"}`;

/**
 * A leg's list as it is shown. A multi-city leg lists Matrix's one-ticket
 * totals first, then flights priced only on their own one-way ticket; each
 * kind gets its own heading so a total is never read against a one-way fare.
 * Any other list, or one with a single kind of price, keeps one plain heading.
 */
export function optionGroups(ticket: TripTicketOut, leg: TripLegDetail, board: LegBoard | null): OptionGroup[] {
  const options = board?.options ?? [];
  const separate = ticket.kind === "multi_city" ? options.filter((o) => o.price_kind === "one_way") : [];
  const oneTicket = options.filter((o) => !separate.includes(o));
  const plain = priceColumnLabel(ticket, leg, board);
  if (separate.length === 0) return [{ label: flights(options.length), priceLabel: plain, separate: false, options }];
  const groups: OptionGroup[] = [];
  if (oneTicket.length > 0) {
    groups.push({ label: `${flights(oneTicket.length)} on one ticket`, priceLabel: plain, separate: false, options: oneTicket });
  }
  // With the other flight's own fare known, a separate flight is priced as both flights on two tickets.
  const twoTickets = separate.some((o) => o.separate_total != null);
  groups.push({
    label: `${flights(separate.length)} sold separately`,
    priceLabel: twoTickets ? "Total on two tickets" : "One way",
    separate: true,
    options: separate,
  });
  return groups;
}

/**
 * "via Skiplagged today" when a round trip was priced by a fallback source.
 * Kiwi never says whether a round trip is one ticket or two one-ways, so its tag does.
 */
export function providerTag(ticket: TripTicketOut): string | null {
  if (ticket.kind !== "round_trip" || !ticket.provider) return null;
  if (ticket.provider === "fast_flights" || ticket.provider === "searchapi") return null;
  const via = `via ${PROVIDER_NAMES[ticket.provider] ?? ticket.provider} today`;
  return ticket.provider === "kiwi" ? `${via}, may be two tickets` : via;
}

/**
 * The note under a round trip's price when two one-way tickets cost less, or when
 * no one ticket has its flights. ``legId`` is the leg to book on its own to track
 * the two tickets instead. The server sends ``two_tickets`` only in those cases.
 */
export function twoTicketNote(
  ticket: TripTicketOut,
  money: (amount: string) => string,
  nameOf: (code: string) => string,
): { headline: string; detail: string; legId: string } | null {
  const two = ticket.two_tickets;
  if (!two || two.flights.length !== 2) return null;
  const [first, second] = two.flights.map((flight) => {
    const airline = carrierNames(flight.carriers ?? [], nameOf);
    return `${airline ? `${airline} ` : ""}${flight.label} for ${money(flight.price)}`;
  });
  return {
    headline:
      two.savings == null
        ? `${money(two.total)} on two tickets`
        : `${money(two.savings)} less on two tickets: ${money(two.total)}`,
    detail: `${first} and ${second}, each booked one-way`,
    legId: two.flights[1].leg_id,
  };
}

export const TRACK_TWO_TICKETS_TEXT = "Track as two tickets";

/** The airports in travel order, a gap's airports both kept: ["SFO", "NRT", "KIX", "SFO"]. */
export function routeChain(legs: { origin: string; destination: string }[]): string[] {
  const chain: string[] = [];
  for (const leg of legs) {
    if (chain[chain.length - 1] !== leg.origin) chain.push(leg.origin);
    chain.push(leg.destination);
  }
  return chain;
}

export function heroLabel(legs: TripLegDetail[], hasHotel: boolean, flightsPaused = false): string {
  if (flightsPaused) return "Hotel only";
  const lead = legs.length > 0 && legs.every((leg) => leg.picked_key) ? "Your pick" : "Cheapest right now";
  return `${lead}, ${hasHotel ? "flights and hotel" : "flights"}`;
}

/**
 * The checks that priced the trip's current flights, in input order. A check
 * made for other picks counts when it found these flights too (the API gives it
 * the current key), so days without one are gaps, not the start of the series.
 */
export function flightSeries<T extends { flight_basis_key?: string | null }>(
  history: T[],
  basisKey: string | null,
): T[] {
  return basisKey ? history.filter((snapshot) => snapshot.flight_basis_key === basisKey) : [];
}

/**
 * Any ticket being priced after a change: the page polls until none is. A
 * "pending" ticket has never been priced and may wait for the daily run, so it
 * is not polled; "pricing" ends when the server's grace period does.
 */
export function isPricing(tickets: TripTicketOut[]): boolean {
  return tickets.some((ticket) => ticket.status === "pricing");
}

/** The ticket every leg is on unless booked on its own (the server's SHARED_TICKET_POSITION). */
const SHARED_TICKET_POSITION = 0;

/** What a leg's grouping link does: split it off a shared ticket, join it back, or nothing. */
export function groupingAction(ticket: TripTicketOut | undefined): "split" | "join" | null {
  if (!ticket) return null;
  if (ticket.position !== SHARED_TICKET_POSITION) return "join";
  return (ticket.leg_ids ?? []).length > 1 ? "split" : null;
}

/** The first leg booked on its own ticket: the one the split note's Undo puts back. */
export function separatedLeg<L extends { ticket_id?: string | null }>(
  legs: L[],
  tickets: TripTicketOut[],
): L | undefined {
  return legs.find((leg) => groupingAction(tickets.find((t) => t.id === leg.ticket_id)) === "join");
}

/**
 * Mobile only: the trip card's and action sheet's one-line route. With
 * multi-city trips on, the legs' airports in order; otherwise origin and
 * destination joined by the trip's arrow.
 */
export function routeLine(
  trip: {
    origin_airport: string;
    destination_code: string;
    return_date?: string | null;
    legs?: { origin: string; destination: string }[] | null;
  },
  chainOn: boolean,
): string {
  const legs = trip.legs ?? [];
  if (chainOn && legs.length > 0) return routeChain(legs).join(' → ');
  return `${trip.origin_airport} ${trip.return_date ? '↔' : '→'} ${trip.destination_code}`;
}

/**
 * Mobile only: the trip total on the ticket path. A tracked flight side with
 * no price (a failed ticket, an unlisted pick) has no total, so the hero shows
 * none rather than $0 or the hotel price alone. The web page computes the same
 * rule inline.
 */
export function ticketTripTotal(
  flight: number | null,
  hotel: number,
  sides: { trackFlights: boolean; trackHotels: boolean },
): number | null {
  if (sides.trackFlights && flight === null) return null;
  return Math.round((sides.trackFlights ? (flight ?? 0) : 0) + (sides.trackHotels ? hotel : 0));
}

/** Polling and patience for a multi-city leg's board, which loads in the background. */
export const BOARD_POLL_MS = 3000;
export const BOARD_LOAD_TIMEOUT_MS = 90_000;
export const FINDING_FLIGHTS = "Finding flights. This takes up to a minute";

/**
 * The list's line while a multi-city leg's board loads, or after it failed.
 * `listed`: the one-way search has listed the leg's flights, so only the
 * one-ticket prices are still coming (a partial board holding just the pick
 * is not a list).
 */
export function boardLoadText(load: "loading" | "failed", listed: boolean): string {
  if (load === "loading") return listed ? "Getting prices on one ticket. This takes up to a minute" : FINDING_FLIGHTS;
  return listed ? "Couldn't get prices on one ticket." : "Couldn't load flights.";
}

/**
 * A multi-city leg's board is filled on request when it lists only the picked
 * flight (`partial`) or assumes other picks (`stale`). A board missing because
 * the trip has had no price check yet (no board, or a pending ticket) waits
 * for that check: the row says "Checking prices". Round-trip and one-way
 * boards come with the daily check.
 */
export function needsBoardLoad(leg: TripLegDetail, ticket: TripTicketOut | undefined): boolean {
  if (ticket?.kind !== "multi_city" || ticket.status === "pending" || !leg.board) return false;
  return leg.board.partial || leg.board.stale;
}

/**
 * Whether opening a leg of this ticket should ask for its legs' one-way fares:
 * a multi-city ticket with a leg whose board has none yet. The one-way search
 * lists the flights sold separately beside the ones on one ticket, on every
 * leg, so a pick on one leg still shows the other airlines on the next.
 */
export function needsOneWayLoad(ticket: TripTicketOut | undefined, legs: TripLegDetail[]): boolean {
  if (ticket?.kind !== "multi_city" || ticket.status === "pending") return false;
  return legs.some((leg) => leg.ticket_id === ticket.id && leg.board && !leg.board.one_way_listed);
}

/**
 * Names one ask for a ticket's one-way fares: the ticket and its boards. A new
 * price check writes new boards, so the screen may ask again for those.
 */
export function oneWayLoadKey(ticket: TripTicketOut, legs: TripLegDetail[]): string {
  const boards = legs.filter((leg) => leg.ticket_id === ticket.id).map((leg) => leg.board?.created_at ?? "");
  return [ticket.id, ...boards].join("|");
}

/** The open list's line while the one-way search runs, and while its ticket is priced for a new pick. */
export const ONE_WAY_LOADING_TEXT = "Finding flights sold separately";
export const PRICING_LIST_TEXT = "Getting prices with your new pick. This takes up to a minute";

/**
 * The open list's line while its prices are out of date for a new pick, or null
 * when they still hold. A multi-city total depends on every other pick. A round
 * trip's returns depend only on the outbound, and its outbounds and a one-way
 * ticket's flights on nothing else, so those lists stay as they are.
 */
export function pricingListText(
  leg: TripLegDetail,
  ticket: TripTicketOut | undefined,
  outboundLabel?: string | null,
): string | null {
  if (ticket?.status !== "pricing") return null;
  if (ticket.kind === "multi_city") return PRICING_LIST_TEXT;
  if (!leg.board?.stale) return null;
  return `Getting return prices for ${outboundLabel ?? "your new pick"}. This takes a few seconds`;
}

/**
 * The trip with a pick shown as saved, before the server answers. Only the
 * leg's own pick changes: its prices come with the answer.
 */
export function withPick<T extends { legs?: TripLegDetail[] }>(trip: T, legId: string, key: string | null): T {
  return {
    ...trip,
    legs: (trip.legs ?? []).map((leg) => {
      if (leg.id !== legId) return leg;
      const option = (leg.board?.options ?? []).find((o) => o.key === key);
      return { ...leg, picked_key: key, picked_label: key === null ? null : (option?.label ?? key) };
    }),
  };
}

/**
 * Which flights the verdict and chart describe. While a new pick is being
 * checked and has no checks of its own yet, they keep the last flights they
 * showed (``settled``) instead of going blank and filling in again.
 */
export function shownBasisKey(
  history: { flight_basis_key?: string | null }[],
  current: string | null,
  settled: string | null,
  pricing: boolean,
): string | null {
  if (!pricing || !current || !settled) return current;
  return history.some((snapshot) => snapshot.flight_basis_key === current) ? current : settled;
}

/**
 * A flight sold separately on a two-flight ticket, priced as two tickets: the
 * other flight's own one-way fare, and how the two tickets compare with the
 * one ticket for the current picks (positive: dearer). Null for any other row.
 */
export function separateFare(
  option: LegOption,
  ticket: TripTicketOut,
): { total: number; otherFare: number; difference: number | null } | null {
  if (option.price_kind !== "one_way" || option.separate_total == null) return null;
  const total = Number(option.separate_total);
  const oneTicket = ticket.status === "ok" && ticket.price != null ? Number(ticket.price) : null;
  return {
    total,
    otherFare: total - Number(option.price),
    difference: oneTicket == null ? null : Math.round(total - oneTicket),
  };
}

/** "$985 more than one ticket", from the difference and its formatted size. */
export function compareText(difference: number, formatted: string): string {
  if (difference === 0) return "Same as one ticket";
  return `${formatted} ${difference > 0 ? "more" : "less"} than one ticket`;
}

/**
 * Where an opened leg's board load stands. `startedAt` is when it was asked
 * for (null: not asked). Loading lasts until the board is whole; after 90
 * seconds without that, it timed out.
 */
export function boardLoadState(
  leg: TripLegDetail,
  ticket: TripTicketOut | undefined,
  startedAt: number | null,
  now: number,
): "idle" | "loading" | "timed_out" {
  if (startedAt === null || !needsBoardLoad(leg, ticket)) return "idle";
  return now - startedAt >= BOARD_LOAD_TIMEOUT_MS ? "timed_out" : "loading";
}

/**
 * Opening a row asks for its board when the board needs loading and no load
 * is under way. A load that timed out (or was refused) asks again.
 */
export function shouldRequestBoard(
  leg: TripLegDetail | undefined,
  ticket: TripTicketOut | undefined,
  startedAt: number | null,
  now: number,
): boolean {
  if (!leg || !needsBoardLoad(leg, ticket)) return false;
  return boardLoadState(leg, ticket, startedAt, now) !== "loading";
}

/**
 * Board loads still worth remembering after the trip is re-read: a leg whose
 * board no longer needs loading (complete, or the leg is gone) is forgotten,
 * so a later partial board is asked for again. Returns `starts` itself when
 * nothing is forgotten.
 */
export function pruneBoardStarts(
  starts: Readonly<Record<string, number>>,
  legs: TripLegDetail[],
  tickets: TripTicketOut[],
): Readonly<Record<string, number>> {
  const kept = Object.entries(starts).filter(([legId]) => {
    const leg = legs.find((l) => l.id === legId);
    return leg !== undefined && needsBoardLoad(leg, tickets.find((t) => t.id === leg.ticket_id));
  });
  return kept.length === Object.keys(starts).length ? starts : Object.fromEntries(kept);
}

/** The Flights section while the trip's flight prices are paused: the last price and its date. */
export function pausedFlightsLine(trip: {
  last_flight_price?: string | null;
  last_flight_price_at?: string | null;
}): { title: string; detail: string | null } {
  const title = "Flight prices for this trip are paused";
  if (trip.last_flight_price == null) return { title, detail: null };
  const price = `Last price ${formatMoneyString(trip.last_flight_price)}`;
  const when = trip.last_flight_price_at ? formatLocalShortDate(trip.last_flight_price_at) : null;
  return { title, detail: when && when !== "—" ? `${price} on ${when}` : price };
}

/** States whose row shows its ticket's price: a flight is listed and priced. */
const PRICED_STATES: ReadonlySet<LegRowState> = new Set<LegRowState>(["picked", "cheapest", "stale_return"]);

/**
 * Whether a row carries its ticket's price: only a flight booked on its own
 * ticket does. A ticket for several flights is one price, shown once over the
 * rows, never repeated on each.
 */
export function priceOnRow(ticket: TripTicketOut | undefined): boolean {
  return (ticket?.leg_ids ?? []).length <= 1;
}

/**
 * What goes where a ticket's price is shown: the price, "Pricing", or nothing.
 * A new pick whose fare is already listed shows it while the check runs.
 */
export function ticketPriceShown(
  ticket: TripTicketOut | undefined,
  states: LegRowState[],
): "price" | "pricing" | null {
  if (!ticket || states.length === 0) return null;
  // The ticket's own status first: a row's state can hide it (a board loading on request).
  if (ticket.status === "pricing") return ticket.price == null ? "pricing" : "price";
  if (states.includes("pricing")) return "pricing";
  if (ticket.price == null || !states.every((state) => PRICED_STATES.has(state))) return null;
  return "price";
}

/** The line over the rows for a ticket with several flights: the flights it covers. */
export function ticketHeading(
  ticket: TripTicketOut,
  legs: readonly { id: string; origin: string; destination: string }[],
): string {
  const ids = ticket.leg_ids ?? [];
  if (ticket.kind === "round_trip" && ticket.provider === "kiwi") return "Both flights";
  if (ids.length === legs.length) {
    return ids.length === 2 ? "One ticket for both flights" : `One ticket for all ${ids.length} flights`;
  }
  const routes = legs.filter((leg) => ids.includes(leg.id)).map((leg) => `${leg.origin} to ${leg.destination}`);
  const last = routes.pop();
  return `One ticket for ${routes.length > 0 ? `${routes.join(", ")} and ${last}` : last}`;
}

/** The flight a row describes: the pick, or the one the price is for, else the cheapest listed. */
export function shownOption(leg: TripLegDetail): LegOption | undefined {
  const options = leg.board?.options ?? [];
  if (leg.picked_key) return options.find((option) => option.key === leg.picked_key);
  return options.find((option) => option.priced) ?? options[0];
}

/** The carriers flying an option, in order and each once: its own list, else its segments'. */
export function optionCarriers(option: Pick<LegOption, "carriers" | "segments"> | undefined): string[] {
  if (!option) return [];
  const listed = (option.carriers ?? []).length > 0 ? (option.carriers ?? []) : (option.segments ?? []).map((s) => s.carrier_code);
  return [...new Set(listed.filter((code): code is string => Boolean(code)).map((code) => code.toUpperCase()))];
}

/** The carriers' names for a row or option: "SAS", "SAS & Lufthansa", "SAS, Lufthansa & United". */
export function carrierNames(codes: string[], nameOf: (code: string) => string): string | null {
  const names = [...new Set(codes.map(nameOf))];
  if (names.length === 0) return null;
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

/**
 * The trip's flights by name, for wherever the page names them as one thing:
 * "Lufthansa LH459 + Austrian OS73". Flights in a row on one airline name it
 * once ("TAP Portugal TP238 + TP237"). Null when any flight is not known yet,
 * so part of a trip is never named as the whole.
 */
export function flightsLabel(legs: TripLegDetail[], nameOf: (code: string) => string): string | null {
  if (legs.length === 0) return null;
  const parts: string[] = [];
  let before: string | null = null;
  for (const leg of legs) {
    // Returns listed for another outbound are not this trip's flights.
    const shown = leg.board?.stale && !leg.picked_key ? undefined : shownOption(leg);
    const flight = leg.picked_label ?? leg.picked_key ?? shown?.label;
    if (!flight) return null;
    const airline = carrierNames(optionCarriers(shown), nameOf);
    parts.push(airline && airline !== before ? `${airline} ${flight}` : flight);
    before = airline;
  }
  return parts.join(" + ");
}

const CABIN_NAMES: Record<string, string> = {
  economy: "Economy",
  premium_economy: "Premium economy",
  business: "Business",
  first: "First class",
};

/** What the flights' price covers: "Business, total for 2 adults". */
export function priceCovers(cabin: string | null | undefined, adults: number | null | undefined): string {
  const count = adults ?? 1;
  const name = CABIN_NAMES[cabin ?? "economy"] ?? cabin;
  return `${name}, total for ${count} ${count === 1 ? "adult" : "adults"}`;
}

export type FlightSegment = components["schemas"]["FlightSegment"];

/** An itinerary in travel order: each flight, and the wait between two flights when both times are known. */
export type ItineraryStep =
  | { kind: "flight"; segment: FlightSegment }
  | { kind: "layover"; minutes: number; airport: string; changeTo: string | null };

const HAS_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * Minutes from landing to the next takeoff. Both times are local, read with
 * their offsets, or both without one (the same airport's clock). Anything else,
 * a missing time, or a gap that is not positive gives null: a layover is shown
 * only from two known times, never guessed.
 */
export function layoverMinutes(arrival?: string | null, departure?: string | null): number | null {
  if (!arrival || !departure) return null;
  const offsets = HAS_OFFSET.test(arrival);
  if (offsets !== HAS_OFFSET.test(departure)) return null;
  const read = (iso: string) => Date.parse(offsets ? iso : `${iso}Z`);
  const diff = read(departure) - read(arrival);
  if (!Number.isFinite(diff) || diff <= 0) return null;
  return Math.round(diff / 60000);
}

/** An option's flights with the layovers between them. A layover without both times is left out. */
export function itinerarySteps(option: Pick<LegOption, "segments"> | undefined): ItineraryStep[] {
  const segments = option?.segments ?? [];
  const steps: ItineraryStep[] = [];
  segments.forEach((segment, index) => {
    const before = segments[index - 1];
    if (before) {
      const minutes = layoverMinutes(before.arrival_time, segment.departure_time);
      const airport = before.arrival_airport ?? segment.departure_airport;
      if (minutes !== null && airport) {
        const changeTo =
          before.arrival_airport && segment.departure_airport && before.arrival_airport !== segment.departure_airport
            ? segment.departure_airport
            : null;
        steps.push({ kind: "layover", minutes, airport, changeTo });
      }
    }
    steps.push({ kind: "flight", segment });
  });
  return steps;
}

function minutesText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest}m`;
  return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
}

/** "1h 15m in MUC", or "2h 30m, change to LGW" when the next flight leaves from another airport. */
export function layoverText(step: Extract<ItineraryStep, { kind: "layover" }>): string {
  const wait = minutesText(step.minutes);
  return step.changeTo ? `${wait}, change to ${step.changeTo}` : `${wait} in ${step.airport}`;
}

const SHORT_WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });

/** The local weekday ("Sat") of a flight time on another day than the leg's date, else null. */
export function otherDay(iso: string | null | undefined, legDate: string): string | null {
  const day = iso?.slice(0, 10);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day === legDate) return null;
  return SHORT_WEEKDAY.format(new Date(`${day}T00:00:00Z`));
}

const SEAT_TEXT: Record<string, string> = {
  free: "seat selection included",
  fee: "seat selection costs extra",
  none: "no seat selection",
  unknown: "seat selection not listed",
};

/**
 * Who sells a ticket at its price and whether choosing a seat is part of it:
 * "United Business, seat selection included". A ticket with no fare the trip's
 * settings allow says what was left out and what it costs; a priced one says what
 * a cheaper fare they leave out costs, so the price can be squared with Google's. Null when the source
 * names no seller.
 */
export function fareText(ticket: TripTicketOut | undefined, money: (amount: string) => string): string | null {
  const fare = ticket?.fare;
  if (!fare) return null;
  const name = [fare.seller, fare.name].filter(Boolean).join(" ");
  if (ticket.status === "no_fare") {
    const price = fare.left_out_price == null ? "" : ` for ${money(fare.left_out_price)}`;
    const settings = [fare.basic && 'basic fares', !fare.sold_by_airline && 'travel agencies'].filter(Boolean).join(' and ');
    return `No fare fits your settings today. The cheapest left out is ${name}${price}. To track it, include ${settings} in Flight Preferences`;
  }
  if (ticket.status !== "ok") return null;
  const cheaper = fare.left_out_price == null ? "" : `. Your settings leave out a ${money(fare.left_out_price)} fare`;
  return `${name}, ${SEAT_TEXT[fare.seat ?? "unknown"]}${cheaper}`;
}

/**
 * The note over an open list whose prices are each flight's lowest from any
 * seller: the fare settings apply once a flight is picked. Null for other sources.
 */
export function listNote(ticket: TripTicketOut | undefined): string | null {
  if (ticket?.provider !== "searchapi") return null;
  return "Lowest price from any seller. Pick a flight to get its price for your fare settings.";
}
