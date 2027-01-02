"use client";

import { BedDouble, Plane } from "lucide-react";
import { useEffect, useState } from "react";
import { Sheet } from "@/components/trip-detail/sheets";
import { api, type TripResponse } from "@/lib/api";
import {
  allowanceText,
  type ComparisonSearch,
  type ComparisonsLeft,
  type DayView,
  detailFlights,
  fareLine,
  HOW_IT_WORKS,
  partyText,
  stayLine,
  type Week,
  weekName,
} from "@/lib/compare";
import { formatDateTime, formatPrice } from "@/lib/format";
import { dateSpan } from "@/lib/trip-board";
import { problemText } from "./use-comparison";
import styles from "./compare.module.css";

function Done({
  label,
  onClose,
}: Readonly<{ label: string; onClose: () => void }>) {
  return (
    <button
      type="button"
      className={`${styles.border} ${styles.fill}`}
      onClick={onClose}
    >
      {label}
    </button>
  );
}

/** The flights and the hotel behind a verified price. */
export function DetailsSheet({
  place,
  day,
  week,
  search,
  onClose,
}: Readonly<{
  place: string;
  day: DayView;
  week: Week;
  search: ComparisonSearch;
  onClose: () => void;
}>) {
  const { hotel } = week;
  const fare = fareLine(week.fare);
  const party = partyText(search.adults);
  return (
    <Sheet title="Price details" opener="open-details" onClose={onClose}>
      <div className={styles.intro}>
        <strong>{weekName(place, day)}</strong>
        <small>
          {party}
          {week.checked_at && ` · Checked ${formatDateTime(week.checked_at)}`}
        </small>
      </div>
      <div className={styles.head}>
        <h3>
          <span className={styles.tile}>
            <Plane size={18} aria-hidden="true" />
          </span>
          Round trip
        </h3>
        <b>{formatPrice(week.flights ?? null)}</b>
      </div>
      <div className={styles.facts}>
        {detailFlights(week, search).map((flight) => (
          <div key={flight.title}>
            <b>{flight.title}</b>
            <span>{flight.times}</span>
            <span>{flight.facts}</span>
          </div>
        ))}
        {fare && <small>{fare}</small>}
      </div>
      {hotel && (
        <>
          <div className={styles.head}>
            <h3>
              <span className={styles.tile}>
                <BedDouble size={18} aria-hidden="true" />
              </span>
              Hotel
            </h3>
            <b>{formatPrice(hotel.total)}</b>
          </div>
          <div className={styles.facts}>
            <div>
              <b>{hotel.name}</b>
              <span>{stayLine(hotel)}</span>
            </div>
            <small>
              Sold by {hotel.seller}
              {search.hotel &&
                !search.hotel.token &&
                ". The lowest we found in up to three sample hotels"}
            </small>
          </div>
        </>
      )}
      <div className={styles.total}>
        <span>Total in USD · {party}</span>
        <b>{formatPrice(day.total)}</b>
      </div>
      <p>
        Prices can change. Tracking saves these exact dates and leaves existing
        trips alone. No booking is made.
      </p>
      <Done label="Done" onClose={onClose} />
    </Sheet>
  );
}

export function LimitsSheet({
  left,
  onClose,
}: Readonly<{ left: ComparisonsLeft; onClose: () => void }>) {
  const allowance = allowanceText(left);
  return (
    <Sheet title="Comparisons" opener="open-limits" onClose={onClose}>
      {allowance && (
        <div className={styles.intro}>
          <strong>{allowance}</strong>
        </div>
      )}
      {HOW_IT_WORKS.map((line) => (
        <p key={line}>{line}</p>
      ))}
      <Done label="Got it" onClose={onClose} />
    </Sheet>
  );
}

/** The plan is full: pause another trip to make room, without losing the comparison. */
export function CapacitySheet({
  reason,
  onPaused,
  onClose,
}: Readonly<{
  /** The server's own words for what is full. */
  reason: string;
  onPaused: () => void;
  onClose: () => void;
}>) {
  const [trips, setTrips] = useState<TripResponse[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [pausing, setPausing] = useState<string | null>(null);
  useEffect(() => {
    let open = true;
    api.trips.list(1, 50, "active").then(
      ({ data }) => open && setTrips(data),
      (error) => open && setFailed(problemText(error)),
    );
    return () => {
      open = false;
    };
  }, []);
  const pause = async (id: string) => {
    setPausing(id);
    setFailed(null);
    try {
      await api.trips.updateStatus(id, "paused");
      onPaused();
    } catch (error) {
      setFailed(problemText(error));
      setPausing(null);
    }
  };
  return (
    <Sheet
      title="Make room for this trip"
      opener="track-week"
      onClose={onClose}
    >
      <p>{reason} Your prices and date comparison stay here.</p>
      {failed && (
        <p className={styles.refused} role="alert">
          {failed}
        </p>
      )}
      {trips?.map((trip) => (
        <button
          key={trip.id}
          type="button"
          className={styles.pause}
          disabled={pausing !== null}
          onClick={() => void pause(trip.id)}
        >
          <span>
            {trip.name}
            <small>{dateSpan(trip.depart_date, trip.return_date)}</small>
          </span>
          <b>{pausing === trip.id ? "Pausing…" : "Pause"}</b>
        </button>
      ))}
      <Done label="Go back" onClose={onClose} />
    </Sheet>
  );
}
