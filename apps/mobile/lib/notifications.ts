/**
 * Push-notification glue for the mobile app.
 *
 * The *pure* piece is `buildPriceDropNotification` — the title/body/data copy a
 * price-drop renders with in the dev preview. The server writes its own copy
 * (apps/worker/worker/activities/notifications.py) but shares the `data` key,
 * the channel id and the category id below. To keep this module importable
 * by node:test (which can't transform React Native's source), the RN/Expo
 * modules are `require`d lazily *inside* the glue functions rather than at the
 * top level — so importing `buildPriceDropNotification` never pulls RN in.
 *
 * The glue is a thin wrapper over `expo-notifications`:
 *  - `configureNotificationHandler()` — foreground banner + Android heads-up
 *    channel + iOS presentation, wired once at app start (see app/_layout.tsx).
 *  - `hasNotificationPermissionAsync()` / `ensureNotificationPermissionAsync()`
 *    — read the permission, or ask for it. Only Settings asks.
 *  - `getExpoPushTokenOrNull()` — the device's Expo push token. Sending it to
 *    the server is `lib/push-registration.ts`.
 *  - `presentLocalPriceDrop()` — schedules a local notification so the
 *    lock-screen / heads-up rendering can be checked without a real drop.
 */
/* eslint-disable @typescript-eslint/no-require-imports --
 * RN/Expo modules are required lazily inside the glue functions (not at module
 * top level) so node:test can import the pure builder without transforming
 * React Native's source. See the module doc above. */

import type { DevicePushToken } from 'expo-notifications';
import { errorMessage, logClientEvent } from './telemetry';

export interface PriceDropArgs {
  tripName: string;
  /** Notification threshold in whole dollars, or null when none is set. */
  threshold: number | null;
  /** Current trip total in whole dollars. */
  total: number;
  tripId: string;
}

export interface PriceDropContent {
  title: string;
  body: string;
  data: { trip_id: string };
}

/**
 * Channel id for the Android heads-up price-drop notifications. The server
 * names this channel in every Android push, and Android shows nothing for a
 * channel that doesn't exist, so keep it equal to `_ANDROID_CHANNEL_ID` in
 * apps/worker/worker/activities/notifications.py (same for the category).
 */
export const PRICE_DROP_CHANNEL_ID = 'price-drops';

/**
 * Notification category id carrying the Android heads-up action buttons
 * (VIEW TRIP / DISMISS). Reused as the `categoryIdentifier` on scheduled
 * price-drop notifications.
 */
export const PRICE_DROP_CATEGORY_ID = 'price-drop';

/** Action id of "View trip"; anything but DISMISS_ACTION_ID opens the trip. */
export const VIEW_TRIP_ACTION_ID = 'viewTrip';
/** Action id that just dismisses the heads-up card. */
export const DISMISS_ACTION_ID = 'dismiss';

/**
 * Pure builder for the price-drop notification copy. Kept import-free of React
 * Native so it can be unit-tested directly with node:test.
 *
 * Title: `📉 {tripName} just dropped below ${threshold}` — or, when no threshold
 * is configured, `📉 {tripName} price drop`.
 * Body: `Now $${total} total — tap to view the trip.` (thousands-separated).
 */
export function buildPriceDropNotification({
  tripName,
  threshold,
  total,
  tripId,
}: PriceDropArgs): PriceDropContent {
  const title =
    threshold != null
      ? `📉 ${tripName} just dropped below $${threshold.toLocaleString()}`
      : `📉 ${tripName} price drop`;
  return {
    title,
    body: `Now $${total.toLocaleString()} total — tap to view the trip.`,
    data: { trip_id: tripId },
  };
}

/** The parts of an expo-notifications response that decide where a tap goes. */
export interface NotificationTap {
  actionIdentifier: string;
  notification: { request: { content: { data?: Record<string, unknown> | null } } };
}

/** The trip a tapped price-drop opens, or null (dismissed, or no trip in it). */
export function tripIdFromTap(tap: NotificationTap): string | null {
  if (tap.actionIdentifier === DISMISS_ACTION_ID) return null;
  const tripId = tap.notification.request.content.data?.trip_id;
  return typeof tripId === 'string' && tripId ? tripId : null;
}

/**
 * Configure how a notification is presented while the app is foregrounded, plus
 * the Android channel used for heads-up alerts. Idempotent; call once at start.
 */
