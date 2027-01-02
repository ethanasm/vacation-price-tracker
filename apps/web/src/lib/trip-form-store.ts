/**
 * The New trip form as it was left, kept in this browser until it is priced, discarded or
 * someone signs out. Only the account that wrote it gets it back. Never sent anywhere.
 */
import { type NewTrip, readForm } from "./new-trip";

const FORM = "vpt:new-trip";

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

export function forgetForms(): void {
  write(FORM, null);
}
