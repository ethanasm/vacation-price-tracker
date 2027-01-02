import { Alert } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api/errors';
import { useApiClient } from '@/lib/api/provider';
import { useAuth } from '@/lib/auth';
import { noteDeleted } from '@/lib/auth/deleted-note';

/** Deletes the account and signs out, so the gate in app/_layout.tsx leaves for the sign-in screen. */
export function useDeleteAccount() {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const { signOut } = useAuth();
  return useMutation({
    mutationFn: () => api.deleteAccount(),
    onSuccess: async () => {
      noteDeleted(true);
      queryClient.clear();
      await signOut();
    },
    onError: (err) => {
      // A 503 says why: the subscription could not be cancelled.
      const reason = err instanceof ApiError && err.status === 503 ? err.detail : null;
      Alert.alert('Failed to delete account', reason ?? 'Nothing was deleted. Please try again.');
    },
  });
}
