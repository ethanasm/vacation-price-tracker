import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth';
import { useApiClient } from '../lib/api/provider';
import { type ClientFeatures, FEATURES_KEY, featuresFromResponse } from '../lib/features';

const RETRY_MS = 15_000;

/**
 * The client features, read once and shared through the query cache. After a
 * failed read it keeps asking: without them a multi-city trip shows the wrong
 * route and New trip has no multi-city option. `known` turns true with the first
 * answer or failure: until then a screen with an old and a new look shows neither.
 */
export function useFeatures(): ClientFeatures & { ready: boolean; known: boolean } {
  const api = useApiClient();
  const { user, isLoading } = useAuth();
  const query = useQuery({
    queryKey: FEATURES_KEY,
    queryFn: () => api.getFeatures(),
    // Asked before the saved sign-in has loaded, the server refuses.
    enabled: !isLoading && user !== null,
    refetchInterval: ({ state }) => (state.status === 'error' ? RETRY_MS : false),
  });
  return { ...featuresFromResponse(query.data), ready: query.isSuccess, known: query.isSuccess || query.failureCount > 0 || query.isError };
}
