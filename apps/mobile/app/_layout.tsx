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
import { lockRoute } from '@/lib/lock-route';
import { store } from '@/lib/store';
import { configureNotificationHandler } from '@/lib/notifications';
import { ThankYou } from '@/components/thank-you';
import { restoreLook } from '@/components/journeys/appearance';
import { formStore, wayBackStore } from '@/components/journeys/form-store';
import { routeStore, useOwnedRoute } from '@/components/journeys/route-store';
import { Toasts } from '@/components/journeys/toast';
import { useFeatures } from '@/components/use-features';
import { NotificationTapHandler, PushRegistrationProvider } from '@/components/push-registration';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function RootLayout(): React.JSX.Element | null {
  const fontsLoaded = useAppFonts();
  // Behind the splash screen, so a chosen look doesn't show as a change.
  const [dressed, setDressed] = React.useState(false);
  React.useEffect(() => {
    void Promise.all([restoreLook(), routeStore.load()]).finally(() => setDressed(true));
  }, []);

  React.useEffect(() => {
    if (fontsLoaded && dressed) SplashScreen.hideAsync().catch(() => undefined);
  }, [fontsLoaded, dressed]);

  // Configure the foreground banner / Android heads-up channel once at start.
  React.useEffect(() => {
    configureNotificationHandler();
  }, []);

  if (!fontsLoaded || !dressed) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <AuthProvider>
            <Providers>
              <AuthGate />
              <Toasts />
              <NotificationTapHandler />
              <ThankYou />
              {/* Dark content in both schemes: the status bar sits over the
                  yellow sign band, which keeps its light colours in dark. A
                  fixed style, deliberately not "auto" (which would follow the
                  scheme). Android only: on iOS each screen sets its own, so the
                  same choice is the stack's `statusBarStyle` below. */}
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
  // Once the server knows the account. A session that ran out signs out first, and its route must still wait.
  useOwnedRoute(signedIn ? (me?.id ?? null) : null);
  const target = lockRoute(segments[0], signedIn ? me?.locked : undefined);
  React.useEffect(() => {
    if (!target) return;
    if (router.canDismiss()) router.dismissAll();
    router.replace(target);
  }, [target, segments, router]);

  // However the session ended, the next account must not see its cached trips.
  const signedOut = !isLoading && !user;
  React.useEffect(() => {
    if (!signedOut) return;
    queryClient.clear();
    void formStore.forget();
    void wayBackStore.forget();
    void routeStore.forgetOwned();
    // The next account on this phone must not get this one's purchases.
    store?.setUser(null).catch(() => undefined);
  }, [signedOut, queryClient]);

  const { journeysV2, ready } = useFeatures();

  return (
    <Stack screenOptions={{ headerShown: false, gestureEnabled: true, statusBarStyle: 'dark' }}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="(auth)" />
      <Stack.Screen name="trip/[id]" options={{ presentation: 'card' }} />
      <Stack.Screen name="trip/[id]/edit" options={{ presentation: 'modal' }} />
      <Stack.Screen name="trip/[id]/chat" options={{ presentation: 'modal' }} />
      <Stack.Screen name="trip/[id]/nearby" options={{ presentation: 'card' }} />
      <Stack.Screen name="trip/compare" options={{ presentation: 'card' }} />
      <Stack.Screen name="trip/review" options={{ presentation: 'card' }} />
      {/* The chat's form still opens over the chat. */}
      <Stack.Screen
        name="trip/new"
        options={({ route }) => ({
          presentation: (journeysV2 || !ready) && (route.params as { from?: string } | undefined)?.from !== 'chat' ? 'card' : 'modal',
        })}
      />
      <Stack.Screen name="subscribe" options={{ gestureEnabled: false }} />
      <Stack.Screen name="settings" options={{ presentation: 'card' }} />
    </Stack>
  );
}
