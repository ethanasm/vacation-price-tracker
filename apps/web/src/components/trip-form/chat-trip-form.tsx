"use client";

import { useCallback, useMemo, useState } from "react";
import { addDays, isValid as isValidDate, parseISO } from "date-fns";
import { Button } from "../ui/button";
import { TripDetailsSection } from "./trip-details-section";
import { FlightPrefsSection } from "./flight-prefs-section";
import { FormProblems, focusFirstProblem, hasUnfinishedText } from "./form-problems";
import { HotelPrefsSection } from "./hotel-prefs-section";
import { MIN_STAR_RATING_ANY } from "./constants";
import { stayDates, validateReturnDate } from "./validation";
import { hotelOccupancy } from "../../lib/trip-suggestions";
import { useTripForm } from "../../lib/hooks/use-trip-form";
import { api } from "../../lib/api";
import type { TripFormData, TripPayload } from "./types";
import type { Location } from "./airport-autocomplete";

/**
 * Prefilled data from the LLM conversation.
 * Maps backend snake_case field names to form values.
 */
export interface ChatTripFormPrefilled {
  name?: string;
  origin_airport?: string;
  destination_code?: string;
  depart_date?: string;
  return_date?: string;
  adults?: number;
  is_round_trip?: boolean;
  // Flight preferences
  cabin?: string;
  include_basic_fares?: boolean;
  include_agency_fares?: boolean;
  stops_mode?: string;
  airlines?: string[];
  // Hotel preferences
  hotel_city?: string;
  hotel_rooms?: number;
  adults_per_room?: number;
  room_selection_mode?: string;
  room_types?: string[];
  views?: string[];
  min_star_rating?: number;
}

export interface ChatTripFormProps {
  /** Values already captured from the conversation */
  prefilled: ChatTripFormPrefilled;
  /** Called when form is submitted with complete data */
  onSubmit: (data: TripPayload) => void;
  /** Called when user cancels the form */
  onCancel: () => void;
  /** Whether the form is currently submitting */
  isSubmitting?: boolean;
}

/** Nights suggested when the chat gave a departure and no return, as on iOS. */
const DEFAULT_NIGHTS = 7;

/** A plain date is a calendar day here, not midnight UTC (the day before, west of Greenwich). */
function prefilledDate(iso: string | undefined): Date | undefined {
  const date = iso ? parseISO(iso) : undefined;
  return date && isValidDate(date) ? date : undefined;
}

/**
 * Convert prefilled data from the LLM to TripFormData format.
 * Handles conversion from backend snake_case to form camelCase.
 */
function prefilledToFormData(prefilled: ChatTripFormPrefilled): Partial<TripFormData> {
  const data: Partial<TripFormData> = {};

  if (prefilled.name) {
    data.name = prefilled.name;
  }
  if (prefilled.origin_airport) {
    data.originAirport = prefilled.origin_airport.toUpperCase();
  }
  if (prefilled.destination_code) {
    data.destinationCode = prefilled.destination_code.toUpperCase();
  }
  const departDate = prefilledDate(prefilled.depart_date);
  if (departDate) {
    data.departDate = departDate;
  }
  const returnDate = prefilledDate(prefilled.return_date);
  if (returnDate) {
    data.returnDate = returnDate;
  } else if (departDate) {
    // A week, unless that is past the last day a trip can end.
    const weekLater = addDays(departDate, DEFAULT_NIGHTS);
    data.returnDate = validateReturnDate(weekLater, departDate) ? undefined : weekLater;
  }
  if (prefilled.adults !== undefined) {
    data.adults = String(prefilled.adults);
  }
  if (prefilled.is_round_trip !== undefined) {
    data.isRoundTrip = prefilled.is_round_trip;
    data.tripType = prefilled.is_round_trip ? "round_trip" : "one_way";
  }

  // Flight preferences
  const hasFlightPrefs =
    prefilled.cabin ||
    prefilled.stops_mode ||
    prefilled.airlines?.length ||
    prefilled.include_basic_fares ||
    prefilled.include_agency_fares;
  if (hasFlightPrefs) {
    data.flightPrefs = {
      cabin: prefilled.cabin || "economy",
      stopsMode: prefilled.stops_mode || "any",
      airlines: prefilled.airlines || [],
      includeBasicFares: prefilled.include_basic_fares === true,
      includeAgencyFares: prefilled.include_agency_fares === true,
    };
    data.flightPrefsOpen = true;
  }

  // Hotel preferences
  const hasHotelPrefs =
    prefilled.hotel_city ||
    prefilled.hotel_rooms ||
    prefilled.adults_per_room ||
    prefilled.room_selection_mode ||
    prefilled.room_types?.length ||
    prefilled.views?.length ||
    prefilled.min_star_rating;
  // Rooms the chat didn't give come from the travelers it did.
  const adults = prefilled.adults ?? 1;
  const occupancy = hotelOccupancy(adults);
  const rooms = prefilled.hotel_rooms || occupancy.rooms;
  if (hasHotelPrefs || prefilled.adults) {
    data.hotelPrefs = {
      rooms: String(rooms),
      adultsPerRoom: String(prefilled.adults_per_room || Math.min(4, Math.ceil(adults / rooms))),
      city: prefilled.hotel_city || "",
      roomSelectionMode: prefilled.room_selection_mode || "cheapest",
      roomTypes: prefilled.room_types || [],
      views: prefilled.views || [],
      minStarRating: prefilled.min_star_rating
        ? String(prefilled.min_star_rating)
        : MIN_STAR_RATING_ANY,
    };
    data.hotelPrefsOpen = Boolean(hasHotelPrefs);
  }
  if (prefilled.is_round_trip === false && !hasHotelPrefs) {
    data.trackHotels = false;
  }

  return data;
}

