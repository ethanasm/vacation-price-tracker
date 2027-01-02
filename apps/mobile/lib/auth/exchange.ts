/**
 * Pure sign-in calls: a Google ID token or an Apple code becomes a VPT session.
 * No Expo/RN imports so node:test can run it directly (mirrors showbook's
 * auth-helpers.ts split from auth.ts).
 */
import { isMobileTokenResponse, type SessionData } from './contract';

export interface SignInArgs {
  apiUrl: string;
  fetchImpl?: typeof fetch;
}

export function exchangeGoogleIdTokenForSession(args: SignInArgs & { idToken: string }): Promise<SessionData> {
  return requestSession(args, '/v1/auth/mobile-token', { id_token: args.idToken }, 'invalid_google_token');
}

export function exchangeAppleCodeForSession(args: SignInArgs & { code: string }): Promise<SessionData> {
  return requestSession(args, '/v1/auth/apple/mobile-token', { code: args.code }, 'apple_error');
}

/** App Review's username and password, from App Store Connect. The server refuses them unless it has this switched on. */
export function exchangeReviewSignIn(args: SignInArgs & { username: string; password: string }): Promise<SessionData> {
  const { username, password } = args;
  return requestSession(args, '/v1/auth/review', { username, password }, 'invalid_review_sign_in');
}

/** What this server offers besides Google. Without an answer no other button, and the new screen: the old one would only flash by. */
export interface SignInOptions {
  apple: boolean;
  /** App Review's username and password. */
  review: boolean;
  /** The redesigned sign-in screen. */
  journeysV2: boolean;
}

export async function fetchSignInOptions(args: SignInArgs): Promise<SignInOptions> {
  try {
    const res = await (args.fetchImpl ?? fetch)(endpointOf(args.apiUrl, '/v1/auth/options'));
    if (!res.ok) throw new Error(`options ${res.status}`);
    const body = (await res.json()) as Record<'apple' | 'review' | 'journeys_v2', unknown>;
    return { apple: body.apple === true, review: body.review === true, journeysV2: body.journeys_v2 === true };
  } catch {
    return { apple: false, review: false, journeysV2: true };
  }
}

const GOOGLE_TOKEN_TIMEOUT_MS = 20_000;

/**
 * The ID token from Google's page, or null when the person closes it. The token
 * comes separately (`token`), from an exchange expo-auth-session makes after the
 * page closes and says nothing about when it fails, so the wait has an end.
 */
export async function requestGoogleIdToken(
  openPage: () => Promise<{ type: string }>,
  token: Promise<unknown>,
  timeoutMs = GOOGLE_TOKEN_TIMEOUT_MS,
): Promise<string | null> {
  const { type } = await openPage();
  if (type === 'cancel' || type === 'dismiss') return null;
  if (type !== 'success') throw new Error('oauth_error');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('oauth_error')), timeoutMs);
  });
  const idToken = await Promise.race([token, late]).finally(() => clearTimeout(timer));
  if (typeof idToken !== 'string' || !idToken) throw new Error('invalid_response');
  return idToken;
}

/** The one-time code from Apple's sheet, or null when the person closes it. */
export async function requestAppleCode(
  openSheet: () => Promise<{ authorizationCode: string | null }>,
): Promise<string | null> {
  let code: string | null;
  try {
    code = (await openSheet()).authorizationCode;
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === 'ERR_REQUEST_CANCELED') return null;
    throw new Error('apple_error', { cause: err });
  }
  if (!code) throw new Error('apple_error');
  return code;
}

function endpointOf(apiUrl: string, path: string): string {
  return `${apiUrl.replace(/\/+$/, '')}${path}`;
}

async function requestSession(
  { apiUrl, fetchImpl = fetch }: SignInArgs,
  path: string,
  payload: Record<string, unknown>,
  unauthorized: string,
): Promise<SessionData> {
  let res: Response;
  try {
    res = await fetchImpl(endpointOf(apiUrl, path), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error('api_unreachable');
  }

  if (res.status === 401) throw new Error(unauthorized);
  if (res.status === 403) {
    // 403s are told apart by the problem detail: the sign-up seat cap
    // (`signups_full`), an account waiting for approval or turned off by an
    // admin (`not_approved`), an email whose account uses another sign-in
    // (`sign_in_in_use`), and the allowlist denial (`access_denied`, also the
    // fallback for any other body).
    const problem = (await res.json().catch(() => null)) as { detail?: unknown } | null;
    const detail = problem?.detail;
    const known = detail === 'signups_full' || detail === 'not_approved' || detail === 'sign_in_in_use';
    throw new Error(known ? detail : 'access_denied');
  }
  if (res.status === 429) throw new Error('rate_limited');
  if (!res.ok) throw new Error(`server_error_${res.status}`);

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error('invalid_response');
  }
  if (!isMobileTokenResponse(body)) throw new Error('invalid_response');

  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    user: body.user,
  };
}

/** Translate an exchange error into an end-user message (used by the provider). */
export function describeSignInError(err: unknown): string {
  if (err instanceof Error) {
    switch (err.message) {
      case 'invalid_google_token':
        return 'Google rejected the sign-in token. Check GOOGLE_OAUTH_MOBILE_AUDIENCES on the API.';
      case 'access_denied':
        return "This account isn't on the allowlist. If you already have an account, sign in the way you did the first time. Otherwise, reach out to the owner.";
      case 'signups_full':
        return 'Sign-ups are full right now. If you already have an account, sign in the way you did the first time. Otherwise, try again later.';
      case 'not_approved':
        return 'This account is waiting for approval or has been turned off.';
      case 'sign_in_in_use':
        return 'An account with this email address uses a different sign-in. Sign in the way you did the first time.';
      case 'invalid_review_sign_in':
        return "That username and password don't match.";
      case 'apple_error':
        return 'Apple sign-in failed. Please try again.';
      case 'rate_limited':
        return 'Too many sign-in attempts. Wait a minute and try again.';
      case 'invalid_response':
        return "The server's response wasn't what we expected. Try again.";
      case 'api_unreachable':
        return 'Price Tracker is not reachable. Check EXPO_PUBLIC_API_URL.';
      case 'oauth_dismissed':
        return 'Sign-in was cancelled.';
      case 'oauth_error':
        return 'Google sign-in failed. Please try again.';
      default:
        if (err.message.startsWith('server_error_')) {
          return "We couldn't reach Price Tracker. Please try again in a moment.";
        }
    }
  }
  return "We couldn't sign you in. Please check your connection and try again.";
}
