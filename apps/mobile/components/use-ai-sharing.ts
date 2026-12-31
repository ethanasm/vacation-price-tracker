import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '../lib/api/provider';
import type { CurrentUser } from '../lib/api/client';
import { refetchInsights } from '../lib/trip-queries';

/** Whether AI companies may receive the user's messages and trips, and how to change it. */
export function useAiSharing() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.getMe() });
  const save = useMutation({
    mutationFn: (allowed: boolean) => api.updatePreferences({ ai_sharing_allowed: allowed }),
    onSuccess: async ({ ai_sharing_allowed }) => {
      // A read already on its way would bring the old answer back.
      await queryClient.cancelQueries({ queryKey: ['me'], exact: true });
      queryClient.setQueryData<CurrentUser>(['me'], (current) =>
        current ? { ...current, ai_sharing_allowed } : current,
      );
      // The summary above the trips is written by the assistant only with a yes.
      void refetchInsights(queryClient);
    },
  });
  return {
    /** Null until the user has been asked; undefined until it is known. */
    allowed: me.data ? (me.data.ai_sharing_allowed ?? null) : undefined,
    failed: me.isError && !me.data,
    reload: () => void me.refetch(),
    saving: save.isPending,
    answer: save.mutateAsync,
  };
}
