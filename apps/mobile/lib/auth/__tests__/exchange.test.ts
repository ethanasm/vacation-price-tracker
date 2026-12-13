import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeSignInError, exchangeGoogleIdTokenForSession } from '../exchange';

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
  assert.deepEqual(JSON.parse(seenBody), { id_token: 'google-id-token' });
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
