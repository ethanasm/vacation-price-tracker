import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NoAccountYet,
  createAccount,
  describeSignInError,
  exchangeAppleCodeForSession,
  exchangeGoogleIdTokenForSession,
  exchangeReviewSignIn,
  fetchSignInOptions,
  requestAppleCode,
  requestGoogleIdToken,
} from '../exchange';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const okBody = {
  access_token: 'access-jwt',
  refresh_token: 'refresh-jwt',
  user: { id: 'u1', email: 'a@b.com', email_notifications_enabled: true },
};

test('posts the Google id_token and returns the parsed session', async () => {
  let seenUrl = '';
  let seenBody = '';
  const session = await exchangeGoogleIdTokenForSession({
    idToken: 'google-id-token',
    apiUrl: 'https://api.test',
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenBody = String(init?.body);
      return jsonResponse(okBody);
    },
  });
  assert.equal(seenUrl, 'https://api.test/v1/auth/mobile-token');
  assert.deepEqual(JSON.parse(seenBody), { id_token: 'google-id-token', ask_new: true });
  assert.equal(session.accessToken, 'access-jwt');
  assert.equal(session.refreshToken, 'refresh-jwt');
  assert.equal(session.user.id, 'u1');
});

test('maps status codes to stable error messages', async () => {
  const cases: Array<[number, string]> = [
    [401, 'invalid_google_token'],
    [403, 'access_denied'],
    [429, 'rate_limited'],
    [500, 'server_error_500'],
  ];
  for (const [status, expected] of cases) {
    await assert.rejects(
      () =>
        exchangeGoogleIdTokenForSession({
          idToken: 'x',
          apiUrl: 'https://api.test',
          fetchImpl: async () => jsonResponse({ detail: 'no' }, status),
        }),
      (err: unknown) => err instanceof Error && err.message === expected,
      `status ${status} should map to ${expected}`,
    );
  }
});

test('a malformed success body throws invalid_response', async () => {
  await assert.rejects(
    () =>
      exchangeGoogleIdTokenForSession({
        idToken: 'x',
        apiUrl: 'https://api.test',
        fetchImpl: async () => jsonResponse({ access_token: 'only-this' }),
      }),
    (err: unknown) => err instanceof Error && err.message === 'invalid_response',
  );
});

test('a 403 whose problem detail is signups_full is its own error', async () => {
  await assert.rejects(
    () =>
      exchangeGoogleIdTokenForSession({
        idToken: 'x',
        apiUrl: 'https://api.test',
        fetchImpl: async () =>
          jsonResponse({ title: 'Forbidden', status: 403, detail: 'signups_full' }, 403),
      }),
    (err: unknown) => err instanceof Error && err.message === 'signups_full',
  );
});

test('a 403 whose problem detail is not_approved is its own error', async () => {
  await assert.rejects(
    () =>
      exchangeGoogleIdTokenForSession({
        idToken: 'x',
        apiUrl: 'https://api.test',
        fetchImpl: async () => jsonResponse({ title: 'Forbidden', status: 403, detail: 'not_approved' }, 403),
      }),
    (err: unknown) => err instanceof Error && err.message === 'not_approved',
  );
  assert.equal(
    describeSignInError(new Error('not_approved')),
    'This account is waiting for approval or has been turned off.',
  );
});

test('any other 403 stays access_denied, including an unreadable body', async () => {
  const bodies: Response[] = [
    jsonResponse({ title: 'Forbidden', status: 403, detail: 'access_denied' }, 403),
    new Response('not json', { status: 403 }),
    jsonResponse(null, 403),
  ];
  for (const res of bodies) {
    await assert.rejects(
      () => exchangeGoogleIdTokenForSession({ idToken: 'x', apiUrl: 'https://api.test', fetchImpl: async () => res }),
      (err: unknown) => err instanceof Error && err.message === 'access_denied',
    );
  }
});

test('describeSignInError has its own copy for full sign-ups and for an allowlist denial', () => {
  assert.equal(describeSignInError(new Error('signups_full')), 'Sign-ups are full right now. Try again later.');
  assert.equal(
    describeSignInError(new Error('access_denied')),
    'Access denied. Contact the admin to be added to the allowlist.',
  );
  assert.notEqual(describeSignInError(new Error('signups_full')), describeSignInError(new Error('access_denied')));
});

const api = { apiUrl: 'https://api.test/' };

