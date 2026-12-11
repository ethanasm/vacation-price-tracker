/**
 * React Query invalidation for trip changes. The home insights read the same
 * trips, so anything that makes the trip list stale makes them stale too:
 * every screen invalidates through here, never `['trips']` by hand.
 */
import type { QueryClient } from '@tanstack/react-query';

export const TRIPS_KEY = ['trips'] as const;
/** Cards. The summary, `['insights', 'summary']`, sits under it. */
export const INSIGHTS_KEY = ['insights'] as const;
export const INSIGHTS_SUMMARY_KEY = ['insights', 'summary'] as const;

/** Invalidates the trip list, the insight cards and the summary. */
export async function invalidateTripLists(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: TRIPS_KEY }),
    queryClient.invalidateQueries({ queryKey: INSIGHTS_KEY }),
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
