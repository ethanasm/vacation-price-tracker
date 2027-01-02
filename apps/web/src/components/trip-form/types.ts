import type {
  CabinClass,
  StopsMode,
  RoomSelectionMode,
  ThresholdType,
} from "@/lib/api";

export interface FlightPrefsData {
  cabin: string;
  stopsMode: string;
  airlines: string[];
  includeBasicFares: boolean;
  includeAgencyFares: boolean;
}

export interface HotelPrefsData {
  rooms: string;
  adultsPerRoom: string;
  city: string;
  roomSelectionMode: string;
  roomTypes: string[];
  views: string[];
  minStarRating: string;
  /** Multi-city stay dates. Undefined follows the flights (see stayDates). */
  checkIn?: Date | undefined;
  checkOut?: Date | undefined;
}

export interface NotificationPrefsData {
  thresholdType: string;
  thresholdValue: string;
  emailEnabled: boolean;
}

export type TripType = "round_trip" | "one_way" | "multi_city";

/** One flight of a Multi-city trip as the form holds it. */
export interface TripFormLeg {
  origin: string;
  destination: string;
  date: Date | undefined;
}

/** One flight as the API takes it (`LegIn`). */
export interface TripPayloadLeg {
  origin: string;
  destination: string;
  depart_date: string;
}

export interface TripFormData {
  // Basic info
  name: string;
  originAirport: string;
  destinationCode: string;
  tripType: TripType;
  /** Derived from tripType: true only for a round trip. */
  isRoundTrip: boolean;
  departDate: Date | undefined;
  returnDate: Date | undefined;
  /** The Multi-city rows (unused for round trip and one-way). */
  legs: TripFormLeg[];
  adults: string;

  // Tracking
  trackFlights: boolean;
  trackHotels: boolean;
  /** The side is bought (edit form only): not tracked, and its switch is replaced by the record. */
  boughtFlights?: boolean;
  boughtHotels?: boolean;

  // Flight preferences
  flightPrefs: FlightPrefsData;

  // Hotel preferences
  hotelPrefs: HotelPrefsData;

  // Notification preferences
  notificationPrefs: NotificationPrefsData;

  // Section collapse state
  flightPrefsOpen: boolean;
  hotelPrefsOpen: boolean;
}

export interface TripFormErrors {
  name?: string;
  originAirport?: string;
  destinationCode?: string;
  departDate?: string;
  returnDate?: string;
  thresholdValue?: string;
  hotelCity?: string;
  hotelDates?: string;
  tracking?: string;
  /** One message per Multi-city row, under that row. */
  legs?: (string | undefined)[];
}

export type TripFormTouched = Partial<Record<keyof TripFormErrors, boolean>>;

export interface TripFormSetters {
  setName: (value: string) => void;
  setOriginAirport: (value: string) => void;
  setDestinationCode: (value: string) => void;
  blurOriginAirport: () => void;
  blurDestinationCode: () => void;
  setIsRoundTrip: (value: boolean) => void;
  setTripType: (value: TripType) => void;
  setLeg: (index: number, leg: TripFormLeg) => void;
  /** Focus left a Multi-city row: its error may show. */
  blurLeg: (index: number) => void;
  addLeg: () => void;
  removeLeg: (index: number) => void;
  /** Replace every row (loading a trip into the edit form). */
  setLegs: (legs: TripFormLeg[]) => void;
  setCheckIn: (value: Date | undefined) => void;
  setCheckOut: (value: Date | undefined) => void;
  setDepartDate: (value: Date | undefined) => void;
  setReturnDate: (value: Date | undefined) => void;
  setAdults: (value: string) => void;
  setTrackFlights: (value: boolean) => void;
  setTrackHotels: (value: boolean) => void;
  setCabin: (value: string) => void;
  setStopsMode: (value: string) => void;
  setIncludeBasicFares: (value: boolean) => void;
  setIncludeAgencyFares: (value: boolean) => void;
  setAirlines: (value: string[]) => void;
  setRooms: (value: string) => void;
  setAdultsPerRoom: (value: string) => void;
  setCity: (value: string) => void;
  setRoomSelectionMode: (value: string) => void;
  setRoomTypes: (value: string[]) => void;
  setViews: (value: string[]) => void;
  setMinStarRating: (value: string) => void;
  setThresholdType: (value: string) => void;
  setThresholdValue: (value: string) => void;
  blurThresholdValue: () => void;
  setEmailEnabled: (value: boolean) => void;
  setFlightPrefsOpen: (value: boolean) => void;
  setHotelPrefsOpen: (value: boolean) => void;
  /** Bring the tracking switches in step with the trip's purchases (see syncFormPurchases). */
  syncPurchases: (bought: Record<"flight" | "hotel", boolean>) => void;
}

/**
 * Payload for creating or updating a trip.
 * Uses enum types from the generated API for type safety.
 * Dates are required (form validation ensures they're present before submission).
 */
export interface TripPayload {
  name: string;
  origin_airport: string;
  destination_code: string;
  is_round_trip: boolean;
  depart_date: string;
  return_date: string | null;
  adults: number;
  track_flights: boolean;
  track_hotels: boolean;
  flight_prefs: {
    airlines: string[];
    stops_mode: StopsMode;
    max_stops: number | null;
    cabin: CabinClass;
    include_basic_fares: boolean;
    include_agency_fares: boolean;
  } | null;
  hotel_prefs: {
    rooms: number;
    adults_per_room: number;
    city: string;
    room_selection_mode: RoomSelectionMode;
    preferred_room_types: string[];
    preferred_views: string[];
    min_star_rating: number | null;
    check_in?: string | null;
    check_out?: string | null;
  } | null;
  notification_prefs: {
    threshold_type: ThresholdType;
    threshold_value: number;
    notify_without_threshold: boolean;
    email_enabled: boolean;
  };
  /** The flights in order: Multi-city always, and any trip type on edit when they changed. */
  legs?: TripPayloadLeg[];
}
