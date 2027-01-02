import { addDays } from "date-fns";
import { alertPriceProblem } from "@/lib/alert-line";
import type { TripFormData, TripFormErrors, TripFormLeg } from "./types";

const AIRPORT_CODE_REGEX = /^[A-Z]{3}$/;
const MAX_DATE_DAYS_OUT = 359;

export function validateName(name: string): string | undefined {
  if (!name.trim()) {
    return "Trip name is required";
  }
  if (name.length > 100) {
    return "Trip name must be 100 characters or less";
  }
  return undefined;
}

export function validateAirportCode(code: string): string | undefined {
  const normalized = code.trim().toUpperCase();
  if (!normalized) return "Choose an airport";
  if (!normalized.match(AIRPORT_CODE_REGEX)) {
    return "Enter a valid 3-letter airport code";
  }
  return undefined;
}

export function validateDepartDate(
  departDate: Date | undefined,
  savedDepart?: Date
): string | undefined {
  if (!departDate) {
    return "Departure date is required";
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const dateOnly = new Date(departDate);
  dateOnly.setHours(0, 0, 0, 0);
  if (dateOnly < today && !(savedDepart && dayOnly(departDate) >= dayOnly(savedDepart))) {
    return "Departure date cannot be in the past";
  }
  const maxDate = new Date(today);
  maxDate.setDate(maxDate.getDate() + MAX_DATE_DAYS_OUT);
  if (dateOnly > maxDate) {
    return `Departure date cannot be more than ${MAX_DATE_DAYS_OUT} days out`;
  }
  return undefined;
}

export function validateReturnDate(
  returnDate: Date | undefined,
  departDate: Date | undefined
): string | undefined {
  if (!returnDate) {
    return "Return date is required";
  }
  if (departDate && returnDate <= departDate) {
    return "Return date must be after departure";
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const maxDate = new Date(today);
  maxDate.setDate(maxDate.getDate() + MAX_DATE_DAYS_OUT);
  const dateOnly = new Date(returnDate);
  dateOnly.setHours(0, 0, 0, 0);
  if (dateOnly > maxDate) {
    return `Return date cannot be more than ${MAX_DATE_DAYS_OUT} days out`;
  }
  return undefined;
}

export function validateThresholdValue(value: string): string | undefined {
  return alertPriceProblem(value);
}

export function validateHotelCity(city: string): string | undefined {
  if (!city.trim()) {
    return "City is required when tracking hotel prices";
  }
  if (city.length > 200) {
    return "City must be 200 characters or less";
  }
  return undefined;
}

function dayOnly(date: Date): number {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy.getTime();
}

const SAME_AIRPORT = "Pick two different airports";
export const LEG_BEFORE_ABOVE = "This flight is before the one above it";

function sameAirport(origin: string, destination: string): boolean {
  return origin.trim().toUpperCase() === destination.trim().toUpperCase();
}

/** One Multi-city row's first problem, or undefined. */
export function validateLeg(leg: TripFormLeg, previous?: TripFormLeg, savedDepart?: Date): string | undefined {
  const airportError = validateAirportCode(leg.origin) ?? validateAirportCode(leg.destination);
  if (airportError) return airportError;
  if (sameAirport(leg.origin, leg.destination)) {
    return SAME_AIRPORT;
  }
  const dateError = validateDepartDate(leg.date, savedDepart);
  if (dateError) return dateError;
  if (leg.date && previous?.date && dayOnly(leg.date) < dayOnly(previous.date)) {
    return LEG_BEFORE_ABOVE;
  }
  return undefined;
}

export function validateLegs(legs: TripFormLeg[], savedDepart?: Date): (string | undefined)[] {
  return legs.map((leg, index) => validateLeg(leg, legs[index - 1], savedDepart));
}

/**
 * A Multi-city or One-way trip's hotel stay: the dates the user set, else the
 * first and last flight dates (or departure date for one-way). A same-day stay
 * checks out the day after.
 */
export function stayDates(
  data: Pick<TripFormData, "legs" | "hotelPrefs"> & Partial<Pick<TripFormData, "tripType" | "departDate">>
): { checkIn: Date | undefined; checkOut: Date | undefined } {
  const oneWay = data.tripType === "one_way";
  const first = oneWay ? data.departDate : data.legs[0]?.date;
  const last = oneWay ? data.departDate : data.legs[data.legs.length - 1]?.date;
  const checkIn = data.hotelPrefs.checkIn ?? first;
  let checkOut = data.hotelPrefs.checkOut ?? last;
  if (!data.hotelPrefs.checkOut && checkIn && checkOut && dayOnly(checkOut) <= dayOnly(checkIn)) {
    checkOut = addDays(checkIn, 1);
  }
  return { checkIn, checkOut };
}

export function validateStayDates(
  data: Pick<TripFormData, "legs" | "hotelPrefs"> & Partial<Pick<TripFormData, "tripType" | "departDate">>
): string | undefined {
  const { checkIn, checkOut } = stayDates(data);
  if (!checkIn) return "Check-in date is required";
  if (!checkOut || dayOnly(checkOut) <= dayOnly(checkIn)) return "Check-out must be after check-in";
  return undefined;
}

/**
 * Neither side is tracked or bought. A bought side counts: a fully booked trip
 * can still be renamed or have its alert edited.
 */
export function tracksNothing(
  data: Pick<TripFormData, "trackFlights" | "trackHotels" | "boughtFlights" | "boughtHotels">
): boolean {
  return !(data.trackFlights || data.boughtFlights) && !(data.trackHotels || data.boughtHotels);
}

/**
 * `savedDepart` is the edited trip's own departure: one that has already passed
 * is fine, so a trip that has left can still be renamed.
 */
export function validateTripForm(data: TripFormData, savedDepart?: Date): TripFormErrors {
  const errors: TripFormErrors = {};

  const nameError = validateName(data.name);
  if (nameError) errors.name = nameError;

  if (data.tripType === "multi_city") {
    const legErrors = validateLegs(data.legs, savedDepart);
    if (legErrors.some(Boolean)) errors.legs = legErrors;
  } else {
    const originError = validateAirportCode(data.originAirport);
    if (originError) errors.originAirport = originError;

    const destinationError = validateAirportCode(data.destinationCode);
    if (destinationError) errors.destinationCode = destinationError;
    else if (sameAirport(data.originAirport, data.destinationCode)) errors.destinationCode = SAME_AIRPORT;

    const departError = validateDepartDate(data.departDate, savedDepart);
    if (departError) errors.departDate = departError;

    if (data.isRoundTrip) {
      const returnError = validateReturnDate(data.returnDate, data.departDate);
      if (returnError) errors.returnDate = returnError;
    }
  }

  if (tracksNothing(data)) {
    errors.tracking = "Select at least one of flight or hotel tracking";
  }

  if (data.trackHotels) {
    const cityError = validateHotelCity(data.hotelPrefs.city);
    if (cityError) errors.hotelCity = cityError;
    if (data.tripType === "multi_city" || data.tripType === "one_way") {
      const stayError = validateStayDates(data);
      if (stayError) errors.hotelDates = stayError;
    }
  }

  if (data.notificationPrefs.emailEnabled) {
    const thresholdError = validateThresholdValue(
      data.notificationPrefs.thresholdValue
    );
    if (thresholdError) errors.thresholdValue = thresholdError;
  }

  return errors;
}

export function hasErrors(errors: TripFormErrors): boolean {
  return Object.keys(errors).length > 0;
}
