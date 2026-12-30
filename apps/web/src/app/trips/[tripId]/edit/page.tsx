"use client";

import { use, useState, useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeft, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../../../../components/ui/button";
import {
  TripDetailsSection,
  FlightPrefsSection,
  HotelPrefsSection,
  NotificationSection,
  RemovedOffersSection,
} from "../../../../components/trip-form";
import { FormProblems, focusFirstProblem, hasUnfinishedText } from "../../../../components/trip-form/form-problems";
import { useRevealHotelCity } from "../../../../components/trip-form/hotel-prefs-section";
import { stayDates } from "../../../../components/trip-form/validation";
import { useFeatures } from "../../../../context/FeaturesContext";
import { Panel } from "../../../../components/ui/panel";
import { EmptyState } from "../../../../components/ui/empty-state";
import { useTripForm, tripDetailToFormData } from "../../../../lib/hooks/use-trip-form";
import { api, ApiError } from "../../../../lib/api";
import type { Purchase, TripDetail } from "../../../../lib/api";
import { PURCHASE_COPY, UNDO_FAILED, boughtSides, purchaseOf } from "../../../../lib/purchases";
import type { Location } from "../../../../components/trip-form";
import { logClientEvent, errorMessage } from "../../../../lib/telemetry";
import { SignBand } from "../../../../components/shell/sign-band";
import styles from "./page.module.css";

export default function EditTripPage({
  params,
}: Readonly<{
  params: Promise<{ tripId: string }>;
}>) {
  const router = useRouter();
  const { tripId } = use(params);

  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [trip, setTrip] = useState<TripDetail | null>(null);
  const [undoingPurchaseId, setUndoingPurchaseId] = useState<string | null>(null);

  // Initialize form with empty state; will be populated after loading trip
  const { formData, setters, errors, validate, getPayload } = useTripForm();
  const features = useFeatures();
  const stay = stayDates(formData);
  useRevealHotelCity({
    trackHotels: formData.trackHotels && !isLoading,
    city: formData.hotelPrefs.city,
    isOpen: formData.hotelPrefsOpen,
    setOpen: setters.setHotelPrefsOpen,
  });

  // Load trip data on mount
  useEffect(() => {
    async function loadTrip() {
      try {
        setIsLoading(true);
        setLoadError(null);

        const response = await api.trips.getDetails(tripId);
        const tripData = response.data.trip;

        if (!tripData) {
          setLoadError("Trip not found");
          return;
        }
        setTrip(tripData);

        // Populate form with trip data
        const formInitialData = tripDetailToFormData(tripData);
        setters.setName(formInitialData.name);
        setters.setOriginAirport(formInitialData.originAirport);
        setters.setDestinationCode(formInitialData.destinationCode);
        setters.setDepartDate(formInitialData.departDate);
        setters.setReturnDate(formInitialData.returnDate);
        setters.setLegs(formInitialData.legs);
        setters.setTripType(formInitialData.tripType);
        setters.setAdults(formInitialData.adults);
        setters.setTrackFlights(formInitialData.trackFlights);
        setters.setTrackHotels(formInitialData.trackHotels);
        setters.setCabin(formInitialData.flightPrefs.cabin);
        setters.setStopsMode(formInitialData.flightPrefs.stopsMode);
        setters.setAirlines(formInitialData.flightPrefs.airlines);
        setters.setIncludeBasicFares(formInitialData.flightPrefs.includeBasicFares);
        setters.setIncludeAgencyFares(formInitialData.flightPrefs.includeAgencyFares);
        setters.setRooms(formInitialData.hotelPrefs.rooms);
        setters.setAdultsPerRoom(formInitialData.hotelPrefs.adultsPerRoom);
        setters.setCity(formInitialData.hotelPrefs.city);
        setters.setRoomSelectionMode(formInitialData.hotelPrefs.roomSelectionMode);
        setters.setRoomTypes(formInitialData.hotelPrefs.roomTypes);
        setters.setViews(formInitialData.hotelPrefs.views);
        setters.setCheckIn(formInitialData.hotelPrefs.checkIn);
        setters.setCheckOut(formInitialData.hotelPrefs.checkOut);
        setters.setThresholdType(formInitialData.notificationPrefs.thresholdType);
        setters.setThresholdValue(formInitialData.notificationPrefs.thresholdValue);
        setters.setEmailEnabled(formInitialData.notificationPrefs.emailEnabled);
        setters.setFlightPrefsOpen(formInitialData.flightPrefsOpen);
        setters.setHotelPrefsOpen(formInitialData.hotelPrefsOpen);
        setters.syncPurchases(boughtSides(tripData.purchases));
      } catch (error) {
        console.error("Failed to load trip:", error);
        logClientEvent("trip.load.failed", {
          message: errorMessage(error),
          level: "error",
          context: { trip_id: tripId, status: error instanceof ApiError ? error.status : undefined },
        });
        if (error instanceof ApiError) {
          if (error.status === 404) {
            setLoadError("Trip not found");
          } else {
            setLoadError(error.detail || "Failed to load trip");
          }
        } else {
          setLoadError("Failed to load trip. Please try again.");
        }
      } finally {
        setIsLoading(false);
      }
    }

    loadTrip();
  }, [tripId, setters]);

  // After a Restore or an Undo, reload the trip so the removed list and the
  // purchases are current. Only the trip is replaced; the form keeps any
  // unsaved edits, except that the tracking switches follow the purchases (a
  // side bought elsewhere turns off, one undone elsewhere turns back on).
  const reloadTrip = useCallback(async () => {
    try {
      const response = await api.trips.getDetails(tripId);
      const reloaded = response.data.trip;
      if (reloaded) {
        setTrip(reloaded);
        setters.syncPurchases(boughtSides(reloaded.purchases));
      }
    } catch {
      // The restore or undo itself succeeded; keep the rest.
    }
  }, [tripId, setters]);

  // Undo takes effect at once, like Restore; it is not part of Save. The
  // side's switch turns on, so Save then sends tracking on.
  const handleUndoPurchase = async (purchase: Purchase) => {
    setUndoingPurchaseId(purchase.id);
    const markUndone = () => {
      const remaining = (trip?.purchases ?? []).filter((p) => p.id !== purchase.id);
      setters.syncPurchases(boughtSides(remaining));
    };
    try {
      await api.trips.undoPurchase(tripId, purchase.id);
      markUndone();
      toast.success(PURCHASE_COPY[purchase.kind].undone);
      await reloadTrip();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        // Already undone elsewhere (or a stale page): treat it as undone.
        markUndone();
        await reloadTrip();
      } else {
        toast.error(err instanceof ApiError ? err.detail || UNDO_FAILED : UNDO_FAILED);
      }
    } finally {
      setUndoingPurchaseId(null);
    }
  };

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

    // Legs go only when the flights changed, so a rename never resends them
    // (with the flag off, multi-city legs would be refused).
    const savedLegs = [...(trip?.legs ?? [])].sort((a, b) => a.position - b.position);
    const originalLegs = savedLegs.map((leg) => ({
      origin: leg.origin,
      destination: leg.destination,
      depart_date: leg.depart_date,
    }));
    const payload = getPayload(originalLegs.length > 0 ? { originalLegs } : {});

    try {
      await api.trips.update(tripId, payload);
      toast.success("Trip updated successfully!");
      router.push(`/trips/${tripId}`);
    } catch (error) {
      console.error("Failed to update trip:", error);
      logClientEvent("trip.update.failed", {
        message: errorMessage(error),
        level: "error",
        context: { trip_id: tripId, status: error instanceof ApiError ? error.status : undefined },
      });
      if (error instanceof ApiError) {
        if (error.status === 409 && error.type?.endsWith("/side-bought")) {
          // Bought elsewhere since this page loaded: show it, switch off.
          toast.error(error.detail);
          await reloadTrip();
        } else if (error.status === 409 && error.type?.endsWith("/multi-city-disabled")) {
          // The flag went off since this page loaded: say so, and drop the option.
          toast.error(error.detail);
          await features.refresh();
        } else if (error.status === 409) {
          toast.error("A trip with this name already exists.");
        } else if (error.status === 404) {
          toast.error("Trip not found. It may have been deleted.");
          router.push("/trips");
        } else {
          toast.error(error.detail || "Failed to update trip. Please try again.");
        }
      } else {
        toast.error("Failed to update trip. Please try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // Loading state
  if (isLoading) {
    return (
      <>
        <SignBand title="Edit trip" back={{ href: "/trips", label: "Trips" }} />
        <div className={styles.container}>
          <Panel className={styles.statusPanel} role="status">
            <Loader2 className={`${styles.spinner} animate-spin`} aria-hidden="true" />
            <p>Loading trip...</p>
          </Panel>
        </div>
      </>
    );
  }

  // Error state
  if (loadError || !trip) {
    return (
      <>
        <SignBand title="Edit trip" back={{ href: "/trips", label: "Trips" }} />
        <div className={styles.container}>
          <Panel>
            <EmptyState
              icon={AlertTriangle}
              tone="stop"
              title={loadError || "Trip not found"}
              body=""
              action={
                <Button variant="outline" onClick={() => router.push("/trips")}>
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to trips
                </Button>
              }
            />
          </Panel>
        </div>
      </>
    );
  }

  return (
    <>
      <SignBand
        title="Edit trip"
        subtitle={`Update settings for "${trip.name}"`}
        back={{ href: `/trips/${tripId}`, label: "Trip" }}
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
            pickedLegs={{
              departure: Boolean(trip.legs?.[0]?.picked_key),
              return: Boolean(trip.legs?.[1]?.picked_key),
            }}
            allowMultiCity={features.multiCityTrips}
            tripType={formData.tripType}
            onTripTypeChange={setters.setTripType}
            legs={formData.legs}
            onLegChange={setters.setLeg}
            onLegBlur={setters.blurLeg}
            onAddLeg={setters.addLeg}
            onRemoveLeg={setters.removeLeg}
            pickedPositions={(trip.legs ?? []).filter((leg) => leg.picked_key).map((leg) => leg.position)}
          />

          <FlightPrefsSection
            isOpen={formData.flightPrefsOpen}
            trackEnabled={formData.trackFlights}
            cabin={formData.flightPrefs.cabin}
            stopsMode={formData.flightPrefs.stopsMode}
            airlines={formData.flightPrefs.airlines}
            onToggle={() => setters.setFlightPrefsOpen(!formData.flightPrefsOpen)}
            onTrackEnabledChange={setters.setTrackFlights}
            purchase={formData.boughtFlights ? purchaseOf(trip.purchases, "flight") : null}
            onUndoPurchase={handleUndoPurchase}
            isUndoingPurchase={undoingPurchaseId !== null}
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
            purchase={formData.boughtHotels ? purchaseOf(trip.purchases, "hotel") : null}
            onUndoPurchase={handleUndoPurchase}
            isUndoingPurchase={undoingPurchaseId !== null}
            onRoomsChange={setters.setRooms}
            onAdultsPerRoomChange={setters.setAdultsPerRoom}
            onCityChange={setters.setCity}
            onRoomTypesChange={setters.setRoomTypes}
            onViewsChange={setters.setViews}
            onMinStarRatingChange={setters.setMinStarRating}
            stay={
              formData.tripType === "multi_city"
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
            adjustmentReason={trip.alert_adjustment?.reason ?? null}
            errors={errors}
            onThresholdTypeChange={setters.setThresholdType}
            onThresholdValueChange={setters.setThresholdValue}
            onEmailEnabledChange={setters.setEmailEnabled}
          />

          <RemovedOffersSection
            tripId={tripId}
            offers={trip.excluded_offers ?? []}
            onRestored={reloadTrip}
          />

          {/* Actions */}
          <div className={styles.actions}>
            <FormProblems errors={errors} show={showProblems} />
            <Button
              type="button"
              variant="outline"
              onClick={() => router.push(`/trips/${tripId}`)}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Saving..." : "Save Changes"}
            </Button>
          </div>
        </form>
      </div>
    </>
  );
}
