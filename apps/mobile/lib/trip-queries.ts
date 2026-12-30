/**
 * React Query invalidation for trip changes. The home insights read the same
 * trips, so anything that makes the trip list stale makes them stale too:
 * every screen invalidates through here, never `['trips']` by hand.
 */
import type { QueryClient } from '@tanstack/react-query';

export const TRIPS_KEY = ['trips'] as const;
/** Cards. Always matched exactly: the summary's keys sit under it. */
export const INSIGHTS_KEY = ['insights'] as const;

/**
 * The summary's key carries the cards' `dataUpdatedAt`, so it refetches once
 * the cards have (both are built server-side, and a model call is not free)
 * rather than racing them when `['insights']` is invalidated.
 */
export function insightsSummaryKey(cardsUpdatedAt: number): readonly ['insights', 'summary', number] {
  return ['insights', 'summary', cardsUpdatedAt];
}

/** Invalidates the trip list and the insight cards; the summary follows the cards. */
export async function invalidateTripLists(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: TRIPS_KEY }),
    queryClient.invalidateQueries({ queryKey: INSIGHTS_KEY, exact: true }),
  ]);
}

/**
 * Invalidates the lists (not awaited) and one trip's detail. The returned
 * promise settles when the detail has refetched, so a caller can keep an
 * action disabled until it lands.
 */
export function invalidateTrip(queryClient: QueryClient, tripId: string): Promise<void> {
  void invalidateTripLists(queryClient);
  return queryClient.invalidateQueries({ queryKey: ['trip', tripId] });
}

/**
 * Re-reads one trip's detail and nothing else: the trip screen's poll while a
 * multi-city leg's board loads, which changes no list or insight.
 */
export function refreshTripDetail(queryClient: QueryClient, tripId: string): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: ['trip', tripId], exact: true });
}

/**
 * Shows the detail a save answered with. A read already on its way started
 * before the save, so it is cancelled rather than let put the old trip back.
 */
export async function storeTripDetail<T>(queryClient: QueryClient, tripId: string, data: T): Promise<void> {
  await queryClient.cancelQueries({ queryKey: ['trip', tripId], exact: true });
  queryClient.setQueryData(['trip', tripId], data);
}

/**
 * After a mark-bought or undo on the trip screen: the bought side leaves the
 * insight card and the list total changes, so everything is refetched. Settles
 * when the trip itself has.
 */
export function purchaseChanged(queryClient: QueryClient, tripId: string): Promise<void> {
  return invalidateTrip(queryClient, tripId);
}

/** After an alert edit: the trip and the list's alert line change, the insights don't. */
export function alertChanged(queryClient: QueryClient, tripId: string): Promise<void> {
  void queryClient.invalidateQueries({ queryKey: TRIPS_KEY });
  return refreshTripDetail(queryClient, tripId);
}

/** Pull to refresh on the home list: the trips refetch themselves; this refetches the cards, and the summary follows. */
export function refetchInsights(queryClient: QueryClient): Promise<void> {
  return queryClient.refetchQueries({ queryKey: INSIGHTS_KEY, exact: true });
}
