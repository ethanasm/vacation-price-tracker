"use client";

import type { TripFormErrors } from "./types";
import styles from "./form-section.module.css";

/** Each field as the form names it, in the order it shows them. */
const FIELD_NAMES: [keyof TripFormErrors, string][] = [
  ["originAirport", "From airport"],
  ["destinationCode", "To airport"],
  ["legs", "flights"],
  ["departDate", "departure date"],
  ["returnDate", "return date"],
  ["name", "trip name"],
  ["tracking", "flight or hotel tracking (turn on at least one)"],
  ["hotelCity", "hotel city"],
  ["hotelDates", "hotel dates"],
  ["thresholdValue", "alert price"],
];

/** By the submit button: every field that still stops the trip from saving. */
export function FormProblems({ errors, show }: Readonly<{ errors: TripFormErrors; show: boolean }>) {
  const names = FIELD_NAMES.filter(([key]) => errors[key]).map(([, name]) => name);
  if (!show || names.length === 0) return null;
  return (
    <p role="alert" className={styles.formProblems}>
      Still needed: {names.join(", ")}.
    </p>
  );
}

/** True when a field holds text it couldn't turn into a choice. Saving would drop it without a word. */
export function hasUnfinishedText(form: HTMLElement): boolean {
  return form.querySelector("[data-unfinished]") !== null;
}

/**
 * Go to the first field with an error, after the errors have been drawn. An
 * error sits beside its field, so the field is the first control next to it.
 */
export function focusFirstProblem(form: HTMLElement): void {
  requestAnimationFrame(() => {
    const error = form.querySelector('[data-field-error]:not([data-empty="true"])');
    const control = error?.parentElement?.querySelector<HTMLElement>("input, button:not([aria-label^='Remove'])");
    control?.scrollIntoView?.({ block: "center" });
    control?.focus({ preventScroll: true });
  });
}
