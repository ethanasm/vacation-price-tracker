import React from 'react';
import { Alert, Platform } from 'react-native';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as SecureStore from 'expo-secure-store';
import * as Google from 'expo-auth-session/providers/google';
import * as WebBrowser from 'expo-web-browser';
import { API_URL, describeGoogleOAuthMisconfiguration, GOOGLE_OAUTH_CLIENT_ID_ANDROID, GOOGLE_OAUTH_CLIENT_ID_IOS, GOOGLE_OAUTH_CLIENT_ID_WEB } from '@/lib/env';
import {
  NoAccountYet,
  createAccount as requestNewAccount,
  describeSignInError,
  exchangeAppleCodeForSession,
  exchangeGoogleIdTokenForSession,
  fetchAppleEnabled,
  joinAccount,
  requestAppleCode,
} from './exchange';
import { googleAndroidRedirectUri } from './google-redirect';
import { requestSessionRefresh } from './refresh';
import { buildE2ESession } from './e2e';
import { saveSession, loadSession, clearSession } from './storage';
import { logClientEvent } from '@/lib/telemetry';
import type { SessionData, SessionUser, SignInProvider } from './contract';

export type { SessionUser, SessionData, SignInProvider } from './contract';

WebBrowser.maybeCompleteAuthSession();

export interface AuthContextValue {
  user: SessionUser | null;
  token: string | null;
  /**
   * The current access token, readable the moment it changes. `token` only
   * updates on the next render, too late for the retry after a refresh.
   */
  getToken: () => string | null;
  isLoading: boolean;
  isSigningIn: boolean;
  error: string | null;
  /** Whether this phone and this server both offer Sign in with Apple. */
  appleAvailable: boolean;
  signIn: (provider?: SignInProvider) => Promise<void>;
  /** The sign-in that no account uses, while the person is asked about it. */
  asking: NoAccountYet | null;
  /** Answer it with a new account, or by signing in to an existing one with the other provider. */
  createAccount: () => Promise<void>;
  signInInstead: () => Promise<void>;
  dismissAsking: () => void;
  /** Google's ID token or Apple's one-time code, for connecting it in Settings. Null when closed. */
  getProof: (provider: SignInProvider) => Promise<string | null>;
  signOut: () => Promise<void>;
  refresh: () => Promise<boolean>;
}

const AuthContext = React.createContext<AuthContextValue>({
  user: null,
  token: null,
  getToken: () => null,
  isLoading: true,
  isSigningIn: false,
  error: null,
  appleAvailable: false,
  signIn: async () => undefined,
  asking: null,
  createAccount: async () => undefined,
  signInInstead: async () => undefined,
  dismissAsking: () => undefined,
  getProof: async () => null,
  signOut: async () => undefined,
  refresh: async () => false,
});

const PLACEHOLDER_CLIENT_ID = 'unconfigured.apps.googleusercontent.com';

/** What stops Google sign-in on this build, or null. */
function googleMisconfiguration(): string | null {
  const platform = Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'web';
  const problem = describeGoogleOAuthMisconfiguration(platform);
  if (problem) return problem;
  // A present-but-malformed Android client id would silently fall back to the
  // provider's underscore-scheme default, which Google always rejects.
  if (platform === 'android' && !googleAndroidRedirectUri(GOOGLE_OAUTH_CLIENT_ID_ANDROID)) {
    return 'EXPO_PUBLIC_GOOGLE_OAUTH_CLIENT_ID_ANDROID is not a usable Google OAuth client id.';
  }
  return null;
}

