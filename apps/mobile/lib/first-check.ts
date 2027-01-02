/**
 * What a trip's page says before its first price. The twin of
 * apps/web/src/lib/first-check.ts: keep the two in step.
 */
import { routeChain } from "./leg-board";

interface FirstCheckTrip {
  status: string;
  origin_airport: string;
  destination_code: string;
  created_at?: string | null;
  legs?: { origin: string; destination: string }[] | null;
  hotel_prefs?: { city?: string | null } | null;
  /** Kept while no check lists it, so the page has to stay for the pick to be undone. */
  picked_hotel?: unknown;
  /** Why an alert can't reach the user, when it can't. */
  alert_blocked?: string | null;
  notification_prefs?: {
    threshold_type?: string;
    email_enabled?: boolean;
    notify_without_threshold?: boolean;
    threshold_value?: string | number | null;
  } | null;
  purchases?: unknown[] | null;
  flights_paused?: boolean | null;
  current_flight_price?: string | number | null;
  current_hotel_price?: string | number | null;
  tickets?: { id?: string; status?: string | null; price?: string | number | null }[] | null;
}

interface FirstCheckSnapshot {
  flight_price?: string | number | null;
  hotel_price?: string | number | null;
}

/** The server allows a check on demand this long after the last one it started, the trip's first included. */
const RECHECK_AFTER_MS = 30 * 60_000;

/**
 * True while no check has priced anything, so one panel stands in for the page.
 * A check can save itself without a price; those count as unpriced too. The page
 * stays when a flight row has something to say: a pick that is gone, or a fare
 * the trip's settings leave out. It also stays for a picked hotel that no check
 * lists, because the hotel list is where the pick is undone.
 */
export function noPriceYet(trip: FirstCheckTrip, history: FirstCheckSnapshot[]): boolean {
  if (trip.flights_paused || (trip.purchases ?? []).length > 0 || trip.picked_hotel) return false;
  if (trip.current_flight_price != null || trip.current_hotel_price != null) return false;
  if (history.some((check) => check.flight_price != null || check.hotel_price != null)) return false;
  return !(trip.tickets ?? []).some(
    (ticket) => ticket.price != null || ticket.status === "no_fare" || ticket.status === "pick_not_found",
  );
}

/** Names a trip's tickets, to tell which ones a finished check was for: an edited flight gets new ones. */
export function ticketIds(trip: FirstCheckTrip): string {
  return (trip.tickets ?? []).map((ticket) => ticket.id).join();
}

/** True while an edited trip's new check runs. `checkedIds` are the tickets a check has already ended for. */
export function isRechecking(trip: FirstCheckTrip, checkedIds: string | null): boolean {
  return (trip.tickets ?? []).some((ticket) => ticket.status === "pricing") && ticketIds(trip) !== checkedIds;
}

export interface FirstCheckCopy {
  title: string;
  lines: string[];
  /** Offer to check again: nothing is running and the trip is still tracked. */
  canRetry: boolean;
}

/** The price an alert is about, when it isn't the whole trip's. */
const WATCHED: Record<string, string> = {
  flight_total: "the flight price",
  hotel_total: "the hotel price",
};

/** "Prices are checked every day", with what the alert does once they are in, or why it can't. */
function dailyLine({ notification_prefs: prefs, alert_blocked: blocked }: FirstCheckTrip): string {
  if (!prefs || prefs.email_enabled === false) return "After that, we check every day.";
  if (blocked) return `After that, we check every day. ${blocked}`;
  const watched = WATCHED[prefs.threshold_type ?? ""] ?? "the price";
  const target = Number(prefs.threshold_value);
  if (prefs.notify_without_threshold || !(target > 0)) {
    return `After that, we check every day and tell you when ${watched} drops.`;
  }
  const cents = Number.isInteger(target) ? 0 : 2;
  const price = `$${target.toLocaleString("en-US", { minimumFractionDigits: cents, maximumFractionDigits: cents })}`;
  return `After that, we check every day and tell you when ${watched} is ${price} or less.`;
}

/** The words for a trip with no price yet, while a check runs (`checking`) or after one ended. */
export function firstCheckCopy(
  trip: FirstCheckTrip,
  history: FirstCheckSnapshot[],
  {
    trackFlights,
    checking,
    lastCheckAt = 0,
    now = Date.now(),
  }: { trackFlights: boolean; checking: boolean; lastCheckAt?: number; now?: number },
): FirstCheckCopy {
  if (checking) {
    const legs = trip.legs ?? [];
    const stops = legs.length > 2 ? routeChain(legs) : [trip.origin_airport, trip.destination_code];
    const what = trackFlights ? stops.join(" to ") : `hotels in ${trip.hotel_prefs?.city || trip.destination_code}`;
    return {
      title: `Finding prices for ${what}`,
      lines: ["This can take a few minutes. You can leave this page.", dailyLine(trip)],
      canRetry: false,
    };
  }
  if (trip.status.toLowerCase() === "expired") {
    return {
      title: "No prices",
      lines: ["This trip's dates have passed, so it isn't checked any more."],
      canRetry: false,
    };
  }
  if (trip.status.toLowerCase() === "paused") {
    return {
      title: "No prices yet",
      lines: ["Tracking is paused. Turn it on and the next daily check will look for prices."],
      canRetry: false,
    };
  }
  const lastStart = Math.max(Date.parse(trip.created_at ?? "") || 0, lastCheckAt);
  const canRetry = now - lastStart >= RECHECK_AFTER_MS;
  // A check that saved itself with no failed ticket did look, and nothing fit.
  const looked = history.length > 0 && !(trip.tickets ?? []).some((ticket) => ticket.status === "failed");
  // Otherwise it may have broken, or found no flights at all: the server doesn't say which.
  const lines = looked
    ? ["Nothing we found fits this trip. Try fewer filters, or check the dates and airports.", "We look again every day."]
    : [
        "The last check didn't get a price. We'll try again on our own.",
        "If this keeps happening, try fewer filters, or check the dates and airports.",
      ];
  return { title: "No prices yet", lines, canRetry };
}
