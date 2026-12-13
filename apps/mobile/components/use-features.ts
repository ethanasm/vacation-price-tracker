import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '../lib/api/provider';
import { type ClientFeatures, FEATURES_KEY, featuresFromResponse } from '../lib/features';

/** The client features, read once and shared through the query cache. */
export function useFeatures(): ClientFeatures & { ready: boolean } {
  const api = useApiClient();
  const query = useQuery({ queryKey: FEATURES_KEY, queryFn: () => api.getFeatures() });
  return { ...featuresFromResponse(query.data), ready: query.isSuccess };
}
