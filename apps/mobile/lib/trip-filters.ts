/**
 * The flight and hotel filters of a trip, and the one-line summary a closed
 * section shows. The twin of apps/web/src/lib/trip-filters.ts: keep the two in step.
 */
import { AIRLINE_NAMES } from "./airlines";

export type StopsMode = "any" | "1-stop" | "nonstop";

const CABIN_NAMES: Record<string, string> = {
  economy: "Economy",
  premium_economy: "Premium economy",
  business: "Business",
  first: "First",
};

const STOPS_NAMES: Record<string, string> = {
  any: "any stops",
  "1-stop": "1 stop at most",
  nonstop: "nonstop only",
};

export const ROOM_TYPES = ["King", "Queen", "Double", "Suite", "Studio"];

export const VIEW_TYPES = ["Ocean", "City", "Garden", "Pool", "Mountain"];

export const MIN_STAR_RATING_ANY = "any";

export const MIN_STAR_RATINGS = [
  { value: MIN_STAR_RATING_ANY, label: "Any rating" },
  { value: "2", label: "2★ or higher" },
  { value: "3", label: "3★ or higher" },
  { value: "4", label: "4★ or higher" },
  { value: "5", label: "5★ only" },
];

/** The star filter as the API takes it. */
export function minStars(value: string): number | null {
  return value === MIN_STAR_RATING_ANY ? null : Number(value);
}

export interface FlightFilters {
  cabin: string;
  stopsMode: string;
  airlines: string[];
  includeBasicFares: boolean;
  includeAgencyFares: boolean;
}

export interface HotelFilters {
  rooms: number;
  adultsPerRoom: number;
  /** "any", or the fewest stars as text. */
  minStarRating: string;
  roomTypes: string[];
  views: string[];
}

/** "United, Delta", or "United, Delta and 2 more". */
function nameList(names: string[]): string {
  const shown = names.slice(0, 2).join(", ");
  return names.length > 2 ? `${shown} and ${names.length - 2} more` : shown;
}

/** "Economy · any stops · basic fares left out" */
export function flightSummary(filters: FlightFilters): string {
  const parts = [
    CABIN_NAMES[filters.cabin] ?? filters.cabin,
    STOPS_NAMES[filters.stopsMode] ?? filters.stopsMode,
  ];
  if (filters.airlines.length > 0) {
    parts.push(nameList(filters.airlines.map((code) => AIRLINE_NAMES[code] ?? code)));
  }
  parts.push(filters.includeBasicFares ? "basic fares included" : "basic fares left out");
  if (filters.includeAgencyFares) parts.push("travel agencies included");
  return parts.join(" · ");
}

/** "1 room for 2 adults · any rating" */
export function hotelSummary(filters: HotelFilters): string {
  const { rooms, adultsPerRoom } = filters;
  const adults = adultsPerRoom === 1 ? "1 adult" : `${adultsPerRoom} adults`;
  const parts = [rooms === 1 ? `1 room for ${adults}` : `${rooms} rooms for ${adults} each`];
  const stars = MIN_STAR_RATINGS.find((option) => option.value === filters.minStarRating);
  parts.push(stars && stars.value !== MIN_STAR_RATING_ANY ? stars.label : "any rating");
  if (filters.roomTypes.length > 0) parts.push(nameList(filters.roomTypes));
  if (filters.views.length > 0) parts.push(`${nameList(filters.views)} view`);
  return parts.join(" · ");
}

/** Said when the chosen rooms can't hold everyone; null when they can. */
export function roomsTooSmall(rooms: number, adultsPerRoom: number, travelers: number): string | null {
  const fits = rooms * adultsPerRoom;
  if (fits >= travelers) return null;
  return `These rooms fit ${fits} of your ${travelers} travelers. Add a room, or more adults per room.`;
}
