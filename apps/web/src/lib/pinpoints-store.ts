/**
 * The Pinpoints route that waits in this tab, through signing in and paying, until it becomes a
 * form, is discarded or its half hour is over. Never a cookie and never sent anywhere: signing in
 * doesn't carry it, and another tab doesn't see it.
 */
import { useEffect, useSyncExternalStore } from "react";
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

/** The first account that is known here owns the route from then on, wherever it is in the app. */
export function claimRoute(userId: string): void {
  const held = waitingRoute();
  if (held && held.owner === null) keepRoute({ ...held, owner: userId });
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

/** The route that waits here. It changes once more when its half hour is over. */
export function useWaitingRoute(): Waiting | null {
  const route = useSyncExternalStore(subscribe, waitingRoute, () => null);
  const until = route?.until;
  useEffect(() => {
    if (until === undefined || until <= Date.now()) return;
    const timer = setTimeout(() => keepRoute(current && { ...current }), until - Date.now() + 10);
    return () => clearTimeout(timer);
  }, [until]);
  return route;
}

/** For tests: what a reload does. */
export function rereadRoute(): void {
  read = false;
  current = null;
}
