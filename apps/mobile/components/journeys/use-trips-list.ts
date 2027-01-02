import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '@/lib/api/provider';
import { useAuth } from '@/lib/auth';

/** Release 1's trips. The tab reads them while it asks which design to show, and the list takes that answer over. */
export function useTripsList(wanted = true) {
  const api = useApiClient();
  const { user, isLoading } = useAuth();
  return useQuery({
    queryKey: ['trips', 'list'],
    queryFn: () => api.listTrips({ limit: 50 }),
    enabled: wanted && !isLoading && user !== null,
    staleTime: 10_000,
  });
}
