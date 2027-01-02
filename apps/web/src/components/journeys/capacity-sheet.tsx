"use client";

import { useEffect, useState } from "react";
import compare from "@/components/compare/compare.module.css";
import { problemText } from "@/components/compare/use-comparison";
import { Sheet } from "@/components/trip-detail/sheets";
import { api, type TripResponse } from "@/lib/api";
import { capacityText } from "@/lib/new-trip";
import { dateSpan } from "@/lib/trip-board";
import { usesPlace } from "@/lib/trips-list";

/**
 * The plan is full. Nothing is paused here: `onPause` pauses that trip in the same save as the
 * new one, so a save that fails leaves every trip as it was.
 */
export function CapacitySheet({
  opener,
  why,
  onPause,
  onClose,
}: Readonly<{
  opener: string;
  /** What the server said there is no room for. */
  why: string;
  /** Resolves to what went wrong, or null once it is done. */
  onPause: (trip: TripResponse) => Promise<string | null>;
  onClose: () => void;
}>) {
  const [plan, setPlan] = useState<Parameters<typeof capacityText>[1]>(null);
  const [trips, setTrips] = useState<TripResponse[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [pausing, setPausing] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` loads again after a failure
  useEffect(() => {
    let open = true;
    api.trips.list(1, 50).then(
      ({ data }) => open && setTrips(data.filter(usesPlace)),
      (error) => open && setFailed(problemText(error)),
    );
    // Only for the wording: without it the trips can still be paused.
    api.billing.plan().then(
      ({ state, trips_allowed }) =>
        open && setPlan({ trial: state === "trial", allowed: trips_allowed }),
      () => {},
    );
    return () => {
      open = false;
    };
  }, [attempt]);
  const pause = async (trip: TripResponse) => {
    if (pausing) return;
    setPausing(trip.id);
    setFailed(null);
    setFailed(await onPause(trip));
    setPausing(null);
  };
  // What is being saved goes on, so its answer needs somewhere to be read.
  const close = () => {
    if (!pausing) onClose();
  };
  return (
    <Sheet title="Active trip limit" opener={opener} onClose={close}>
      {trips ? (
        <p>{capacityText(trips.length, plan, why)}</p>
      ) : (
        !failed && <p>Loading your active trips…</p>
      )}
      {failed && (
        <p className={compare.refused} role="alert">
          {failed}
        </p>
      )}
      {failed && !trips && (
        <button
          type="button"
          className={`${compare.border} ${compare.fill}`}
          onClick={() => {
            setFailed(null);
            setAttempt(attempt + 1);
          }}
        >
          Try again
        </button>
      )}
      {trips?.map((trip) => (
        <button
          key={trip.id}
          type="button"
          className={compare.pause}
          aria-disabled={pausing !== null || undefined}
          onClick={() => void pause(trip)}
        >
          <span>
            {trip.name}
            <small>{dateSpan(trip.depart_date, trip.return_date)}</small>
          </span>
          <b>{pausing === trip.id ? "Pausing…" : "Pause"}</b>
        </button>
      ))}
      <button
        type="button"
        className={`${compare.border} ${compare.fill}`}
        aria-disabled={pausing !== null || undefined}
        onClick={close}
      >
        Keep my trips
      </button>
    </Sheet>
  );
}
