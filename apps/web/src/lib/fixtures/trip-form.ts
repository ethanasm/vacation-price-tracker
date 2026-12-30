import type { TripFormData, TripFormErrors, TripPayload } from "@/components/trip-form/types";

// Create dynamic dates that are always valid (30 days and 40 days from now)
const getBaseDate = () => {
  const date = new Date();
  date.setDate(date.getDate() + 30);
  date.setHours(0, 0, 0, 0);
  return date;
};

const getReturnDate = () => {
  const date = new Date();
  date.setDate(date.getDate() + 40);
  date.setHours(0, 0, 0, 0);
  return date;
};

// Format date as YYYY-MM-DD for API payloads
const formatDate = (date: Date) => date.toISOString().split("T")[0];

export const baseTripFormData: TripFormData = {
  name: "Summer Trip",
  originAirport: "SFO",
  destinationCode: "LAX",
  tripType: "round_trip",
  isRoundTrip: true,
  departDate: getBaseDate(),
  returnDate: getReturnDate(),
  legs: [],
  adults: "1",
  trackFlights: true,
  trackHotels: true,
  flightPrefs: {
    cabin: "economy",
    stopsMode: "any",
    airlines: [], includeBasicFares: false, includeAgencyFares: false
  },
  hotelPrefs: {
    rooms: "1",
    adultsPerRoom: "2",
    city: "Los Angeles",
    roomSelectionMode: "cheapest",
    roomTypes: [],
    views: [],
    minStarRating: "any",
  },
  notificationPrefs: {
    thresholdType: "trip_total",
    thresholdValue: "1000",
    emailEnabled: false,
  },
  flightPrefsOpen: false,
  hotelPrefsOpen: false,
};

export const emptyTripFormErrors: TripFormErrors = {};

export const tripFormErrorsFixture: TripFormErrors = {
  name: "Trip name is required",
  originAirport: "Enter a valid 3-letter airport code",
  destinationCode: "Enter a valid 3-letter airport code",
  departDate: "Departure date is required",
  returnDate: "Return date must be after departure",
  thresholdValue: "Enter a price above $0, or leave it blank",
};

export const tripPayloadFixture: TripPayload = {
  name: "Summer Trip",
  origin_airport: "SFO",
  destination_code: "LAX",
  is_round_trip: true,
  depart_date: formatDate(getBaseDate()),
  return_date: formatDate(getReturnDate()),
  adults: 1,
  track_flights: true,
  track_hotels: true,
  flight_prefs: {
    airlines: [],
    stops_mode: "any",
    max_stops: null,
    cabin: "economy", include_basic_fares: false, include_agency_fares: false
  },
  hotel_prefs: {
    rooms: 1,
    adults_per_room: 2,
    city: "Los Angeles",
    room_selection_mode: "cheapest",
    preferred_room_types: [],
    preferred_views: [],
    min_star_rating: null,
  },
  notification_prefs: {
    threshold_type: "trip_total",
    threshold_value: 1000,
    notify_without_threshold: false,
    email_enabled: true,
  },
};
