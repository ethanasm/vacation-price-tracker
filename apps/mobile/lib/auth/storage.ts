/**
 * Persists the session in expo-secure-store. `SecureStoreLike` is injectable
 * so the round-trip is unit-tested without expo (node:test).
 */
import type { SessionData, SessionUser } from './contract';

export interface SecureStoreLike {
  getItemAsync: (key: string) => Promise<string | null>;
  setItemAsync: (key: string, value: string) => Promise<void>;
  deleteItemAsync: (key: string) => Promise<void>;
}

const ACCESS_KEY = 'vpt.auth.accessToken';
const REFRESH_KEY = 'vpt.auth.refreshToken';
const USER_KEY = 'vpt.auth.user';

export async function saveSession(store: SecureStoreLike, session: SessionData): Promise<void> {
  await Promise.all([
    store.setItemAsync(ACCESS_KEY, session.accessToken),
    store.setItemAsync(REFRESH_KEY, session.refreshToken),
    store.setItemAsync(USER_KEY, JSON.stringify(session.user)),
  ]);
}

export async function loadSession(store: SecureStoreLike): Promise<SessionData | null> {
  const [accessToken, refreshToken, userJson] = await Promise.all([
    store.getItemAsync(ACCESS_KEY),
    store.getItemAsync(REFRESH_KEY),
    store.getItemAsync(USER_KEY),
  ]);
  if (!accessToken || !refreshToken || !userJson) return null;
  let user: SessionUser;
  try {
    user = JSON.parse(userJson) as SessionUser;
  } catch {
    return null;
  }
  if (typeof user?.id !== 'string' || typeof user?.email !== 'string') return null;
  return { accessToken, refreshToken, user };
}

const works = (attempt: Promise<unknown>): Promise<boolean> => attempt.then(() => true, () => false);

/**
 * Erases one value. When it can't be deleted it is blanked, which loadSession ignores.
 * On Android that is only worth a try: there expo-secure-store reports a write as done
 * when it never reached the disk, and reads back its copy in memory.
 */
async function erase(store: SecureStoreLike, key: string, trustWrites: boolean): Promise<boolean> {
  if (await works(store.deleteItemAsync(key))) return true;
  if (await works(store.deleteItemAsync(key))) return true;
  const blanked = await works(store.setItemAsync(key, ''));
  if (!trustWrites) return false;
  // Nothing stored is as good as erased.
  return blanked || store.getItemAsync(key).then((value) => !value, () => false);
}

/** Erases the session. False when a part of it is, or may be, still on the phone. */
export async function clearSession(store: SecureStoreLike, trustWrites = true): Promise<boolean> {
  const erased = await Promise.all([ACCESS_KEY, REFRESH_KEY, USER_KEY].map((key) => erase(store, key, trustWrites)));
  return erased.every(Boolean);
}