export function AuthProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [user, setUser] = React.useState<SessionUser | null>(null);
  const [token, setToken] = React.useState<string | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [isSigningIn, setIsSigningIn] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState<NoAccountYet | null>(null);
  const [appleAvailable, setAppleAvailable] = React.useState(false);

  // The session itself; `user` and `token` mirror it for rendering. A refresh
  // compares identity before and after its request, so one that outlasts a
  // sign-out can't bring the session back.
  const sessionRef = React.useRef<SessionData | null>(null);
  const setSession = React.useCallback((session: SessionData | null) => {
    sessionRef.current = session;
    setToken(session?.accessToken ?? null);
    setUser(session?.user ?? null);
  }, []);
  const getToken = React.useCallback(() => sessionRef.current?.accessToken ?? null, []);

  // Storage writes run one at a time, in the order the session changed.
  const storageRef = React.useRef<Promise<void>>(Promise.resolve());
  const store = React.useCallback((write: () => Promise<void>): Promise<void> => {
    const done = storageRef.current.then(write);
    storageRef.current = done.catch(() => undefined);
    return done;
  }, []);

  const [, response, promptAsync] = Google.useIdTokenAuthRequest({
    iosClientId: GOOGLE_OAUTH_CLIENT_ID_IOS ?? PLACEHOLDER_CLIENT_ID,
    androidClientId: GOOGLE_OAUTH_CLIENT_ID_ANDROID ?? PLACEHOLDER_CLIENT_ID,
    webClientId: GOOGLE_OAUTH_CLIENT_ID_WEB ?? PLACEHOLDER_CLIENT_ID,
    // Android cannot use the provider's default `<applicationId>:/oauthredirect`
    // redirect: the package name contains underscores, which are invalid in a
    // URI scheme, so Google rejects the request with 400 invalid_request. Use
    // the reversed-client-id redirect instead (scheme registered in the Android
    // manifest by app.config.ts). iOS keeps the default — its bundle id uses
    // hyphens and is a scheme Google accepts.
    redirectUri:
      Platform.OS === 'android'
        ? googleAndroidRedirectUri(GOOGLE_OAUTH_CLIENT_ID_ANDROID)
        : undefined,
  });

  // Restore cached session on mount.
  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const session = await loadSession(SecureStore);
        if (cancelled || !session) return;
        setSession(session);
      } catch {
        // stay signed out
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [setSession]);

  const persist = React.useCallback(async (session: SessionData) => {
    // Best-effort, matching the refresh path below: a storage failure (e.g.
    // SecureStore is unavailable on the web e2e harness) must not fail
    // sign-in — the session just won't survive an app restart.
    await store(() => saveSession(SecureStore, session)).catch(() => {
      logClientEvent('auth.persist_failed', {
        message: 'Session could not be persisted to secure storage',
        level: 'warn',
      });
    });
    setSession(session);
  }, [setSession, store]);

  // Android has no Apple sheet, and an install from before this version has no
  // native module: isAvailableAsync answers false for both.
  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      const onPhone = await AppleAuthentication.isAvailableAsync().catch(() => false);
      const available = onPhone && (await fetchAppleEnabled({ apiUrl: API_URL }));
      if (!cancelled) setAppleAvailable(available);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Native: the id_token only appears on `response` after the hook's internal
  // code exchange, so whoever opened Google's page waits for it here rather
  // than on promptAsync's return value.
  const googleWaiting = React.useRef<((idToken: unknown) => void) | null>(null);
  React.useEffect(() => {
    if (response?.type !== 'success') return;
    googleWaiting.current?.(response.params?.id_token);
    googleWaiting.current = null;
  }, [response]);

  const getGoogleIdToken = React.useCallback(async (): Promise<string | null> => {
    const token = new Promise<unknown>((resolve) => {
      googleWaiting.current = resolve;
    });
    const result = await promptAsync();
    if (result?.type === 'cancel' || result?.type === 'dismiss') return null;
    if (result?.type === 'error') throw new Error('oauth_error');
    const idToken = await token;
    if (typeof idToken !== 'string' || !idToken) throw new Error('invalid_response');
    return idToken;
  }, [promptAsync]);

  const getProof = React.useCallback(
    async (provider: SignInProvider): Promise<string | null> => {
      if (provider === 'google') return getGoogleIdToken();
      return requestAppleCode(() =>
        AppleAuthentication.signInAsync({ requestedScopes: [AppleAuthentication.AppleAuthenticationScope.EMAIL] }),
      );
    },
    [getGoogleIdToken],
  );

  /** Runs one attempt: null means the person closed the sheet, and an unknown sign-in is asked about. */
  const attempt = React.useCallback(
    async (open: () => Promise<SessionData | null>) => {
      setError(null);
      setIsSigningIn(true);
      try {
        const session = await open();
        if (!session) return;
        await persist(session);
        setAsking(null);
      } catch (err) {
        if (err instanceof NoAccountYet) {
          setAsking(err);
          return;
        }
        // The question can't be answered any more: back to the buttons.
        if (err instanceof Error && err.message === 'sign_in_expired') setAsking(null);
        setError(describeSignInError(err));
      } finally {
        setIsSigningIn(false);
      }
    },
    [persist],
  );

  const openSession = React.useCallback(
    async (provider: SignInProvider): Promise<SessionData | null> => {
      const proof = await getProof(provider);
      if (!proof) return null;
      return provider === 'google'
        ? exchangeGoogleIdTokenForSession({ idToken: proof, apiUrl: API_URL })
        : exchangeAppleCodeForSession({ code: proof, apiUrl: API_URL });
    },
    [getProof],
  );

  const signIn = React.useCallback(
    async (provider: SignInProvider = 'google') => {
      setError(null);
      // Maestro e2e bypass: the e2e build inlines a pre-baked VPT session, so the
      // sign-in tap loads it directly instead of running real Google OAuth (which
      // can't complete on the headless CI emulator). Dead code in store builds —
      // EXPO_PUBLIC_E2E_MODE is unset there. The literal process.env reads let
      // Metro inline the values at bundle time.
      const e2eSession = buildE2ESession({
        mode: process.env.EXPO_PUBLIC_E2E_MODE,
        token: process.env.EXPO_PUBLIC_E2E_TEST_TOKEN,
        userJson: process.env.EXPO_PUBLIC_E2E_TEST_USER_JSON,
      });
      if (e2eSession) {
        await attempt(async () => e2eSession);
        return;
      }
      const configError = provider === 'google' ? googleMisconfiguration() : null;
      if (configError) {
        setError(`Sign-in is not configured: ${configError}`);
        return;
      }
      await attempt(() => openSession(provider));
    },
    [attempt, openSession],
  );

  const createAccount = React.useCallback(async () => {
    if (!asking) return;
    await attempt(() => requestNewAccount({ ticket: asking.ticket, apiUrl: API_URL }));
  }, [asking, attempt]);

  const signInInstead = React.useCallback(async () => {
    if (!asking) return;
    await attempt(async () => {
      const session = await openSession(asking.provider === 'google' ? 'apple' : 'google');
      if (!session) return null;
      const name = asking.provider === 'google' ? 'Google' : 'Apple';
      const { ticket, provider } = asking;
      const joined = await joinAccount({ ticket, provider, accessToken: session.accessToken, apiUrl: API_URL });
      if (joined) Alert.alert(`${name} connected`, 'Either sign-in now opens this account.');
      else Alert.alert(`${name} was not connected`, 'You are signed in. You can connect it in Settings.');
      return session;
    });
  }, [asking, attempt, openSession]);

  const dismissAsking = React.useCallback(() => {
    setAsking(null);
    setError(null);
  }, []);

  const signOut = React.useCallback(async () => {
    setSession(null);
    setError(null);
    await store(() => clearSession(SecureStore)).catch(() => undefined);
  }, [setSession, store]);

  // Refresh wired into the api client (Task 4). POSTs the refresh token in the
  // JSON body ({ refresh_token }); the endpoint (P5 /v1/auth/refresh) detects
  // mobile-mode by the body's presence and returns a fresh pair in the body.
  const refresh = React.useCallback(async (): Promise<boolean> => {
    const current = sessionRef.current;
    if (!current) return false;
    const result = await requestSessionRefresh({ apiUrl: API_URL, refreshToken: current.refreshToken });
    // Signed out, or signed in as someone else, while the request was out.
    if (sessionRef.current !== current) return false;
    if (!result.ok) {
      if (result.sessionExpired) {
        // The server definitively rejected this session — retrying can never
        // succeed. Sign out so the auth gate routes to the sign-in screen
        // instead of stranding the user on a "check your connection" error.
        await signOut();
      }
      return false;
    }
    const next = { accessToken: result.accessToken, refreshToken: result.refreshToken, user: current.user };
    setSession(next);
    await store(() => saveSession(SecureStore, next)).catch(() => undefined);
    return true;
  }, [setSession, signOut, store]);

  const value = React.useMemo<AuthContextValue>(
    () => ({
      user,
      token,
      getToken,
      isLoading,
      isSigningIn,
      error,
      appleAvailable,
      signIn,
      asking,
      createAccount,
      signInInstead,
      dismissAsking,
      getProof,
      signOut,
      refresh,
    }),
    [
      user,
      token,
      getToken,
      isLoading,
      isSigningIn,
      error,
      appleAvailable,
      signIn,
      asking,
      createAccount,
      signInInstead,
      dismissAsking,
      getProof,
      signOut,
      refresh,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  return React.useContext(AuthContext);
}
