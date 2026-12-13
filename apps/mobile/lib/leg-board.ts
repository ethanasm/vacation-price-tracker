/**
 * What each flight row of a trip says, from trip detail's legs and tickets.
 * Pure. Port of apps/web/src/lib/leg-board.ts, with identical behavior.
 */
import type { components } from './api/types';

export type TripLegDetail = components["schemas"]["TripLegDetail"];
export type TripTicketOut = components["schemas"]["TripTicketOut"];
export type LegBoard = components["schemas"]["LegBoard"];
export type LegOption = components["schemas"]["LegOptionOut"];

export type LegRowState =
  | "picked"
  | "cheapest"
  | "pick_not_listed"
  | "pricing"
  | "failed"
  | "no_price"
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
  if (ticket.status === "pricing") return "pricing";
  if (ticket.status === "failed") return hasOptions(leg.board) || leg.picked_key ? "failed" : "no_price";
  if (ticket.status === "paused") return "no_price";
  if (
    ticket.status === "pick_not_found" &&
    leg.picked_key &&
    !(leg.board?.options ?? []).some((option) => option.key === leg.picked_key)
  ) {
    return "pick_not_listed";
  }
  if (leg.board?.stale) return "stale_return";
  return leg.picked_key ? "picked" : "cheapest";
}

/** The row's main line. ``outboundLabel`` is the round trip's current outbound pick, for a stale return. */
export function rowSummary(leg: TripLegDetail, state: LegRowState, outboundLabel?: string | null): string {
  switch (state) {
    case "picked":
      return leg.picked_label ?? leg.picked_key ?? "";
    case "cheapest": {
      const cheapest = leg.board?.options?.[0];
      return cheapest ? `Cheapest today: ${cheapest.label}` : "Cheapest today:";
    }
    case "pick_not_listed":
      return `${leg.picked_label ?? leg.picked_key} was not listed today`;
    case "pricing":
      return leg.picked_label ?? "Pricing";
    case "failed":
      return "Couldn't price this. Try again";
    case "no_price":
      return "No price today";
    case "pending":
      return "Checking prices";
    case "stale_return":
      return `Updating for ${outboundLabel ?? leg.board?.assumes_label ?? ""}`.trim();
    case "bought":
      return leg.picked_label ?? "Bought";
  }
}

/** What an option's price means on this leg. */
export function priceColumnLabel(ticket: TripTicketOut, leg: TripLegDetail, board: LegBoard | null): string {
  if (ticket.kind === "one_way") return "Price";
  if (ticket.kind === "round_trip") {
    if ((ticket.leg_ids ?? [])[0] === leg.id) return "Round trip from";
    return board?.assumes_label ? `Round trip total with ${board.assumes_label}` : "Round trip total";
  }
  return "Total with your other flights";
}

/** "via Skiplagged today" when a round trip was priced by a fallback source. */
export function providerTag(ticket: TripTicketOut): string | null {
  if (ticket.kind !== "round_trip" || !ticket.provider || ticket.provider === "fast_flights") return null;
  return `via ${PROVIDER_NAMES[ticket.provider] ?? ticket.provider} today`;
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

export function heroLabel(legs: TripLegDetail[], hasHotel: boolean): string {
  const lead = legs.length > 0 && legs.every((leg) => leg.picked_key) ? "Your pick" : "Cheapest right now";
  return `${lead}, ${hasHotel ? "flights and hotel" : "flights"}`;
}

/** The newest unbroken run of snapshots that priced the trip's current flights, in input order. */
export function flightSeries<T extends { flight_basis_key?: string | null; created_at?: string }>(
  history: T[],
  basisKey: string | null,
): T[] {
  if (!basisKey) return [];
  const newestFirst = [...history].sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
  const run = new Set<T>();
  for (const snapshot of newestFirst) {
    if (snapshot.flight_basis_key !== basisKey) break;
    run.add(snapshot);
  }
  return history.filter((snapshot) => run.has(snapshot));
}

/** Any ticket still being priced: the page polls until none is. */
export function isPricing(tickets: TripTicketOut[]): boolean {
  return tickets.some((ticket) => ticket.status === "pricing" || ticket.status === "pending");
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
