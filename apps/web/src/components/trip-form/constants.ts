export { MIN_STAR_RATING_ANY, MIN_STAR_RATINGS, ROOM_TYPES, VIEW_TYPES } from "../../lib/trip-filters";

export const CABIN_CLASSES = [
  { value: "economy", label: "Economy" },
  { value: "premium_economy", label: "Premium Economy" },
  { value: "business", label: "Business" },
  { value: "first", label: "First Class" },
] as const;

export const STOPS_MODES = [
  { value: "any", label: "Any number of stops" },
  { value: "nonstop", label: "Non-stop only" },
  { value: "1-stop", label: "1 stop maximum" },
] as const;

export const THRESHOLD_TYPES = [
  { value: "trip_total", label: "Total trip price" },
  { value: "flight_total", label: "Flight price only" },
  { value: "hotel_total", label: "Hotel price only" },
] as const;

export const TRAVELER_COUNTS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

export const ROOM_COUNTS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

export const ADULTS_PER_ROOM_COUNTS = [1, 2, 3, 4] as const;

/** A Multi-city trip has 2 to 6 flights (the server's MAX_LEGS_PER_TRIP). */
export const MIN_MULTI_CITY_LEGS = 2;
export const MAX_FLIGHT_LEGS = 6;

/** The fare switches in Flight Preferences. Mobile twin: apps/mobile/lib/fare-settings.ts. */
export const FARE_SETTINGS = {
  basic: {
    id: "include-basic-fares",
    title: "Include basic fares",
    hint: "Cheaper, but choosing a seat costs extra or isn't offered. Applies to every cabin.",
  },
  agencies: {
    id: "include-agency-fares",
    title: "Include travel agencies",
    hint: "Sometimes cheaper than the airline, but seat and change rules are often not listed.",
  },
} as const;
