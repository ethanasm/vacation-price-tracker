import React from 'react';
import { Alert, AppState } from 'react-native';
import * as Linking from 'expo-linking';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '@/lib/api/provider';
import type { UserResponse } from '@/lib/api/client';
import { ensureNotificationPermissionAsync, hasNotificationPermissionAsync } from '@/lib/notifications';
import { usePushRegistration } from './push-registration';
import { ToggleRow } from './aurora/toggle-row';

const PUSH_PERMISSION_KEY = ['push-permission'] as const;

/**
 * Push, as a toggle sees it. It reads on only when a push would show: the account setting
 * is on *and* this phone allows notifications. Turning it on is the one place
 * the app asks for that permission. Turning it off is account-wide, like email.
 */
export function usePush(enabled: boolean): {
  on: boolean;
  busy: boolean;
  /** False when this phone doesn't allow notifications. Rejects when it wasn't saved. */
  change: (next: boolean) => Promise<boolean>;
} {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const { registerDevice } = usePushRegistration();

  const permission = useQuery({
    queryKey: PUSH_PERMISSION_KEY,
    queryFn: hasNotificationPermissionAsync,
  });
  // The user can change it in the phone's settings while this screen is open.
  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void queryClient.invalidateQueries({ queryKey: PUSH_PERMISSION_KEY });
    });
    return () => sub.remove();
  }, [queryClient]);

  const mutation = useMutation({
    mutationFn: async (next: boolean) => {
      if (next) {
        const allowed = await ensureNotificationPermissionAsync();
        queryClient.setQueryData(PUSH_PERMISSION_KEY, allowed);
        if (!allowed) return null;
      }
      const updated = await api.updatePreferences({ push_notifications_enabled: next });
      if (next && !(await registerDevice())) {
        Alert.alert(
          'This device isn’t set up for alerts yet',
          'Check your connection. The app tries again each time you open it.',
        );
      }
      return updated;
    },
    onSuccess: (updated) => {
      if (!updated) {
        // iOS shows its prompt once; after a "no" only its settings can undo it.
        Alert.alert(
          'Notifications are off',
          'Allow notifications for this app in your phone’s settings, then try again.',
          [
            { text: 'Not now', style: 'cancel' },
            { text: 'Open settings', onPress: () => void Linking.openSettings() },
          ],
        );
        return;
      }
      queryClient.setQueryData<UserResponse>(['me'], (current) =>
        current ? { ...current, push_notifications_enabled: updated.push_notifications_enabled } : current,
      );
    },
  });
  return {
    on: enabled && permission.data === true,
    busy: mutation.isPending || permission.isLoading,
    change: async (next) => (await mutation.mutateAsync(next)) !== null,
  };
}

export function PushToggleRow({ enabled }: { enabled: boolean }): React.JSX.Element {
  const { on, busy, change } = usePush(enabled);
  return (
    <ToggleRow
      title="Push notifications"
      subtitle="Get an alert on this device as soon as a tracked trip drops below your price target."
      value={on}
      disabled={busy}
      onValueChange={(next) => {
        change(next).catch(() => Alert.alert('Failed to update settings', 'Please try again.'));
      }}
      testID="settings-push-toggle"
    />
  );
}
