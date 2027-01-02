/**
 * The Pinpoints route that waits on this phone, through signing in and paying, until it becomes a
 * form, is discarded or its half hour is over. Never sent anywhere. Twin of
 * apps/web/src/lib/pinpoints-store.ts; the storage is handed in.
 */
import { placeFor } from '@/components/compare/place';
import { arrived, type PinpointsRoute, readRoute, readWaiting, type Waiting } from './pinpoints';
import type { TextStorage } from './trip-form-store';

const KEY = 'vpt.pinpoints';
/** How long an ended route is still worth a word about. Later, the app just opens. */
const FORGOTTEN_MS = 24 * 60 * 60_000;

/** The route in an address that opened the app, `vpt://trip/new?…` or the website's own, or null. */
export function routeInLink(link: string): PinpointsRoute | null {
  const query = /(?:^|\/)trips?\/new\?([^#]*)/.exec(link)?.[1];
  return query ? readRoute(new URLSearchParams(query), placeFor) : null;
}

export interface RouteStore {
  /** Reads what an earlier start of the app left. A link that came first wins. */
  load(): Promise<void>;
  waiting(): Waiting | null;
  keep(next: Waiting | null): void;
  /** The first account that is known here owns the route from then on, wherever it is in the app. */
  claim(userId: string): void;
  /** At sign-out. One that nobody has signed in for yet still waits for whoever does. */
  forgetOwned(): Promise<void>;
  /** Notes the route of a link. False when it holds none. */
  note(link: string): boolean;
  subscribe(listener: () => void): () => void;
}

export function createRouteStore(storage: TextStorage): RouteStore {
  let current: Waiting | null = null;
  let loading: Promise<void> | null = null;
  let settled = false;
  let last: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();
  const set = (next: Waiting | null) => {
    settled = true;
    current = next;
    for (const listener of listeners) listener();
  };
  const keep = (next: Waiting | null) => {
    set(next);
    // In order, and a phone that can't store it keeps it for as long as the app is open.
    last = last.then(() => (next ? storage.write(KEY, JSON.stringify(next)) : storage.remove(KEY))).catch(() => undefined);
  };
  const load = () => {
    loading ??= storage.read(KEY).then(
      (text) => {
        if (settled) return;
        const kept = readWaiting(text, placeFor);
        if (kept && Date.now() > kept.until + FORGOTTEN_MS) keep(null);
        else set(kept);
      },
      () => undefined,
    );
    return loading;
  };
  return {
    load,
    waiting: () => current,
    keep,
    claim(userId) {
      if (current && current.owner === null) keep({ ...current, owner: userId });
    },
    async forgetOwned() {
      await load();
      if (current?.owner) keep(null);
      await last;
    },
    note(link) {
      const route = routeInLink(link);
      if (route) keep(arrived(route, Date.now()));
      return route !== null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
