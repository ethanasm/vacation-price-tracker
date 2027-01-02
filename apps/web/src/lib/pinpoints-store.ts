/**
 * The Pinpoints route that waits in this tab, through signing in and paying, until it becomes a
 * form, is discarded or its half hour is over. Never a cookie and never sent anywhere: signing in
 * doesn't carry it, and another tab doesn't see it.
 */
import { useSyncExternalStore } from "react";
import { noteArrival } from "./arrival";
import { arrived, readRoute, readWaiting, type Waiting } from "./pinpoints";
import { placeForAirport } from "./trip-suggestions";

const KEY = "vpt:pinpoints";

let current: Waiting | null = null;
let read = false;
const listeners = new Set<() => void>();

export function waitingRoute(): Waiting | null {
  if (!read) {
    read = true;
    try {
      current = readWaiting(sessionStorage.getItem(KEY), placeForAirport);
    } catch {
      // Storage is blocked: a route waits as long as the page lives.
    }
  }
  return current;
}

export function keepRoute(next: Waiting | null): void {
  read = true;
  current = next;
  try {
    if (next) sessionStorage.setItem(KEY, JSON.stringify(next));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Kept in `current`.
  }
  for (const listener of listeners) listener();
}

/** At sign-out. One that nobody has signed in for yet still waits for whoever does. */
export function forgetOwnedRoute(): void {
  if (waitingRoute()?.owner) keepRoute(null);
}

/**
 * Takes the route out of this page's address. The address then only says that there is one, so a
 * reload doesn't start its half hour again and a copied address doesn't carry it.
 */
export function noteRoute(): void {
  const { pathname, search } = globalThis.location;
  const route = readRoute(new URLSearchParams(search), placeForAirport);
  if (!route) return;
  noteArrival();
  keepRoute(arrived(route, Date.now()));
  globalThis.history.replaceState(null, "", pathname === "/" ? "/" : `${pathname}?pinpoints=1`);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useWaitingRoute = () => useSyncExternalStore(subscribe, waitingRoute, () => null);

/** For tests: what a reload does. */
export function rereadRoute(): void {
  read = false;
  current = null;
}
