import React from 'react';
import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { useRouter, useSegments } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth';
import { useApiClient } from '@/lib/api/provider';
import {
  getExpoPushTokenOrNull,
  hasNotificationPermissionAsync,
  tripIdFromTap,
} from '@/lib/notifications';
import { createPushRegistrar } from '@/lib/push-registration';

interface PushRegistration {
  /** Register now, e.g. right after the user allowed notifications. */
  registerDevice: () => Promise<void>;
  /** Sign out, removing this device from push first. */
  signOut: () => Promise<void>;
}

const PushRegistrationContext = React.createContext<PushRegistration | null>(null);

/**
 * Registers this device for push while a user is signed in: at sign-in, at each
 * launch, when the app comes back to the foreground (retries an offline start,
 * and picks up a permission granted in the OS settings) and when the OS rotates
 * the token. Never asks for permission; the Settings toggle does.
 */
export function PushRegistrationProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const { user, signOut: endSession } = useAuth();
  const userId = user?.id ?? null;

  const [registrar] = React.useState(() =>
    createPushRegistrar({
      api,
      platform: Platform.OS,
      hasPermission: hasNotificationPermissionAsync,
      getToken: getExpoPushTokenOrNull,
    }),
  );

  React.useEffect(() => {
    registrar.setUser(userId);
    if (!userId || Platform.OS === 'web') return;
    void registrar.sync();
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') void registrar.sync();
    });
    const rotation = Notifications.addPushTokenListener((token) => void registrar.rotate(token));
    return () => {
      appState.remove();
      rotation.remove();
    };
  }, [registrar, userId]);

  const value = React.useMemo<PushRegistration>(
    () => ({
      registerDevice: () => registrar.sync(),
      signOut: async () => {
        if (Platform.OS !== 'web') await registrar.unregister();
        // The next account on this phone must not see this one's cached trips.
        queryClient.clear();
        await endSession();
      },
    }),
    [registrar, queryClient, endSession],
  );

  return <PushRegistrationContext.Provider value={value}>{children}</PushRegistrationContext.Provider>;
}

export function usePushRegistration(): PushRegistration {
  const value = React.useContext(PushRegistrationContext);
  if (!value) throw new Error('usePushRegistration must be used within PushRegistrationProvider');
  return value;
}

/**
 * Opens the trip of a tapped price-drop push. Reads the *last* response rather
 * than only listening, because the tap that launches a closed app happens
 * before any listener exists. The tap is held until a session is loaded and the
 * auth gate has left the sign-in screen, then cleared so it opens once.
 */
function TapHandler(): null {
  const response = Notifications.useLastNotificationResponse();
  const { user, isLoading } = useAuth();
  const router = useRouter();
  const inAuthGroup = useSegments()[0] === '(auth)';
  const ready = !isLoading && user !== null && !inAuthGroup;

  React.useEffect(() => {
    if (!response || !ready) return;
    const tripId = tripIdFromTap(response);
    Notifications.clearLastNotificationResponse();
    if (tripId) router.push(`/trip/${encodeURIComponent(tripId)}`);
  }, [response, ready, router]);

  return null;
}

/** Nothing on web, which has no push and whose module lacks these calls. */
export function NotificationTapHandler(): React.JSX.Element | null {
  return Platform.OS === 'web' ? null : <TapHandler />;
}
