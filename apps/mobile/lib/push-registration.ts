/**
 * Keeps the server's record of this device's push token in step with the
 * session: registered while a user is signed in and notifications are allowed,
 * removed on sign-out. Pure logic with injected I/O, so node:test covers it;
 * `components/push-registration.tsx` binds it to the app.
 */
import type { DevicePushToken } from 'expo-notifications';
import type { ApiClient } from './api/client';

export interface PushRegistrarDeps {
  api: Pick<ApiClient, 'registerDeviceToken' | 'unregisterDeviceToken'>;
  platform: string;
  /** Must not prompt: only the Settings toggle asks for permission. */
  hasPermission: () => Promise<boolean>;
  getToken: (devicePushToken?: DevicePushToken) => Promise<string | null>;
  /** Turn push off on the device itself, whatever the server knows. */
  disablePush: () => Promise<void>;
  /** How long sign-out waits for the server before going ahead without it. */
  unregisterTimeoutMs?: number;
}

export interface PushRegistrar {
  /** Follow the session: the signed-in user's id, or null once signed out. */
  setUser(userId: string | null): void;
  /**
   * Register this device if it isn't yet. Cheap to repeat, so callers retry by
   * calling again (app foregrounded, permission granted). Never throws;
   * resolves to whether the device is registered now.
   */
  sync(): Promise<boolean>;
  /** The OS replaced the native token: register whatever it now maps to. */
  rotate(devicePushToken: DevicePushToken): Promise<void>;
  /**
   * Remove this device and turn push off on it, so a phone that couldn't reach
   * the server goes quiet too. Call before signing out, while the session still works.
   */
  unregister(): Promise<void>;
}

export function createPushRegistrar(deps: PushRegistrarDeps): PushRegistrar {
  const timeoutMs = deps.unregisterTimeoutMs ?? 4000;
  let user: string | null = null;
  let registeredToken: string | null = null;
  // One operation at a time, so a slow register can't land after the
  // unregister that was meant to undo it.
  let queue: Promise<void> = Promise.resolve();

  function enqueue(work: () => Promise<void>): Promise<void> {
    // Best-effort: the API client has already reported a failed request, and
    // the next sync tries again.
    queue = queue.then(work).catch(() => undefined);
    return queue;
  }

  async function register(devicePushToken?: DevicePushToken): Promise<void> {
    const owner = user;
    if (!owner || !(await deps.hasPermission())) return;
    const token = await deps.getToken(devicePushToken);
    // The session can end while Expo answers.
    if (!token || user !== owner || token === registeredToken) return;
    await deps.api.registerDeviceToken({ expo_push_token: token, platform: deps.platform });
    if (user === owner) registeredToken = token;
  }

  return {
    setUser(userId) {
      if (userId === user) return;
      user = userId;
      registeredToken = null;
    },

    async sync() {
      await enqueue(async () => {
        if (!registeredToken) await register();
      });
      return registeredToken !== null;
    },

    rotate(devicePushToken) {
      return enqueue(() => register(devicePushToken));
    },

    async unregister() {
      const known = registeredToken;
      user = null;
      registeredToken = null;
      const work = enqueue(async () => {
        // Not registered in this run of the app (offline, or permission since
        // turned off) doesn't mean the server has no row from an earlier one.
        const token = known ?? (await deps.getToken());
        if (!token) return;
        await deps.api.unregisterDeviceToken({ expo_push_token: token, platform: deps.platform });
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      });
      await Promise.race([work, timeout]);
      clearTimeout(timer);
      await deps.disablePush().catch(() => undefined);
    },
  };
}
