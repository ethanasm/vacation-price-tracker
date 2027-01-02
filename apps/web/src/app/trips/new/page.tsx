"use client";

import { Suspense, useState, useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Button } from "../../../components/ui/button";
import {
  TripDetailsSection,
  FlightPrefsSection,
  HotelPrefsSection,
  NotificationSection,
} from "../../../components/trip-form";
import { FormProblems, focusFirstProblem, hasUnfinishedText } from "../../../components/trip-form/form-problems";
import { useRevealHotelCity } from "../../../components/trip-form/hotel-prefs-section";
import { readRoute } from "../../../lib/pinpoints";
import { placeForAirport } from "../../../lib/trip-suggestions";
import { stayDates } from "../../../components/trip-form/validation";
import { useFeatures } from "../../../context/FeaturesContext";
import { useTripForm } from "../../../lib/hooks/use-trip-form";
import { api, ApiError } from "../../../lib/api";
import type { Location } from "../../../components/trip-form";
import { logClientEvent, errorMessage } from "../../../lib/telemetry";
import { NewTripPage } from "../../../components/journeys/new-trip-page";
import { PinpointsStart } from "../../../components/journeys/pinpoints-start";
import { SignBand } from "../../../components/shell/sign-band";
import NewTripLoading from "./loading";
import styles from "./page.module.css";

/**
 * Generate a unique idempotency key for trip creation.
 * Uses crypto.randomUUID() for browser-side UUID generation.
 */
function generateIdempotencyKey(): string {
  return crypto.randomUUID();
}

/** The form of a new trip, in the design the `journeys_v2` switch asks for. */
export default function NewTripRoute() {
  const { journeysV2, ready } = useFeatures();
  return ready ? <ChosenForm journeysV2={journeysV2} /> : <NewTripLoading />;
}

/** A switch that changes while someone is typing waits for the next visit. */
function ChosenForm(now: Readonly<{ journeysV2: boolean }>) {
  const [{ journeysV2 }] = useState(now);
  if (!journeysV2) return <CreateTripPage />;
  return (
    <Suspense fallback={null}>
      <NewTrip />
    </Suspense>
  );
}

/** `?pinpoints=1`, or a link from there: its route. `?continue=1`: the form left in this browser. `?draft=1`: the trip being reviewed. */
function NewTrip() {
  const query = useSearchParams();
  const [linked] = useState(() => readRoute(new URLSearchParams(query.toString()), placeForAirport) !== null);
  if (query.has("pinpoints") || (linked && query.has("from"))) return <PinpointsStart />;
  let mode: "new" | "continue" | "draft" = "new";
  if (query.has("continue")) mode = "continue";
  else if (query.has("draft")) mode = "draft";
  return <NewTripPage key={mode} mode={mode} />;
}

function CreateTripPage() {
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const { formData, setters, errors, validate, getPayload } = useTripForm(undefined, { fillFromDestination: true });
  const features = useFeatures();
  const stay = stayDates(formData);
  useRevealHotelCity({
    trackHotels: formData.trackHotels,
    city: formData.hotelPrefs.city,
    isOpen: formData.hotelPrefsOpen,
    setOpen: setters.setHotelPrefsOpen,
  });

  // Memoized search function that uses static airport data
  const searchLocations = useCallback((query: string): Location[] => {
    return api.locations.search(query);
  }, []);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();

    const unfinished = hasUnfinishedText(e.currentTarget);
    if (!validate() || unfinished) {
      setShowProblems(true);
      if (unfinished) setters.setFlightPrefsOpen(true);
      focusFirstProblem(e.currentTarget);
      return;
    }

    setIsSubmitting(true);

    const payload = getPayload();
    const idempotencyKey = generateIdempotencyKey();

    try {
      const created = await api.trips.create(payload, idempotencyKey);
      toast.success("Trip created — fetching initial prices…");
      // Land on the trip detail page, which surfaces the in-flight initial
      // price fetch (the API starts a PriceCheckWorkflow on creation).
      router.push(`/trips/${created.data.id}`);
    } catch (error) {
      console.error("Failed to create trip:", error);
      logClientEvent("trip.create.failed", {
        message: errorMessage(error),
        level: "error",
        context: { status: error instanceof ApiError ? error.status : undefined },
      });
      if (error instanceof ApiError) {
        if (error.status === 409) {
          toast.error(error.detail || "A trip with this name already exists. Please choose a different name.");
        } else {
          toast.error(error.detail || "Failed to create trip. Please try again.");
        }
      } else {
        toast.error("Failed to create trip. Please try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <SignBand
        title="New trip"
        subtitle="Set up price tracking for your vacation"
        back={{ href: "/trips", label: "Trips" }}
      />
      <div className={styles.container}>
        <form className={styles.form} onSubmit={handleSubmit}>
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
            allowMultiCity={features.multiCityTrips}
            tripType={formData.tripType}
            onTripTypeChange={setters.setTripType}
            legs={formData.legs}
            onLegChange={setters.setLeg}
            onLegBlur={setters.blurLeg}
            onAddLeg={setters.addLeg}
            onRemoveLeg={setters.removeLeg}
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
              formData.tripType === "multi_city" || formData.tripType === "one_way"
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

          <NotificationSection
            thresholdType={formData.notificationPrefs.thresholdType}
            thresholdValue={formData.notificationPrefs.thresholdValue}
            emailEnabled={formData.notificationPrefs.emailEnabled}
            trackFlights={formData.trackFlights}
            trackHotels={formData.trackHotels}
            errors={errors}
            onThresholdTypeChange={setters.setThresholdType}
            onThresholdValueChange={setters.setThresholdValue}
            onThresholdValueBlur={setters.blurThresholdValue}
            onEmailEnabledChange={setters.setEmailEnabled}
          />

          {/* Actions */}
          <div className={styles.actions}>
            <FormProblems errors={errors} show={showProblems} />
            <Button
              type="button"
              variant="outline"
              onClick={() => router.back()}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Creating..." : "Create Trip"}
            </Button>
          </div>
        </form>
      </div>
    </>
  );
}
