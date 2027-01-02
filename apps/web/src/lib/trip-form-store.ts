/**
 * The New trip form as it was left, kept in this browser until it is priced, discarded or
 * someone signs out. Only the account that wrote it gets it back. Never sent anywhere.
 */
import { isStarted, type NewTrip, readForm } from "./new-trip";
import type { PinpointsSource } from "./pinpoints";
import { forgetOwnedRoute } from "./pinpoints-store";
import { forgetWaysBack } from "./way-back";

const FORM = "vpt:new-trip";

/** What couldn't be stored, because storage is blocked or full. It lives as long as the page. */
const unstored = new Map<string, string>();

function read(key: string, userId: string): Record<string, unknown> | null {
  try {
    const saved = JSON.parse(unstored.get(key) ?? localStorage.getItem(key) ?? "null");
    return saved && saved.user === userId ? saved : null;
  } catch {
    return null;
  }
}

function write(key: string, value: object | null): void {
  unstored.delete(key);
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    if (value) unstored.set(key, JSON.stringify(value));
  }
}

export interface SavedForm {
  form: NewTrip;
  /** The draft on the server it changes, if it does. */
  draftId: string | null;
  arrival?: Arrival | null;
}

/** For a form that began as a Pinpoints route: where from, when it ends (ms), and the way back. */
export interface Arrival {
  source: PinpointsSource;
  until: number;
  back: string;
}

/** Whether another trip has to ask before taking its place. One from Pinpoints holds it until its half hour ends. */
export const inTheWay = (saved: SavedForm | null, now = Date.now()): saved is SavedForm =>
  saved !== null && (saved.arrival ? now < saved.arrival.until : isStarted(saved.form));

function readArrival(saved: unknown): Arrival | null {
  const { source, until, back } = (saved ?? {}) as Partial<Arrival>;
  if ((source !== "pinpoints" && source !== "pinpoints_ios") || typeof until !== "number") return null;
  return { source, until, back: back ?? "" };
}

export function savedForm(userId: string, today: string): SavedForm | null {
  const saved = read(FORM, userId);
  const form = readForm(JSON.stringify(saved?.form ?? null), today);
  if (!form) return null;
  return {
    form,
    draftId: typeof saved?.draftId === "string" ? saved.draftId : null,
    arrival: readArrival(saved?.arrival),
  };
}

export function saveForm(userId: string, saved: SavedForm | null): void {
  write(FORM, saved && { user: userId, ...saved });
}

export function forgetForms(): void {
  write(FORM, null);
  forgetOwnedRoute();
  forgetWaysBack();
}