export function configureNotificationHandler(): void {
  const Notifications = require('expo-notifications') as typeof import('expo-notifications');
  const { Platform } = require('react-native') as typeof import('react-native');

  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });

  if (Platform.OS === 'android') {
    // MAX importance = heads-up card on Android 8+.
    void Notifications.setNotificationChannelAsync(PRICE_DROP_CHANNEL_ID, {
      name: 'Price drops',
      importance: Notifications.AndroidImportance.MAX,
      sound: 'default',
    }).catch(() => undefined);

    // Android heads-up actions: VIEW TRIP (deep-links via data.trip_id, see
    // tripIdFromTap) + DISMISS (clears the card). iOS keeps
    // the plain lock-screen banner — no category attached.
    void Notifications.setNotificationCategoryAsync(PRICE_DROP_CATEGORY_ID, [
      {
        identifier: VIEW_TRIP_ACTION_ID,
        buttonTitle: 'View trip',
        options: { opensAppToForeground: true },
      },
      {
        identifier: DISMISS_ACTION_ID,
        buttonTitle: 'Dismiss',
        options: { opensAppToForeground: false, isDestructive: true },
      },
    ]).catch(() => undefined);
  }
}

let tokenFailureReported = false;

/** Whether notifications may be shown already. Never prompts. */
export async function hasNotificationPermissionAsync(): Promise<boolean> {
  const Notifications = require('expo-notifications') as typeof import('expo-notifications');
  return (await Notifications.getPermissionsAsync()).status === 'granted';
}

/**
 * Ask for notification permission if it hasn't been granted yet. Resolves true
 * when notifications may be shown.
 */
export async function ensureNotificationPermissionAsync(): Promise<boolean> {
  if (await hasNotificationPermissionAsync()) return true;
  const Notifications = require('expo-notifications') as typeof import('expo-notifications');
  const requested = await Notifications.requestPermissionsAsync();
  return requested.status === 'granted';
}

/**
 * The device's Expo push token, or null when there is none to be had: web, a
 * simulator, offline, or an Android build without Firebase credentials. Pass
 * the native token when a rotation event already delivered it: fetching it
 * again from inside that event fires the event again.
 */
export async function getExpoPushTokenOrNull(
  devicePushToken?: DevicePushToken,
): Promise<string | null> {
  const { Platform } = require('react-native') as typeof import('react-native');
  if (Platform.OS === 'web') return null;

  const Notifications = require('expo-notifications') as typeof import('expo-notifications');
  const Constants = (require('expo-constants') as { default: typeof import('expo-constants').default })
    .default;
  const projectId =
    Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;

  try {
    const token = await Notifications.getExpoPushTokenAsync({ projectId, devicePushToken });
    return token.data;
  } catch (error) {
    // Once per launch: the caller retries on every foreground, and a build
    // without push credentials fails each time.
    if (!tokenFailureReported) {
      tokenFailureReported = true;
      logClientEvent('push.token_unavailable', { message: errorMessage(error), level: 'warn' });
    }
    return null;
  }
}

/**
 * Stop this device receiving pushes at all, until the next
 * `getExpoPushTokenOrNull()`. Auto-registration goes first: left on,
 * expo-notifications would turn push back on at the next launch.
 */
export async function disablePushAsync(): Promise<void> {
  const Notifications = require('expo-notifications') as typeof import('expo-notifications');
  await Notifications.setAutoServerRegistrationEnabledAsync(false);
  await Notifications.unregisterForNotificationsAsync();
}

/**
 * Render a price-drop locally (foreground banner / lock-screen / heads-up). Used
 * by the dev preview card in Settings.
 */
export async function presentLocalPriceDrop(args: PriceDropArgs): Promise<void> {
  const Notifications = require('expo-notifications') as typeof import('expo-notifications');
  const { Platform } = require('react-native') as typeof import('react-native');

  await Notifications.scheduleNotificationAsync({
    content: {
      ...buildPriceDropNotification(args),
      // Android: route to the heads-up channel and attach the VIEW TRIP /
      // DISMISS action category. iOS keeps the plain lock-screen banner.
      ...(Platform.OS === 'android'
        ? { channelId: PRICE_DROP_CHANNEL_ID, categoryIdentifier: PRICE_DROP_CATEGORY_ID }
        : null),
    },
    trigger: null,
  });
}