/**
 * ChatTripForm is a simplified trip form for use in the chat elicitation drawer.
 * It wraps the existing TripDetailsSection, FlightPrefsSection, and HotelPrefsSection
 * components and handles prefilling from LLM conversation data.
 *
 * Unlike the full create trip page, this form:
 * - Does not include NotificationSection (can be configured later)
 * - Has a more compact layout suitable for a drawer
 * - Handles conversion from LLM prefilled data format
 */
export function ChatTripForm({
  prefilled,
  onSubmit,
  onCancel,
  isSubmitting = false,
}: ChatTripFormProps) {
  // Convert prefilled data to form format
  const initialData = useMemo(() => prefilledToFormData(prefilled), [prefilled]);

  const [showProblems, setShowProblems] = useState(false);
  const { formData, setters, errors, validate, getPayload } = useTripForm(initialData, {
    fillFromDestination: true,
  });
  const stay = stayDates(formData);

  // Memoized search function that uses static airport data
  const searchLocations = useCallback((query: string): Location[] => {
    return api.locations.search(query);
  }, []);

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();

    const unfinished = hasUnfinishedText(e.currentTarget);
    if (!validate() || unfinished) {
      setShowProblems(true);
      if (unfinished) setters.setFlightPrefsOpen(true);
      focusFirstProblem(e.currentTarget);
      return;
    }

    const payload = getPayload();
    onSubmit(payload);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <TripDetailsSection
        name={formData.name}
        originAirport={formData.originAirport}
        destinationCode={formData.destinationCode}
        isRoundTrip={formData.isRoundTrip}
        departDate={formData.departDate}
        returnDate={formData.returnDate}
        adults={formData.adults}
        errors={errors}
        onNameChange={setters.setName}
        onOriginAirportChange={setters.setOriginAirport}
        onDestinationCodeChange={setters.setDestinationCode}
        onOriginAirportBlur={setters.blurOriginAirport}
        onDestinationCodeBlur={setters.blurDestinationCode}
        onIsRoundTripChange={setters.setIsRoundTrip}
        onDepartDateChange={setters.setDepartDate}
        onReturnDateChange={setters.setReturnDate}
        onAdultsChange={setters.setAdults}
        searchLocations={searchLocations}
        allowMultiCity={false}
      />

      <FlightPrefsSection
        isOpen={formData.flightPrefsOpen}
        trackEnabled={formData.trackFlights}
        cabin={formData.flightPrefs.cabin}
        stopsMode={formData.flightPrefs.stopsMode}
        airlines={formData.flightPrefs.airlines}
        onToggle={() => setters.setFlightPrefsOpen(!formData.flightPrefsOpen)}
        onTrackEnabledChange={setters.setTrackFlights}
        onCabinChange={setters.setCabin}
        onStopsModeChange={setters.setStopsMode}
        includeBasicFares={formData.flightPrefs.includeBasicFares}
        includeAgencyFares={formData.flightPrefs.includeAgencyFares}
        onIncludeBasicFaresChange={setters.setIncludeBasicFares}
        onIncludeAgencyFaresChange={setters.setIncludeAgencyFares}
        onAirlinesChange={setters.setAirlines}
      />

      <HotelPrefsSection
        isOpen={formData.hotelPrefsOpen}
        trackEnabled={formData.trackHotels}
        rooms={formData.hotelPrefs.rooms}
        adultsPerRoom={formData.hotelPrefs.adultsPerRoom}
        travelers={formData.adults}
        city={formData.hotelPrefs.city}
        cityError={errors.hotelCity}
        roomTypes={formData.hotelPrefs.roomTypes}
        views={formData.hotelPrefs.views}
        minStarRating={formData.hotelPrefs.minStarRating}
        onToggle={() => setters.setHotelPrefsOpen(!formData.hotelPrefsOpen)}
        onTrackEnabledChange={setters.setTrackHotels}
        onRoomsChange={setters.setRooms}
        onAdultsPerRoomChange={setters.setAdultsPerRoom}
        onCityChange={setters.setCity}
        onRoomTypesChange={setters.setRoomTypes}
        onViewsChange={setters.setViews}
        onMinStarRatingChange={setters.setMinStarRating}
        stay={
          formData.tripType === "one_way"
            ? {
                checkIn: stay.checkIn,
                checkOut: stay.checkOut,
                error: errors.hotelDates,
                onCheckInChange: setters.setCheckIn,
                onCheckOutChange: setters.setCheckOut,
              }
            : undefined
        }
      />

      <div className="flex flex-wrap justify-end gap-2 border-t-2 border-[var(--wf-line)] pt-4">
        <FormProblems errors={errors} show={showProblems} />
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={isSubmitting}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={isSubmitting}
        >
          {isSubmitting ? "Creating..." : "Create trip"}
        </Button>
      </div>
    </form>
  );
}
