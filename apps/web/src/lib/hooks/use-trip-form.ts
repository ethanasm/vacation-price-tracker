"use client";

import { useState, useCallback, useMemo, useEffect, useRef } from "react";
import { addDays, parseISO } from "date-fns";
import type {
  TripFormData,
  TripFormErrors,
  TripFormLeg,
  TripFormSetters,
  TripFormTouched,
  TripPayload,
  TripPayloadLeg,
  TripType,
} from "../../components/trip-form/types";
import {
  validateTripForm,
  hasErrors,
  tracksNothing,
  stayDates,
  LEG_BEFORE_ABOVE,
} from "../../components/trip-form/validation";
import {
  MAX_FLIGHT_LEGS,
  MIN_MULTI_CITY_LEGS,
  MIN_STAR_RATING_ANY,
} from "../../components/trip-form/constants";
import type { TripDetail, CabinClass, StopsMode, RoomSelectionMode, ThresholdType } from "../api";
import { hotelOccupancy, placeForAirport, suggestTripName } from "../trip-suggestions";
import { boughtSides, syncFormPurchases } from "../purchases";
import { alertPriceToSave } from "../alert-line";

export interface GetPayloadOptions {
  /**
   * The trip's flights as saved (edit page). When given, the payload carries
   * `legs` for any trip type whenever the flights differ from these, so a
   * multi-city trip can become a round trip or one-way.
   */
  originalLegs?: TripPayloadLeg[];
}

interface UseTripFormReturn {
  formData: TripFormData;
  setters: TripFormSetters;
  errors: TripFormErrors;
  isValid: boolean;
  validate: () => boolean;
  reset: () => void;
  /** Populate the form from an existing trip, keeping auto-generated titles synced with date/route edits. */
  seedForm: (data: TripFormData) => void;
  getPayload: (options?: GetPayloadOptions) => TripPayload;
}

/** A new row leaves from where the row above lands, on the same day. */
/**
 * Whether changing a row from ``old`` to ``leg`` moves the row below's From:
 * it follows this row's To while it is empty or still the old To.
 */
export function nextRowFollows(
  old: TripFormLeg | undefined,
  leg: TripFormLeg,
  below: TripFormLeg | undefined
): below is TripFormLeg {
  return Boolean(
    old && below && leg.destination !== old.destination && (below.origin === "" || below.origin === old.destination)
  );
}

export function nextLeg(previous: TripFormLeg | undefined): TripFormLeg {
  return { origin: previous?.destination ?? "", destination: "", date: previous?.date };
}

/** Multi-city's first two rows, from the round-trip or one-way fields. */
function seedLegs(data: TripFormData): TripFormLeg[] {
  const first = { origin: data.originAirport, destination: data.destinationCode, date: data.departDate };
  return [first, nextLeg(first)];
}

/** Two flights where the second reverses the first. */
function isPlainRoundTrip(legs: { origin: string; destination: string }[]): boolean {
  return legs.length === 2 && legs[1].origin === legs[0].destination && legs[1].destination === legs[0].origin;
}

/** Whether a trip's saved flights need Multi-city: not one flight, and not a plain round trip. */
export function isMultiCityShape(legs: { origin: string; destination: string }[]): boolean {
  return legs.length > 1 && !isPlainRoundTrip(legs);
}

function sameLegs(a: TripPayloadLeg[], b: TripPayloadLeg[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (leg, i) =>
        leg.origin === b[i].origin && leg.destination === b[i].destination && leg.depart_date === b[i].depart_date
    )
  );
}

const getDefaultFormData = (): TripFormData => ({
  // Basic info
  name: "",
  originAirport: "",
  destinationCode: "",
  tripType: "round_trip",
  isRoundTrip: true,
  departDate: undefined,
  returnDate: undefined,
  legs: [],
  adults: "1",

  // Tracking
  trackFlights: true,
  trackHotels: true,

  // Flight preferences
  flightPrefs: {
    cabin: "economy",
    stopsMode: "any",
    airlines: [],
    includeBasicFares: false,
    includeAgencyFares: false,
  },

  // Hotel preferences
  hotelPrefs: {
    rooms: "1",
    adultsPerRoom: "1",
    city: "",
    roomSelectionMode: "cheapest",
    roomTypes: [],
    views: [],
    minStarRating: MIN_STAR_RATING_ANY,
  },

  // Notification preferences
  notificationPrefs: {
    thresholdType: "trip_total",
    thresholdValue: "",
    emailEnabled: true,
  },

  // Section collapse state
  flightPrefsOpen: false,
  hotelPrefsOpen: false,
});

