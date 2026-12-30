/**
 * Root layout — provider chain for the whole app.
 *   GestureHandlerRootView → SafeAreaProvider → ThemeProvider → AuthProvider
 *   → QueryClientProvider → ApiClientProvider → PushRegistrationProvider → Stack
 * Fonts are loaded before the first paint (splash held up). The auth gate
 * redirects signed-out users to (auth)/sign-in.
 */
import React from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';

import { ThemeProvider } from '@/lib/theme';
import { AuthProvider, useAuth } from '@/lib/auth';
import { useAppFonts } from '@/lib/fonts';
import { ApiClientProvider, useApiClient } from '@/lib/api/provider';
import { store } from '@/lib/store';
import { configureNotificationHandler } from '@/lib/notifications';
import { NotificationTapHandler, PushRegistrationProvider } from '@/components/push-registration';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function RootLayout(): React.JSX.Element | null {
  const fontsLoaded = useAppFonts();

  React.useEffect(() => {
    if (fontsLoaded) SplashScreen.hideAsync().catch(() => undefined);
  }, [fontsLoaded]);

  // Configure the foreground banner / Android heads-up channel once at start.
  React.useEffect(() => {
    configureNotificationHandler();
  }, []);

  if (!fontsLoaded) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <AuthProvider>
            <Providers>
              <AuthGate />
              <NotificationTapHandler />
              {/* Dark content in both schemes: the status bar sits over the
                  yellow sign band, which keeps its light colours in dark. A
                  fixed style, deliberately not "auto" (which would follow the
                  scheme). */}
              <StatusBar style="dark" />
            </Providers>
          </AuthProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function Providers({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [queryClient] = React.useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider>
        <PushRegistrationProvider>{children}</PushRegistrationProvider>
      </ApiClientProvider>
    </QueryClientProvider>
  );
}

/**
 * Redirects between the (auth) group and the app shell based on session state.
 * Renders the active route via <Stack>.
 */
function AuthGate(): React.JSX.Element {
  const { user, isLoading } = useAuth();
  const segments = useSegments();
  const router = useRouter();
  const queryClient = useQueryClient();

  React.useEffect(() => {
    if (isLoading) return;
    const inAuthGroup = segments[0] === '(auth)';
    if (!user && !inAuthGroup) {
      // replace() alone swaps only the top screen, leaving this account's
      // screens under the next one's, a swipe back away.
      if (router.canDismiss()) router.dismissAll();
      router.replace('/(auth)/sign-in');
    } else if (user && inAuthGroup) {
      router.replace('/(tabs)');
    }
  }, [user, isLoading, segments, router]);

  // Without a running trial or subscription only paying and Settings stay open.
  const api = useApiClient();
  const signedIn = !isLoading && user !== null;
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => api.getMe(), enabled: signedIn });
  const locked = signedIn && me?.locked === true;
  const unlocked = signedIn && me?.locked === false;
  React.useEffect(() => {
    const at: string | undefined = segments[0];
    if (locked && at !== 'subscribe' && at !== 'settings' && at !== '(auth)') {
      if (router.canDismiss()) router.dismissAll();
      router.replace('/subscribe');
    } else if (unlocked && at === 'subscribe') {
      router.replace('/(tabs)');
    }
  }, [locked, unlocked, segments, router]);

  // However the session ended, the next account must not see its cached trips.
  const signedOut = !isLoading && !user;
  React.useEffect(() => {
    if (!signedOut) return;
    queryClient.clear();
    // The next account on this phone must not get this one's purchases.
    store?.setUser(null).catch(() => undefined);
  }, [signedOut, queryClient]);

  return (
    <Stack screenOptions={{ headerShown: false, gestureEnabled: true }}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="(auth)" />
      <Stack.Screen name="trip/[id]" options={{ presentation: 'card' }} />
      <Stack.Screen name="trip/[id]/edit" options={{ presentation: 'modal' }} />
      <Stack.Screen name="trip/[id]/chat" options={{ presentation: 'modal' }} />
      <Stack.Screen name="trip/new" options={{ presentation: 'modal' }} />
      <Stack.Screen name="subscribe" options={{ gestureEnabled: false }} />
      <Stack.Screen name="settings" options={{ presentation: 'card' }} />
    </Stack>
  );
}
