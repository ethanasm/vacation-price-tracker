/**
 * The New trip form as it was left, kept on this phone until it is priced, discarded or
 * someone signs out. Only the account that wrote it gets it back. Never sent anywhere.
 * Twin of apps/web/src/lib/trip-form-store.ts; the storage is handed in.
 */
import { isStarted, type NewTrip, readForm } from './new-trip';
import type { PinpointsSource } from './pinpoints';

export interface TextStorage {
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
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
  if ((source !== 'pinpoints' && source !== 'pinpoints_ios') || typeof until !== 'number') return null;
  return { source, until, back: back ?? '' };
}

const FORM = 'vpt.new-trip';

export interface TripFormStore {
  savedForm(userId: string, today: string): Promise<SavedForm | null>;
  saveForm(userId: string, saved: SavedForm | null): Promise<void>;
  forget(): Promise<void>;
}

export function createTripFormStore(storage: TextStorage): TripFormStore {
  /** One at a time and in order, so the last thing typed is the last thing kept. */
  let last: Promise<unknown> = Promise.resolve();
  /** What this phone couldn't store. It lives as long as the app is open. */
  const unstored = new Map<string, string>();
  const next = <T>(run: () => Promise<T>): Promise<T> => {
    const mine = last.then(run);
    last = mine.catch(() => undefined);
    return mine;
  };
  const write = (key: string, value: object | null): Promise<void> =>
    next(async () => {
      unstored.delete(key);
      try {
        await (value === null ? storage.remove(key) : storage.write(key, JSON.stringify(value)));
      } catch {
        if (value) unstored.set(key, JSON.stringify(value));
      }
    });
  const read = (key: string, userId: string): Promise<Record<string, unknown> | null> =>
    next(async () => {
      const saved = JSON.parse(unstored.get(key) ?? (await storage.read(key)) ?? 'null') as Record<string, unknown> | null;
      return saved?.user === userId ? saved : null;
    }).catch(() => null);

  return {
    async savedForm(userId, today) {
      const saved = await read(FORM, userId);
      const form = readForm(JSON.stringify(saved?.form ?? null), today);
      if (!form) return null;
      const draftId = typeof saved?.draftId === 'string' ? saved.draftId : null;
      return { form, draftId, arrival: readArrival(saved?.arrival) };
    },
    saveForm: (userId, saved) => write(FORM, saved && { user: userId, ...saved }),
    forget: () => write(FORM, null),
  };
}
