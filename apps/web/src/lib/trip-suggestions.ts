/**
 * What the trip form fills in for the traveler. The web twin of the same
 * helpers in apps/mobile/lib/trip-form.ts: keep the two in step.
 */
import { addDays, differenceInCalendarDays, format, isSameMonth, startOfDay } from "date-fns";
import { airports } from "../data/airports";

/** The API takes at most four adults to a room. */
const MAX_ADULTS_PER_ROOM = 4;

/** The place an airport code serves ("Kahului" for OGG), or undefined for an unknown code. */
export function placeForAirport(code: string): string | undefined {
  const wanted = code.trim().toUpperCase();
  const airport = airports.find((candidate) => candidate.code === wanted);
  return airport && (airport.city || airport.code);
}

/** "Maui · Aug 20–27", "Kahului · Aug 28 – Sep 3" across months, "Maui · Aug 20" one-way. */
export function suggestTripName(
  place: string,
  depart: Date | undefined,
  returns: Date | undefined
): string {
  if (!depart) return place.slice(0, 100);
  const from = format(depart, "MMM d");
  if (!returns) return `${place} · ${from}`.slice(0, 100);
  const range = isSameMonth(depart, returns)
    ? `${from}–${format(returns, "d")}`
    : `${from} – ${format(returns, "MMM d")}`;
  return `${place} · ${range}`.slice(0, 100);
}

/** As few rooms as fit everyone, then the smallest per-room count that still does (5 adults: 2 rooms of 3). */
export function hotelOccupancy(adults: number): { rooms: number; adultsPerRoom: number } {
  const total = Math.max(1, Math.trunc(adults) || 1);
  const rooms = Math.ceil(total / MAX_ADULTS_PER_ROOM);
  return { rooms, adultsPerRoom: Math.ceil(total / rooms) };
}

/** Nights between two dates, or undefined without a stay of at least one. */
export function nightsBetween(depart: Date | undefined, returns: Date | undefined): number | undefined {
  if (!depart || !returns) return undefined;
  const nights = differenceInCalendarDays(returns, depart);
  return nights > 0 ? nights : undefined;
}

export type DateStep = "depart" | "return";

export interface TripDates {
  depart: Date | undefined;
  returns: Date | undefined;
}

/**
 * One tap in the round-trip calendar. Departure first, then return. A departure
 * moved past the return keeps the trip's length; a day on or before the
 * departure, tapped as the return, is a new departure. `next` is what the
 * calendar asks for now, or null when both dates are in.
 */
export function pickTripDate(
  step: DateStep,
  day: Date,
  dates: TripDates,
  maxDate: Date
): TripDates & { next: DateStep | null } {
  const { depart, returns } = dates;
  if (step === "return" && depart && differenceInCalendarDays(day, depart) > 0) {
    return { depart, returns: day, next: null };
  }
  if (step === "return" || !returns) return { depart: day, returns: undefined, next: "return" };
  if (differenceInCalendarDays(returns, day) > 0) return { depart: day, returns, next: "return" };
  const shifted = addDays(day, nightsBetween(depart, returns) ?? 1);
  return {
    depart: day,
    returns: startOfDay(shifted) <= startOfDay(maxDate) ? shifted : undefined,
    next: "return",
  };
}
