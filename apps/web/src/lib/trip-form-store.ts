/**
 * The New trip form as it was left, kept in this browser until it is priced, discarded or
 * someone signs out. Only the account that wrote it gets it back. Never sent anywhere.
 */
import { type NewTrip, type PicksBefore, readForm } from "./new-trip";

const FORM = "vpt:new-trip";
const PICKS = "vpt:picks-before-edit";

function read(key: string, userId: string): Record<string, unknown> | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    return saved && saved.user === userId ? saved : null;
  } catch {
    return null;
  }
}

function write(key: string, value: object | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage is blocked or full: the form lives as long as the page.
  }
}

export interface SavedForm {
  form: NewTrip;
  /** The draft on the server it changes, if it does. */
  draftId: string | null;
}

export function savedForm(userId: string, today: string): SavedForm | null {
  const saved = read(FORM, userId);
  const form = readForm(JSON.stringify(saved?.form ?? null), today);
  if (!form) return null;
  return {
    form,
    draftId: typeof saved?.draftId === "string" ? saved.draftId : null,
  };
}

export function saveForm(userId: string, saved: SavedForm | null): void {
  write(FORM, saved && { user: userId, ...saved });
}

/** What was picked before an edit, so Review prices can name what the edit let go. */
export function picksBefore(userId: string, tripId: string): PicksBefore | null {
  const saved = read(PICKS, userId);
  if (saved?.tripId !== tripId || !Array.isArray(saved.flights)) return null;
  return {
    flights: saved.flights.filter((label): label is string => typeof label === "string"),
    hotel: typeof saved.hotel === "string" ? saved.hotel : null,
  };
}

export function savePicksBefore(
  userId: string,
  tripId: string,
  picks: PicksBefore | null,
): void {
  write(PICKS, picks && { user: userId, tripId, ...picks });
}

export function forgetForms(): void {
  write(FORM, null);
  write(PICKS, null);
}
