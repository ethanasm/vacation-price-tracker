import { formatFlightTime } from "@/lib/format";
import {
  type FlightSegment,
  itinerarySteps,
  type LegOption,
  layoverText,
  otherDay,
} from "@/lib/leg-board";
import { flightName } from "@/lib/trip-board";
import styles from "./trip-detail.module.css";

function end(
  airport: string | null | undefined,
  time: string | null | undefined,
  legDate: string,
): string {
  return [
    airport,
    time ? formatFlightTime(time) : null,
    otherDay(time, legDate),
  ]
    .filter(Boolean)
    .join(" ");
}

function route(segment: FlightSegment, legDate: string): string {
  return [
    end(segment.departure_airport, segment.departure_time, legDate),
    end(segment.arrival_airport, segment.arrival_time, legDate),
  ]
    .filter(Boolean)
    .join(" → ");
}

/** A connection's flights, with the wait between them. */
export function OptionFlights({
  option,
  legDate,
  id,
}: Readonly<{ option: LegOption; legDate: string; id?: string }>) {
  return (
    <ol id={id} className={styles.flights}>
      {itinerarySteps(option).map((step, index) =>
        step.kind === "layover" ? (
          <li
            key={`wait-${index}`}
            className={`${styles.layover} ${step.changeTo ? styles.change : ""}`}
          >
            {step.changeTo
              ? `Change airports: ${layoverText(step)}`
              : layoverText(step)}
          </li>
        ) : (
          <li key={`flight-${index}`}>
            <b>
              {flightName(
                step.segment.flight_number ?? step.segment.carrier_code ?? "",
              )}
            </b>
            <span>{route(step.segment, legDate)}</span>
          </li>
        ),
      )}
    </ol>
  );
}
