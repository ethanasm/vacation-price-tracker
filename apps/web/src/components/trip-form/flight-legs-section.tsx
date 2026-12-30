"use client";

import { type FocusEvent, useState } from "react";
import { addDays } from "date-fns";
import { ArrowRight, Plus, X } from "lucide-react";
import { Label } from "../ui/label";
import { DatePicker } from "../ui/date-picker";
import { AirportAutocomplete, type Location } from "./airport-autocomplete";
import { MAX_FLIGHT_LEGS, MIN_MULTI_CITY_LEGS } from "./constants";
import { nextRowFollows } from "../../lib/hooks/use-trip-form";
import type { TripFormLeg } from "./types";
import styles from "./form-section.module.css";

export interface FlightLegsSectionProps {
  legs: TripFormLeg[];
  /** One message per row, shown under it. */
  errors?: (string | undefined)[];
  /** Positions of saved flights that have a pick (edit page): changing one clears it. */
  pickedPositions: number[];
  onChange: (index: number, leg: TripFormLeg) => void;
  /** Focus left a row (not for its own calendar or airport list). */
  onBlur?: (index: number) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
  searchLocations: (query: string) => Location[];
}

const CLEARS_PICK = "Changing this flight clears your pick";
/** Short enough for one line beside the airports: "Tue, May 4". */
const ROW_DATE_FORMAT = "EEE, MMM d";

/**
 * Whether focus went somewhere outside the row: not into it, and not into a
 * popover it opened. A blur with no next element is not leaving: picking an
 * airport blurs its input that way (Enter, or a tap in Safari, where buttons
 * take no focus). Submit still shows every row's error.
 */
function leftRow(event: FocusEvent<HTMLElement>): boolean {
  const next = event.relatedTarget;
  if (!(next instanceof Element)) return false;
  if (event.currentTarget.contains(next)) return false;
  return next.closest("[data-radix-popper-content-wrapper]") === null;
}

// Phone: From, arrow, To and the remove button on one line, the date below.
// From 700: one line per flight with the date before the remove button.
const ROW_GRID =
  "grid grid-cols-[minmax(0,1fr)_16px_minmax(0,1fr)_32px] items-start gap-x-2.5 gap-y-2 min-[700px]:grid-cols-[minmax(0,1fr)_20px_minmax(0,1fr)_minmax(0,1.05fr)_32px]";

/** The Multi-city flights: one row each, 2 to 6. */
export function FlightLegsSection({
  legs,
  errors,
  pickedPositions,
  onChange,
  onBlur,
  onAdd,
  onRemove,
  searchLocations,
}: Readonly<FlightLegsSectionProps>) {
  const today = new Date();
  const maxDate = addDays(today, 359);
  const [edited, setEdited] = useState<ReadonlySet<number>>(new Set());
  const change = (index: number, leg: TripFormLeg) => {
    // A row below that follows this To changes route too, which clears its pick.
    const follower = nextRowFollows(legs[index], leg, legs[index + 1]) ? [index + 1] : [];
    setEdited((current) => new Set([...current, index, ...follower]));
    onChange(index, leg);
  };
  const remove = (index: number) => {
    // Rows below the removed one move up a place.
    setEdited((current) => new Set([...current].filter((i) => i !== index).map((i) => (i > index ? i - 1 : i))));
    onRemove(index);
  };
  const canRemove = legs.length > MIN_MULTI_CITY_LEGS;

  return (
    <div className="grid gap-3" data-testid="flight-legs">
      <div className={`${ROW_GRID} max-[699px]:hidden`} aria-hidden="true">
        <span className={styles.fieldLabel}>From</span>
        <span />
        <span className={styles.fieldLabel}>To</span>
        <span className={styles.fieldLabel}>Departure Date</span>
        <span />
      </div>
      {legs.map((leg, index) => {
        const n = index + 1;
        const error = errors?.[index];
        const showPickNote = edited.has(index) && pickedPositions.includes(index);
        return (
          <div
            key={index}
            className="grid gap-1.5"
            data-testid={`flight-leg-${index}`}
            onBlur={(event) => {
              if (onBlur && leftRow(event)) onBlur(index);
            }}
          >
            <div className={ROW_GRID}>
              <div className="min-w-0">
                <Label htmlFor={`leg-${index}-origin`} className="sr-only">
                  Flight {n} from
                </Label>
                <AirportAutocomplete
                  id={`leg-${index}-origin`}
                  value={leg.origin}
                  onChange={(value) => change(index, { ...leg, origin: value })}
                  placeholder="From"
                  icon="departure"
                  searchLocations={searchLocations}
                />
              </div>
              <ArrowRight className="mt-4 h-4 w-4 justify-self-center text-[var(--wf-muted)]" aria-hidden="true" />
              <div className="min-w-0">
                <Label htmlFor={`leg-${index}-destination`} className="sr-only">
                  Flight {n} to
                </Label>
                <AirportAutocomplete
                  id={`leg-${index}-destination`}
                  value={leg.destination}
                  onChange={(value) => change(index, { ...leg, destination: value })}
                  placeholder="To"
                  icon="arrival"
                  searchLocations={searchLocations}
                />
              </div>
              <div
                role="group"
                aria-label={`Flight ${n} date`}
                className="col-span-3 min-w-0 min-[700px]:col-span-1"
              >
                <DatePicker
                  date={leg.date}
                  onSelect={(value) => change(index, { ...leg, date: value })}
                  placeholder="Select date"
                  fromDate={today}
                  toDate={maxDate}
                  defaultMonth={leg.date ?? legs[index - 1]?.date}
                  displayFormat={ROW_DATE_FORMAT}
                />
              </div>
              {index > 0 && canRemove ? (
                <button
                  type="button"
                  aria-label={`Remove flight ${n}`}
                  onClick={() => remove(index)}
                  className="mt-0.5 grid h-11 w-8 place-items-center justify-self-center text-[var(--wf-muted)] hover:text-[var(--wf-ink)] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--wf-blue)]"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              ) : (
                <span />
              )}
            </div>
            {error && (
              <span className={styles.fieldError} data-field-error data-leg-error>
                {error}
              </span>
            )}
            {showPickNote && <span className="text-[13px] text-[var(--wf-muted)]">{CLEARS_PICK}</span>}
          </div>
        );
      })}
      {legs.length < MAX_FLIGHT_LEGS && (
        <button
          type="button"
          onClick={onAdd}
          className="inline-flex min-h-11 items-center gap-2 justify-self-start font-bold text-[var(--wf-ink)] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--wf-blue)]"
        >
          <Plus className="h-5 w-5" aria-hidden="true" />
          Add flight
        </button>
      )}
    </div>
  );
}
