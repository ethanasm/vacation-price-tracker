import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth';
import type { ApiClient, Comparison, NearbyStart } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { useApiClient } from '@/lib/api/provider';
import { comparesTrip, POLL_MS } from '@/lib/compare';

/** The user's newest comparison. */
export const COMPARISON_KEY = ['comparison'] as const;

export interface ComparisonState {
  /** False until the first read has answered. */
  ready: boolean;
  /** Why the page has nothing to show, in words. */
  failed: string | null;
  /** News stopped coming while it runs; it goes on by itself on the server. */
  offline: boolean;
  /** The trip it compares around, when it started from one. */
  nearby: NearbyStart | null;
  comparison: Comparison | null;
  show: (comparison: Comparison) => void;
  reload: () => void;
}

/** News of the comparison that runs, else the newest one. */
async function read(api: ApiClient, last: Comparison | null | undefined): Promise<Comparison | null> {
  if (last?.status !== 'running') return api.comparisons.newest();
  try {
    return await api.comparisons.get(last.id);
  } catch (error) {
    // Its day is over.
    if (error instanceof ApiError && error.status === 404) return api.comparisons.newest();
    throw error;
  }
}

const again = (count: number, error: Error) => count < 1 && !(error instanceof ApiError && error.status < 500);

/** The last comparison, kept up to date while it runs. With a trip, only one made from that trip's search. */
export function useComparison(tripId: string | null): ComparisonState {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const { user, isLoading } = useAuth();
  const enabled = !isLoading && user !== null;
  const start = useQuery({
    queryKey: [...COMPARISON_KEY, 'nearby', tripId],
    queryFn: () => api.comparisons.nearby(tripId ?? ''),
    enabled: enabled && tripId !== null,
    retry: again,
  });
  const key = [...COMPARISON_KEY, 'newest'];
  const newest = useQuery({
    queryKey: key,
    queryFn: () => read(api, queryClient.getQueryData<Comparison | null>(key)),
    enabled,
    retry: again,
    refetchInterval: ({ state }) =>
      state.data?.status === 'running' ? POLL_MS * (state.status === 'error' ? 5 : 1) : false,
  });
  const nearby = start.data ?? null;
  const last = newest.data ?? null;
  const ready = newest.data !== undefined && (tripId === null || nearby !== null);
  const error = ready ? null : (start.error ?? newest.error);
  return {
    ready: ready || error !== null,
    failed: error ? problemText(error) : null,
    offline: newest.isRefetchError && last?.status === 'running',
    nearby,
    comparison: last && ready && (!nearby || comparesTrip(last, nearby)) ? last : null,
    show: (comparison) => {
      // An answer on its way is about the comparison before this one.
      void queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, comparison);
    },
    reload: () => void queryClient.refetchQueries({ queryKey: COMPARISON_KEY }),
  };
}

/** What the server said went wrong, or a sentence of ours. */
export function problemText(error: unknown): string {
  if (error instanceof ApiError) return error.detail || error.message;
  return "Couldn't reach Vacation Price Tracker. Check your connection and try again.";
}