test('Apple codes and answered questions go to their own endpoints', async () => {
  const seen: Array<[string, unknown]> = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    seen.push([String(url), JSON.parse(String(init?.body))]);
    return jsonResponse(okBody);
  };
  assert.equal((await exchangeAppleCodeForSession({ ...api, code: 'c', fetchImpl })).user.id, 'u1');
  assert.equal((await createAccount({ ...api, ticket: 't', fetchImpl })).user.id, 'u1');
  assert.deepEqual(seen, [
    ['https://api.test/v1/auth/apple/mobile-token', { code: 'c' }],
    ['https://api.test/v1/auth/new-account/mobile', { ticket: 't' }],
  ]);
  const refused: typeof fetch = async () => jsonResponse({}, 401);
  await assert.rejects(exchangeAppleCodeForSession({ ...api, code: 'c', fetchImpl: refused }), /apple_error/);
  await assert.rejects(createAccount({ ...api, ticket: 't', fetchImpl: refused }), /sign_in_expired/);
});

test('a sign-in no account uses is a question, not a failure', async () => {
  const problem = { type: 'https://x/problems/no-account-yet', ticket: 't', provider: 'apple', email: null };
  const ask = (body: unknown) =>
    exchangeAppleCodeForSession({ ...api, code: 'c', fetchImpl: async () => jsonResponse(body, 409) });
  await assert.rejects(ask(problem), (err: unknown) => {
    assert.ok(err instanceof NoAccountYet);
    assert.deepEqual([err.ticket, err.provider, err.email], ['t', 'apple', null]);
    return true;
  });
  await assert.rejects(ask({ ...problem, email: 'a@b.com' }), { email: 'a@b.com' });
  for (const broken of [{ ...problem, ticket: 1 }, { ...problem, provider: 'x' }, { type: 'other' }]) {
    await assert.rejects(ask(broken), /access_denied/);
  }
  await assert.rejects(
    exchangeAppleCodeForSession({
      ...api,
      code: 'c',
      fetchImpl: async () => jsonResponse({ detail: 'sign_in_in_use' }, 403),
    }),
    /sign_in_in_use/,
  );
});

test('Apple and the review sign-in are offered only when the server says so', async () => {
  const none = { apple: false, review: false };
  const ask = (fetchImpl: () => Promise<Response>) => fetchSignInOptions({ ...api, fetchImpl });
  assert.deepEqual(await ask(async () => jsonResponse({ apple: true, review: true })), { apple: true, review: true });
  // A server from before the review sign-in.
  assert.deepEqual(await ask(async () => jsonResponse({ apple: true })), { apple: true, review: false });
  assert.deepEqual(await ask(async () => jsonResponse({}, 404)), none);
  assert.deepEqual(await ask(async () => Promise.reject(new Error('x'))), none);
});

test('a refused review sign-in blames the username and password', async () => {
  const refused = exchangeReviewSignIn({
    ...api,
    username: 'u',
    password: 'p',
    fetchImpl: async () => jsonResponse({}, 401),
  });
  await assert.rejects(refused, (err: unknown) => {
    assert.equal(describeSignInError(err), "That username and password don't match.");
    return true;
  });
});

test("closing Apple's sheet is not an error", async () => {
  assert.equal(await requestAppleCode(async () => ({ authorizationCode: 'c' })), 'c');
  assert.equal(await requestAppleCode(async () => Promise.reject({ code: 'ERR_REQUEST_CANCELED' })), null);
  await assert.rejects(requestAppleCode(async () => Promise.reject(new Error('x'))), /apple_error/);
  await assert.rejects(requestAppleCode(async () => ({ authorizationCode: null })), /apple_error/);
});

test('the new sign-in errors have their own words', () => {
  for (const code of ['sign_in_in_use', 'sign_in_expired', 'apple_error']) {
    assert.doesNotMatch(describeSignInError(new Error(code)), /Google|check your connection/);
  }
  assert.match(describeSignInError(new Error('sign_in_in_use')), /the way you did the first time/);
});

test("waiting for Google's token ends, whatever happened to it", async () => {
  const page = (type: string) => async () => ({ type });
  const never = new Promise<unknown>(() => undefined);
  assert.equal(await requestGoogleIdToken(page('success'), Promise.resolve('id')), 'id');
  assert.equal(await requestGoogleIdToken(page('cancel'), never), null);
  assert.equal(await requestGoogleIdToken(page('dismiss'), never), null);
  await assert.rejects(requestGoogleIdToken(page('locked'), never), /oauth_error/);
  await assert.rejects(requestGoogleIdToken(page('success'), never, 5), /oauth_error/);
  await assert.rejects(requestGoogleIdToken(page('success'), Promise.resolve('')), /invalid_response/);
});
