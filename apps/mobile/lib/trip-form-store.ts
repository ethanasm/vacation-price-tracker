/**
 * The New trip form as it was left, kept on this phone until it is priced, discarded or
 * someone signs out. Only the account that wrote it gets it back. Never sent anywhere.
 * Twin of apps/web/src/lib/trip-form-store.ts; the storage is handed in.
 */
import { type NewTrip, readForm } from './new-trip';

export interface TextStorage {
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface SavedForm {
  form: NewTrip;
  /** The draft on the server it changes, if it does. */
  draftId: string | null;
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
  const next = <T>(run: () => Promise<T>): Promise<T> => {
    const mine = last.then(run);
    last = mine.catch(() => undefined);
    return mine;
  };
  /** A phone that can't store it keeps the form for as long as the screen is open. */
  const write = (key: string, value: object | null): Promise<void> =>
    next(() => (value === null ? storage.remove(key) : storage.write(key, JSON.stringify(value)))).catch(
      () => undefined,
    );
  const read = (key: string, userId: string): Promise<Record<string, unknown> | null> =>
    next(async () => {
      const saved = JSON.parse((await storage.read(key)) ?? 'null') as Record<string, unknown> | null;
      return saved?.user === userId ? saved : null;
    }).catch(() => null);

  return {
    async savedForm(userId, today) {
      const saved = await read(FORM, userId);
      const form = readForm(JSON.stringify(saved?.form ?? null), today);
      return form && { form, draftId: typeof saved?.draftId === 'string' ? saved.draftId : null };
    },
    saveForm: (userId, saved) => write(FORM, saved && { user: userId, ...saved }),
    forget: () => write(FORM, null),
  };
}