/** The saved alert price, blank when the alert is on any drop (0 means no price was set). */
function savedAlertPrice(prefs: TripDetail["notification_prefs"]): string {
  if (!prefs || prefs.notify_without_threshold) return "";
  const price = Number.parseFloat(prefs.threshold_value);
  return price > 0 ? String(price) : "";
}

/**
 * Convert a TripDetail from the API to TripFormData for form initialization.
 * Used when editing an existing trip.
 */
export function tripDetailToFormData(trip: TripDetail): TripFormData {
  const hasFlightPrefs = trip.flight_prefs !== null && trip.flight_prefs !== undefined;
  const hasHotelPrefs = trip.hotel_prefs !== null && trip.hotel_prefs !== undefined;
  const bought = boughtSides(trip.purchases);
  const savedLegs = [...(trip.legs ?? [])].sort((a, b) => a.position - b.position);
  const multiCity = isMultiCityShape(savedLegs);
  let tripType: TripType = trip.is_round_trip ? "round_trip" : "one_way";
  if (multiCity) tripType = "multi_city";
  else if (savedLegs.length > 0) tripType = savedLegs.length === 2 ? "round_trip" : "one_way";
  // A trip without hotel settings starts at rooms for everyone, as a new trip does.
  const occupancy = hotelOccupancy(trip.adults);
  // Hotel dates are kept only when the user moved them off the flight dates;
  // otherwise they follow the flights as those are edited.
  const firstDate = savedLegs[0]?.depart_date;
  const lastDate = savedLegs[savedLegs.length - 1]?.depart_date;
  const checkIn = trip.hotel_prefs?.check_in;
  const checkOut = trip.hotel_prefs?.check_out;
  // A one-way trip is created with one night from its departure (stayDates).
  const nextDay = trip.depart_date ? formatDateForApi(addDays(parseISO(trip.depart_date), 1)) : undefined;
  const customStay =
    Boolean(checkIn && checkOut) &&
    ((multiCity && (checkIn !== firstDate || checkOut !== lastDate)) ||
      (tripType === "one_way" && (checkIn !== trip.depart_date || checkOut !== nextDay)));

  return {
    name: trip.name,
    originAirport: trip.origin_airport,
    destinationCode: trip.destination_code,
    tripType,
    isRoundTrip: tripType === "round_trip",
    departDate: trip.depart_date ? parseISO(trip.depart_date) : undefined,
    returnDate: trip.return_date ? parseISO(trip.return_date) : undefined,
    legs: multiCity
      ? savedLegs.map((leg) => ({
          origin: leg.origin,
          destination: leg.destination,
          date: parseISO(leg.depart_date),
        }))
      : [],
    adults: String(trip.adults),

    // A bought side is off whatever its stored flag says; Undo turns it back on.
    trackFlights: !bought.flight && (trip.track_flights ?? hasFlightPrefs),
    trackHotels: !bought.hotel && (trip.track_hotels ?? hasHotelPrefs),
    boughtFlights: bought.flight,
    boughtHotels: bought.hotel,

    flightPrefs: {
      cabin: trip.flight_prefs?.cabin ?? "economy",
      stopsMode: trip.flight_prefs?.stops_mode ?? "any",
      airlines: trip.flight_prefs?.airlines ?? [],
      includeBasicFares: trip.flight_prefs?.include_basic_fares ?? false,
      includeAgencyFares: trip.flight_prefs?.include_agency_fares ?? false,
    },

    hotelPrefs: {
      rooms: String(trip.hotel_prefs?.rooms ?? occupancy.rooms),
      adultsPerRoom: String(trip.hotel_prefs?.adults_per_room ?? occupancy.adultsPerRoom),
      city: trip.hotel_prefs?.city ?? "",
      roomSelectionMode: trip.hotel_prefs?.room_selection_mode ?? "cheapest",
      roomTypes: trip.hotel_prefs?.preferred_room_types ?? [],
      views: trip.hotel_prefs?.preferred_views ?? [],
      minStarRating: trip.hotel_prefs?.min_star_rating != null
        ? String(trip.hotel_prefs.min_star_rating)
        : MIN_STAR_RATING_ANY,
      checkIn: customStay && checkIn ? parseISO(checkIn) : undefined,
      checkOut: customStay && checkOut ? parseISO(checkOut) : undefined,
    },

    notificationPrefs: {
      thresholdType: trip.notification_prefs?.threshold_type ?? "trip_total",
      thresholdValue: savedAlertPrice(trip.notification_prefs),
      emailEnabled: trip.notification_prefs?.email_enabled ?? true,
    },

    flightPrefsOpen: hasFlightPrefs,
    hotelPrefsOpen: hasHotelPrefs,
  };
}

