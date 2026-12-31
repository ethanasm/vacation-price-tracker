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
    // No one ticket has this pick with the flights before it.
    const pick = (leg.board?.options ?? []).find((option) => option.key === leg.picked_key);
    if (!pick) return "not_on_one_ticket";
  }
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

/** What an option's price means on this leg. SearchApi's rows say "from" themselves (see `optionPrice`). */
export function priceColumnLabel(ticket: TripTicketOut, leg: TripLegDetail, board: LegBoard | null): string {
  const from = ticket.provider === "searchapi" ? "" : " from";
  if (ticket.kind === "one_way") return "Price";
  if (ticket.kind === "round_trip") {
    if ((ticket.leg_ids ?? [])[0] === leg.id) return `Round trip${from}`;
    return board?.assumes_label ? `Round trip total with ${board.assumes_label}` : "Round trip total";
  }
  // A multi-city ticket is listed flight by flight, each priced with the ones before it.
  if ((board?.options ?? [])[0]?.price_kind === "from") return `One ticket${from}`;
  return "Total with your other flights";
}

/**
 * An option's price as its row shows it: the ticket at a fare the trip's
 * settings allow. The flight the ticket's price is for shows that price, so the
 * pick and the total agree; another flight shows its fare when it was looked up.
 * Otherwise all that is known is the lowest price from any seller, which the
 * settings may leave out, so it reads "from". While a pick is saving, the
 * ticket's price is still the last pick's.
 */
export function optionPrice(
  option: LegOption,
  leg: TripLegDetail,
  ticket: TripTicketOut | undefined,
  saving: boolean,
): { price: string; from: boolean } {
  const tracked = leg.picked_key ? option.key === leg.picked_key : option.priced === true;
  const priced = ticket?.status === "ok" || ticket?.status === "pricing";
  if (ticket?.provider !== "searchapi") return { price: option.price, from: false };
  if (tracked && priced && !saving && ticket.price != null) return { price: ticket.price, from: false };
  if (option.fare_price != null) return { price: option.fare_price, from: false };
  return { price: option.price, from: true };
}

/** "12 flights", over an open list. */
export function flightsCount(board: LegBoard | null): string {
  const count = (board?.options ?? []).length;
  return `${count} ${count === 1 ? "flight" : "flights"}`;
}

/** The airports in travel order, a gap's airports both kept: ["SFO", "NRT", "KIX", "SFO"]. */
export function routeChain(legs: { origin: string; destination: string }[]): string[] {
  const chain: string[] = [];
  for (const leg of legs) {
    if (chain[chain.length - 1] !== leg.origin) chain.push(leg.origin);
    chain.push(leg.destination);
  }
  return chain;
}

/** Whether every flight is one the user picked. */
export function allFlightsPicked(legs: TripLegDetail[]): boolean {
  return legs.length > 0 && legs.every((leg) => leg.picked_key);
}

/** Whether at least one flight is one the user picked. */
export function anyFlightPicked(legs: TripLegDetail[]): boolean {
  return legs.some((leg) => Boolean(leg.picked_key));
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
 * is not polled; "pricing" ends with its check.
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

/** A check slower than this says so. Most take 15 to 30 seconds. */
export const SLOW_PRICING_MS = 45_000;
export const SLOW_PRICING_TEXT = "This check is taking longer than usual. Prices show here when it finishes";

/**
 * The open list's line while it is out of date for a new pick, or null when it
 * still holds. A list depends only on the flights before it on its ticket, so
 * picking from the last list, or from the only one, changes none.
 */
export function pricingListText(
  leg: TripLegDetail,
  ticket: TripTicketOut | undefined,
  outboundLabel?: string | null,
): string | null {
  if (ticket?.status !== "pricing" || !leg.board?.stale) return null;
  return `Getting prices with ${outboundLabel ?? "your new pick"}. This usually takes under 30 seconds`;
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

/** What every panel says from a new pick until its prices are in. */
export const CHECKING_PRICE = "Checking today's price";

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

const LEFT_OUT_SEAT: Record<string, string> = {
  fee: "where seat selection costs extra",
  none: "which has no seat selection",
};

/** The cheaper fare a priced ticket's settings leave out, and why: ". Your settings leave out United Base First for $2,756, where seat selection costs extra". */
function leftOutText(fare: NonNullable<TripTicketOut["fare"]>, money: (amount: string) => string): string {
  if (fare.left_out_price == null) return "";
  const other = fare.left_out;
  // Checks before 2026-12-30 saved only its price.
  if (!other) return `. Your settings leave out a ${money(fare.left_out_price)} fare`;
  const name = [other.seller, other.name].filter(Boolean).join(" ");
  const why = other.sold_by_airline === false ? "a travel agency's fare" : (LEFT_OUT_SEAT[other.seat ?? "unknown"] ?? "a basic fare");
  return `. Your settings leave out ${name} for ${money(fare.left_out_price)}, ${why}`;
}

/**
 * Who sells a ticket at its price and whether choosing a seat is part of it:
 * "United Business, seat selection included". A ticket with no fare the trip's
 * settings allow says what was left out and what it costs; a priced one says what
 * a cheaper fare they leave out costs, so the price can be squared with Google's. Null when the source
 * names no seller.
 */
export function fareText(ticket: TripTicketOut | undefined, money: (amount: string) => string): string | null {
  const fare = ticket?.fare;
  if (ticket?.status === "pricing") return "Checking who sells these flights at your fare settings";
  if (!fare) return null;
  const name = [fare.seller, fare.name].filter(Boolean).join(" ");
  if (ticket.status === "no_fare") {
    const price = fare.left_out_price == null ? "" : ` for ${money(fare.left_out_price)}`;
    const settings = [fare.basic && 'basic fares', !fare.sold_by_airline && 'travel agencies'].filter(Boolean).join(' and ');
    return `No fare fits your settings today. The cheapest left out is ${name}${price}. To track it, include ${settings} in Flight Preferences`;
  }
  if (ticket.status !== "ok") return null;
  return `${name}, ${SEAT_TEXT[fare.seat ?? "unknown"]}${leftOutText(fare, money)}`;
}

/**
 * The note over an open list with a "from" price: it is the flight's lowest from
 * any seller, and the fare settings apply once it is picked. Null when no row says "from". A list
 * whose new prices failed says that instead.
 */
export function listNote(leg: TripLegDetail, ticket: TripTicketOut | undefined, saving: boolean): string | null {
  if (ticket?.status === "failed" && leg.board?.stale) {
    return "Couldn't get prices with your new pick. These are from before it.";
  }
  if (!(leg.board?.options ?? []).some((option) => optionPrice(option, leg, ticket, saving).from)) return null;
  return "“From” is the lowest price from any seller. Pick a flight to see its price for your fare settings.";
}