const formatDateForApi = (date: Date | undefined): string => {
  if (!date) {
    throw new Error("Date is required but was not provided. Ensure form validation runs before getPayload.");
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const parseNumber = (value: string, fallback: number): number => {
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
};

/**
 * Rooms for a new number of travelers. They follow it until someone picks
 * their own: rooms that aren't what the old number would give are a choice.
 */
function roomsForTravelers(data: TripFormData, adults: string): TripFormData["hotelPrefs"] {
  const before = hotelOccupancy(parseNumber(data.adults, 1));
  const { rooms, adultsPerRoom } = data.hotelPrefs;
  if (rooms !== String(before.rooms) || adultsPerRoom !== String(before.adultsPerRoom)) return data.hotelPrefs;
  const now = hotelOccupancy(parseNumber(adults, 1));
  return { ...data.hotelPrefs, rooms: String(now.rooms), adultsPerRoom: String(now.adultsPerRoom) };
}

/** The trip name and hotel city the form last filled in itself. */
interface Autofilled {
  name: string;
  city: string;
}

/** The auto-generated trip title for the form's current destination and dates, if the airport is known. */
export function expectedAutoName(
  data: Pick<TripFormData, "tripType" | "destinationCode" | "departDate" | "returnDate" | "isRoundTrip" | "legs">
): string | undefined {
  const first = data.legs[0];
  const multiCity = data.tripType === "multi_city";
  const place = placeForAirport((multiCity ? first?.destination : data.destinationCode) ?? "");
  if (!place) return undefined;
  const depart = multiCity ? first?.date : data.departDate;
  let returns: Date | undefined;
  if (multiCity) returns = data.legs[data.legs.length - 1]?.date;
  else if (data.isRoundTrip) returns = data.returnDate;
  return suggestTripName(place, depart, returns);
}

/**
 * The form with its name and hotel city filled in from the destination and
 * dates. Only an empty field or the form's own last fill is replaced, and
 * never one the traveler has typed in (even to clear it).
 */
function autofill(data: TripFormData, last: Autofilled, typed: { name: boolean; city: boolean }): Autofilled {
  const first = data.legs[0];
  const multiCity = data.tripType === "multi_city";
  const place = placeForAirport((multiCity ? first?.destination : data.destinationCode) ?? "");
  if (!place) return { name: data.name, city: data.hotelPrefs.city };
  const suggestedName = expectedAutoName(data) ?? place;
  const fill = (current: string, lastFill: string, wasTyped: boolean, value: string) =>
    !wasTyped && (current === "" || current === lastFill) ? value : current;
  return {
    name: fill(data.name, last.name, typed.name, suggestedName),
    city: fill(data.hotelPrefs.city, last.city, typed.city, place),
  };
}

export function useTripForm(
  initialData?: Partial<TripFormData>,
  /**
   * fillFromDestination: fill in the trip name and hotel city from the destination (creating a trip).
   * autoUpdateName: update an auto-generated trip title when dates or route change (editing a trip).
   */
  {
    fillFromDestination = false,
    autoUpdateName = false,
  }: { fillFromDestination?: boolean; autoUpdateName?: boolean } = {}
): UseTripFormReturn {
  const [formData, setFormData] = useState<TripFormData>(() => {
    const merged = {
      ...getDefaultFormData(),
      ...initialData,
    };
    // One-way forms default hotel tracking off unless explicitly passed, without
    // marking it touched so switching back to Round trip restores it.
    if (merged.tripType === "one_way" && initialData?.trackHotels === undefined) {
      merged.trackHotels = false;
    }
    return merged;
  });
  const [errors, setErrors] = useState<TripFormErrors>({});
  const [touched, setTouched] = useState<TripFormTouched>({});
  const allTouchedRef = useRef(false);
  // The latest form, for setters that read it without being recreated.
  const formDataRef = useRef(formData);
  formDataRef.current = formData;

  const autofilled = useRef<Autofilled>({ name: "", city: "" });
  const typed = useRef({
    name: Boolean(initialData?.name),
    city: !fillFromDestination || Boolean(initialData?.hotelPrefs?.city),
  });
  // Tracks whether the traveler explicitly toggled hotel tracking (so switching
  // to One-way defaults hotel tracking off without overriding an explicit choice).
  const trackHotelsTouched = useRef(initialData?.trackHotels !== undefined);
  // The alert price the form opened with.
  const savedThreshold = useRef(initialData?.notificationPrefs?.thresholdValue ?? "");
  useEffect(() => {
    if (!fillFromDestination && !autoUpdateName) return;
    const filled = autofill(formData, autofilled.current, typed.current);
    if (filled.name === formData.name && filled.city === formData.hotelPrefs.city) return;
    if (filled.name !== formData.name) autofilled.current.name = filled.name;
    if (filled.city !== formData.hotelPrefs.city) autofilled.current.city = filled.city;
    setFormData((prev) => ({
      ...prev,
      name: filled.name,
      hotelPrefs: { ...prev.hotelPrefs, city: filled.city },
    }));
  }, [fillFromDestination, autoUpdateName, formData]);

  const touch = useCallback((field: keyof TripFormTouched) => {
    setTouched((prev) => (prev[field] ? prev : { ...prev, [field]: true }));
  }, []);

  // Create individual setters (memoized to prevent re-creation on every render)
  const setName = useCallback(
    (value: string) => {
      touch("name");
      typed.current.name = true;
      setFormData((prev) => ({ ...prev, name: value }));
    },
    [touch]
  );
  const setOriginAirport = useCallback(
    (value: string) =>
      setFormData((prev) => ({ ...prev, originAirport: value })),
    []
  );
  const setDestinationCode = useCallback(
    (value: string) =>
      setFormData((prev) => ({ ...prev, destinationCode: value })),
    []
  );
  const blurOriginAirport = useCallback(() => touch("originAirport"), [touch]);
  const blurDestinationCode = useCallback(
    () => touch("destinationCode"),
    [touch]
  );
  const setTripType = useCallback(
    (value: TripType) =>
      setFormData((prev) => {
        if (value === prev.tripType) return prev;
        // Switching to One-way defaults hotel tracking off (no return date for
        // a stay) unless the traveler already toggled hotel tracking manually.
        const hotelDefaults = !trackHotelsTouched.current && !prev.boughtHotels
          ? value === "one_way"
            ? { trackHotels: false, hotelPrefsOpen: false }
            : prev.tripType === "one_way"
              ? { trackHotels: true }
              : {}
          : {};
        if (value === "multi_city") {
          return {
            ...prev,
            ...hotelDefaults,
            tripType: value,
            isRoundTrip: false,
            legs: prev.legs.length >= MIN_MULTI_CITY_LEGS ? prev.legs : seedLegs(prev),
          };
        }
        const roundTrip = value === "round_trip";
        // Leaving Multi-city: the route comes from the rows.
        const fromLegs =
          prev.tripType === "multi_city" && prev.legs.length > 0
            ? {
                originAirport: prev.legs[0].origin,
                destinationCode: prev.legs[0].destination,
                departDate: prev.legs[0].date,
                returnDate: prev.legs[prev.legs.length - 1].date,
              }
            : {};
        const next = { ...prev, ...fromLegs, ...hotelDefaults, tripType: value, isRoundTrip: roundTrip };
        return roundTrip ? next : { ...next, returnDate: undefined };
      }),
    []
  );
  const setIsRoundTrip = useCallback(
    (value: boolean) => setTripType(value ? "round_trip" : "one_way"),
    [setTripType]
  );
  // A row's error shows once focus has left the row (or on submit), never while
  // it is being filled in.
  const [touchedLegs, setTouchedLegs] = useState<ReadonlySet<number>>(new Set());
  const blurLeg = useCallback((index: number) => {
    setTouchedLegs((current) => (current.has(index) ? current : new Set(current).add(index)));
  }, []);
  const setLeg = useCallback((index: number, leg: TripFormLeg) => {
    setFormData((prev) => {
      const old = prev.legs[index];
      const legs = prev.legs.map((current, i) => (i === index ? leg : current));
      const below = legs[index + 1];
      if (nextRowFollows(old, leg, below)) legs[index + 1] = { ...below, origin: leg.destination };
      return { ...prev, legs };
    });
  }, []);
  const addLeg = useCallback(
    () =>
      setFormData((prev) =>
        prev.legs.length >= MAX_FLIGHT_LEGS
          ? prev
          : { ...prev, legs: [...prev.legs, nextLeg(prev.legs[prev.legs.length - 1])] }
      ),
    []
  );
  const removeLeg = useCallback((index: number) => {
    setFormData((prev) => {
      if (index === 0 || prev.legs.length <= MIN_MULTI_CITY_LEGS || index >= prev.legs.length) return prev;
      return { ...prev, legs: prev.legs.filter((_, i) => i !== index) };
    });
    setTouchedLegs((current) => {
      const next = new Set<number>();
      for (const i of current) {
        if (i < index) next.add(i);
        else if (i > index) next.add(i - 1);
      }
      return next;
    });
  }, []);
  const setLegs = useCallback((legs: TripFormLeg[]) => setFormData((prev) => ({ ...prev, legs })), []);
  const setCheckIn = useCallback(
    (value: Date | undefined) =>
      setFormData((prev) => ({ ...prev, hotelPrefs: { ...prev.hotelPrefs, checkIn: value } })),
    []
  );
  const setCheckOut = useCallback(
    (value: Date | undefined) =>
      setFormData((prev) => ({ ...prev, hotelPrefs: { ...prev.hotelPrefs, checkOut: value } })),
    []
  );
  const setDepartDate = useCallback(
    (value: Date | undefined) => {
      touch("departDate");
      setFormData((prev) => ({ ...prev, departDate: value }));
    },
    [touch]
  );
  const setReturnDate = useCallback(
    (value: Date | undefined) => {
      // Cleared mid-pick, while the calendar is asking for a new return.
      if (value) touch("returnDate");
      setFormData((prev) => ({ ...prev, returnDate: value }));
    },
    [touch]
  );
  const setAdults = useCallback(
    (value: string) =>
      setFormData((prev) => ({ ...prev, adults: value, hotelPrefs: roomsForTravelers(prev, value) })),
    []
  );
  const setTrackFlights = useCallback(
    (value: boolean) => setFormData((prev) => ({ ...prev, trackFlights: value })),
    []
  );
  const setTrackHotels = useCallback((value: boolean) => {
    trackHotelsTouched.current = true;
    setFormData((prev) => ({ ...prev, trackHotels: value }));
  }, []);
  const setCabin = useCallback(
    (value: string) =>
      setFormData((prev) => ({
        ...prev,
        flightPrefs: { ...prev.flightPrefs, cabin: value },
      })),
    []
  );
  const setStopsMode = useCallback(
    (value: string) =>
      setFormData((prev) => ({
        ...prev,
        flightPrefs: { ...prev.flightPrefs, stopsMode: value },
      })),
    []
  );
  const setIncludeBasicFares = useCallback(
    (value: boolean) =>
      setFormData((prev) => ({
        ...prev,
        flightPrefs: { ...prev.flightPrefs, includeBasicFares: value },
      })),
    []
  );
  const setIncludeAgencyFares = useCallback(
    (value: boolean) =>
      setFormData((prev) => ({
        ...prev,
        flightPrefs: { ...prev.flightPrefs, includeAgencyFares: value },
      })),
    []
  );
  const setAirlines = useCallback(
    (value: string[]) =>
      setFormData((prev) => ({
        ...prev,
        flightPrefs: { ...prev.flightPrefs, airlines: value },
      })),
    []
  );
  const setRooms = useCallback(
    (value: string) =>
      setFormData((prev) => ({
        ...prev,
        hotelPrefs: { ...prev.hotelPrefs, rooms: value },
      })),
    []
  );
  const setAdultsPerRoom = useCallback(
    (value: string) =>
      setFormData((prev) => ({
        ...prev,
        hotelPrefs: { ...prev.hotelPrefs, adultsPerRoom: value },
      })),
    []
  );
  const setCity = useCallback(
    (value: string) => {
      touch("hotelCity");
      typed.current.city = true;
      setFormData((prev) => ({
        ...prev,
        hotelPrefs: { ...prev.hotelPrefs, city: value },
      }));
    },
    [touch]
  );
  const setRoomSelectionMode = useCallback(
    (value: string) =>
      setFormData((prev) => ({
        ...prev,
        hotelPrefs: { ...prev.hotelPrefs, roomSelectionMode: value },
      })),
    []
  );
  const setRoomTypes = useCallback(
    (value: string[]) =>
      setFormData((prev) => ({
        ...prev,
        hotelPrefs: { ...prev.hotelPrefs, roomTypes: value },
      })),
    []
  );
  const setViews = useCallback(
    (value: string[]) =>
      setFormData((prev) => ({
        ...prev,
        hotelPrefs: { ...prev.hotelPrefs, views: value },
      })),
    []
  );
  const setMinStarRating = useCallback(
    (value: string) =>
      setFormData((prev) => ({
        ...prev,
        hotelPrefs: { ...prev.hotelPrefs, minStarRating: value },
      })),
    []
  );
  const setThresholdType = useCallback(
    (value: string) =>
      setFormData((prev) => ({
        ...prev,
        notificationPrefs: { ...prev.notificationPrefs, thresholdType: value },
      })),
    []
  );
  // Checked once it is left: "185." on the way to "185.25" isn't an error yet.
  const blurThresholdValue = useCallback(() => touch("thresholdValue"), [touch]);
  const setThresholdValue = useCallback(
    (value: string) => {
      setFormData((prev) => ({
        ...prev,
        notificationPrefs: {
          ...prev.notificationPrefs,
          thresholdValue: value,
        },
      }));
    },
    []
  );
  const setEmailEnabled = useCallback(
    (value: boolean) =>
      setFormData((prev) => ({
        ...prev,
        notificationPrefs: { ...prev.notificationPrefs, emailEnabled: value },
      })),
    []
  );
  const setFlightPrefsOpen = useCallback(
    (value: boolean) =>
      setFormData((prev) => ({ ...prev, flightPrefsOpen: value })),
    []
  );
  const setHotelPrefsOpen = useCallback(
    (value: boolean) =>
      setFormData((prev) => ({ ...prev, hotelPrefsOpen: value })),
    []
  );

  const syncPurchases = useCallback(
    (bought: Record<"flight" | "hotel", boolean>) =>
      setFormData((prev) => ({ ...prev, ...syncFormPurchases(prev, bought) })),
    []
  );

  // Memoize the setters object to keep it stable across renders
  const setters: TripFormSetters = useMemo(
    () => ({
      setName,
      setOriginAirport,
      setDestinationCode,
      blurOriginAirport,
      blurDestinationCode,
      setIsRoundTrip,
      setTripType,
      setLeg,
      blurLeg,
      addLeg,
      removeLeg,
      setLegs,
      setCheckIn,
      setCheckOut,
      setDepartDate,
      setReturnDate,
      setAdults,
      setTrackFlights,
      setTrackHotels,
      setCabin,
      setStopsMode,
      setIncludeBasicFares,
      setIncludeAgencyFares,
      setAirlines,
      setRooms,
      setAdultsPerRoom,
      setCity,
      setRoomSelectionMode,
      setRoomTypes,
      setViews,
      setMinStarRating,
      setThresholdType,
      setThresholdValue,
      blurThresholdValue,
      setEmailEnabled,
      setFlightPrefsOpen,
      setHotelPrefsOpen,
      syncPurchases,
    }),
    [
      setName,
      setOriginAirport,
      setDestinationCode,
      blurOriginAirport,
      blurDestinationCode,
      setIsRoundTrip,
      setTripType,
      setLeg,
      blurLeg,
      addLeg,
      removeLeg,
      setLegs,
      setCheckIn,
      setCheckOut,
      setDepartDate,
      setReturnDate,
      setAdults,
      setTrackFlights,
      setTrackHotels,
      setCabin,
      setStopsMode,
      setIncludeBasicFares,
      setIncludeAgencyFares,
      setAirlines,
      setRooms,
      setAdultsPerRoom,
      setCity,
      setRoomSelectionMode,
      setRoomTypes,
      setViews,
      setMinStarRating,
      setThresholdType,
      setThresholdValue,
      blurThresholdValue,
      setEmailEnabled,
      setFlightPrefsOpen,
      setHotelPrefsOpen,
      syncPurchases,
    ]
  );

  // The edited trip's own departure, which may have passed.
  const [savedDepart, setSavedDepart] = useState<Date>();
  // Live validation: re-validate on every form change, only show errors for touched fields
  const allErrors = useMemo(() => validateTripForm(formData, savedDepart), [formData, savedDepart]);

  useEffect(() => {
    if (allTouchedRef.current) {
      setErrors(allErrors);
    } else {
      // Only show errors for touched fields
      const visibleErrors: TripFormErrors = {};
      for (const key of Object.keys(touched) as (keyof TripFormTouched)[]) {
        if (key !== "legs" && touched[key] && allErrors[key]) {
          visibleErrors[key] = allErrors[key];
        }
      }
      // A row shows its error once left; the row below also shows that it now
      // departs before this one, the one problem leaving this row can cause it.
      const legErrors = allErrors.legs?.map((error, i) =>
        touchedLegs.has(i) || (error === LEG_BEFORE_ABOVE && touchedLegs.has(i - 1)) ? error : undefined
      );
      if (legErrors?.some(Boolean)) visibleErrors.legs = legErrors;
      setErrors(visibleErrors);
    }
  }, [allErrors, touched, touchedLegs]);

  // TODO(task-10): move into validateTripForm
  const trackingError = tracksNothing(formData);
  const isValid = !hasErrors(allErrors) && !trackingError;

  const validate = useCallback((): boolean => {
    allTouchedRef.current = true;
    const newErrors = validateTripForm(formData, savedDepart);
    setErrors(newErrors);
    // A problem inside a closed section can't be seen or fixed.
    if (newErrors.hotelCity || newErrors.hotelDates) {
      setFormData((prev) => ({ ...prev, hotelPrefsOpen: true }));
    }
    return !hasErrors(newErrors);
  }, [formData, savedDepart]);

  const reset = useCallback(() => {
    setFormData(getDefaultFormData());
    setSavedDepart(undefined);
    setErrors({});
    setTouched({});
    setTouchedLegs(new Set());
    allTouchedRef.current = false;
    autofilled.current = { name: "", city: "" };
    typed.current = { name: false, city: !fillFromDestination };
    trackHotelsTouched.current = false;
    savedThreshold.current = "";
  }, [fillFromDestination]);

  const seedForm = useCallback((data: TripFormData) => {
    const auto = expectedAutoName(data);
    const matchesAuto = Boolean(auto && data.name.trim() === auto);
    autofilled.current = { name: matchesAuto ? (auto ?? "") : "", city: data.hotelPrefs.city };
    typed.current = { name: !matchesAuto, city: true };
    trackHotelsTouched.current = true;
    savedThreshold.current = data.notificationPrefs.thresholdValue;
    setFormData(data);
    setSavedDepart(data.tripType === "multi_city" ? data.legs[0]?.date : data.departDate);
    setErrors({});
    setTouched({});
    setTouchedLegs(new Set());
    allTouchedRef.current = false;
  }, []);

  const getPayload = useCallback((options: GetPayloadOptions = {}): TripPayload => {
    const {
      flightPrefs,
      hotelPrefs,
      notificationPrefs,
      trackFlights,
      trackHotels,
    } = formData;
    // Kept while the alert is off, so turning it back on finds the price again.
    const alertPrice = alertPriceToSave(notificationPrefs.thresholdValue, savedThreshold.current);
    const hasAlertPrice = alertPrice > 0;
    const multiCity = formData.tripType === "multi_city";
    const code = (value: string) => value.trim().toUpperCase();
    const origin = code(formData.originAirport);
    const destination = code(formData.destinationCode);

    // The flights in order, whatever the trip type.
    let legs: TripPayloadLeg[];
    if (multiCity) {
      legs = formData.legs.map((leg) => ({
        origin: code(leg.origin),
        destination: code(leg.destination),
        depart_date: formatDateForApi(leg.date),
      }));
    } else {
      legs = [{ origin, destination, depart_date: formatDateForApi(formData.departDate) }];
      if (formData.isRoundTrip) {
        legs.push({ origin: destination, destination: origin, depart_date: formatDateForApi(formData.returnDate) });
      }
    }
    // Create: only Multi-city sends legs. Edit: any type, when the flights changed.
    let sendLegs = multiCity;
    if (options.originalLegs) sendLegs = !sameLegs(legs, options.originalLegs);

    const first = legs[0];
    const last = legs[legs.length - 1];
    const route = multiCity
      ? {
          origin_airport: first.origin,
          destination_code: first.destination,
          is_round_trip: last.destination === first.origin,
          depart_date: first.depart_date,
          return_date: last.depart_date,
        }
      : {
          origin_airport: origin,
          destination_code: destination,
          is_round_trip: formData.isRoundTrip,
          depart_date: formatDateForApi(formData.departDate),
          return_date: formData.isRoundTrip ? formatDateForApi(formData.returnDate) : null,
        };
    const stay = stayDates(formData);
    const stayFields =
      multiCity || formData.tripType === "one_way"
        ? {
            check_in: stay.checkIn ? formatDateForApi(stay.checkIn) : null,
            check_out: stay.checkOut ? formatDateForApi(stay.checkOut) : null,
          }
        : { check_in: null, check_out: null };

    return {
      name: formData.name.trim(),
      ...route,
      ...(sendLegs ? { legs } : {}),
      adults: parseNumber(formData.adults, 1),
      track_flights: trackFlights,
      track_hotels: trackHotels,
      flight_prefs: trackFlights
        ? {
            airlines: flightPrefs.airlines,
            stops_mode: flightPrefs.stopsMode as StopsMode,
            max_stops: null,
            cabin: flightPrefs.cabin as CabinClass,
            include_basic_fares: flightPrefs.includeBasicFares,
            include_agency_fares: flightPrefs.includeAgencyFares,
          }
        : null,
      hotel_prefs: trackHotels
        ? {
            rooms: parseNumber(hotelPrefs.rooms, 1),
            adults_per_room: parseNumber(hotelPrefs.adultsPerRoom, 1),
            city: hotelPrefs.city.trim(),
            room_selection_mode: hotelPrefs.roomSelectionMode as RoomSelectionMode,
            preferred_room_types: hotelPrefs.roomTypes,
            preferred_views: hotelPrefs.views,
            min_star_rating:
              hotelPrefs.minStarRating && hotelPrefs.minStarRating !== MIN_STAR_RATING_ANY
                ? parseNumber(hotelPrefs.minStarRating, 0) || null
                : null,
            ...stayFields,
          }
        : null,
      notification_prefs: {
        threshold_type: notificationPrefs.thresholdType as ThresholdType,
        threshold_value: hasAlertPrice ? alertPrice : 0,
        notify_without_threshold: !hasAlertPrice,
        email_enabled: notificationPrefs.emailEnabled,
      },
    };
  }, [formData]);

  return {
    formData,
    setters,
    errors,
    isValid,
    validate,
    reset,
    seedForm,
    getPayload,
  };
}
