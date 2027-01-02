import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createApiClient } from '../client';
import { ApiError, AuthError, NetworkError, isProblem } from '../errors';
import { configureTelemetry } from '../../telemetry';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// The client reports failed ops through lib/telemetry; stub its transport so
// error-path tests never touch the network, and capture what was reported.
const reportedEvents: { event: string; level: string; context?: Record<string, unknown> }[] = [];
beforeEach(() => {
  reportedEvents.length = 0;
  configureTelemetry({
    fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      reportedEvents.push(JSON.parse(String(init?.body)));
      return new Response('{"ok":true}');
    }) as typeof fetch,
  });
});

test('listTrips unwraps the {data} envelope and attaches the bearer token', async () => {
  let seenAuth: string | null = null;
  let seenUrl = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt-123',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenAuth = new Headers(init?.headers).get('authorization');
      return jsonResponse({ data: [{ id: 't1', name: 'Maui' }], meta: { total: 1 } });
    },
  });
  const trips = await client.listTrips();
  assert.equal(seenUrl, 'https://api.test/v1/trips?page=1&limit=20');
  assert.equal(seenAuth, 'Bearer jwt-123');
  assert.equal(trips.length, 1);
  assert.equal(trips[0].id, 't1');
});

test('a 401 triggers refresh then a single retry of the original request', async () => {
  const calls: number[] = [];
  let refreshed = false;
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => (refreshed ? 'jwt-new' : 'jwt-old'),
    refresh: async () => {
      refreshed = true;
      return true;
    },
    fetchImpl: async (_url, init) => {
      const auth = new Headers(init?.headers).get('authorization');
      calls.push(1);
      if (auth === 'Bearer jwt-old') return jsonResponse({ detail: 'expired' }, 401);
      return jsonResponse({ data: [], meta: { total: 0 } });
    },
  });
  const trips = await client.listTrips();
  assert.equal(calls.length, 2); // original 401 + retry
  assert.deepEqual(trips, []);
});

test('a 401 with a failing refresh throws AuthError', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt-old',
    refresh: async () => false,
    fetchImpl: async () => jsonResponse({ detail: 'expired' }, 401),
  });
  await assert.rejects(() => client.listTrips(), (err: unknown) => err instanceof AuthError);
});

test('a non-401 error surfaces as ApiError carrying status + detail', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () => jsonResponse({ detail: 'Trip not found', title: 'Not found' }, 404),
  });
  await assert.rejects(
    () => client.getTrip('missing'),
    (err: unknown) => err instanceof ApiError && (err as ApiError).status === 404,
  );
});

test('failed requests report telemetry: 4xx at warn, 5xx at error, network as network_error', async () => {
  const failing = (status: number) =>
    createApiClient({
      baseUrl: 'https://api.test',
      getToken: () => 'jwt',
      refresh: async () => true,
      fetchImpl: async () => jsonResponse({ title: 'nope' }, status),
    });

  await assert.rejects(() => failing(404).getTrip('t1'));
  assert.equal(reportedEvents.at(-1)?.event, 'api.request.failed');
  assert.equal(reportedEvents.at(-1)?.level, 'warn');
  assert.equal(reportedEvents.at(-1)?.context?.status, 404);

  await assert.rejects(() => failing(503).listTrips());
  assert.equal(reportedEvents.at(-1)?.event, 'api.request.failed');
  assert.equal(reportedEvents.at(-1)?.level, 'error');

  const offline = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () => {
      throw new TypeError('Network request failed');
    },
  });
  await assert.rejects(() => offline.listTrips(), NetworkError);
  assert.equal(reportedEvents.at(-1)?.event, 'api.network_error');
});

test('an expired session (401 + failed refresh) reports api.auth_expired at warn', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt-old',
    refresh: async () => false,
    fetchImpl: async () => jsonResponse({ detail: 'expired' }, 401),
  });
  await assert.rejects(() => client.listTrips(), AuthError);
  assert.equal(reportedEvents.at(-1)?.event, 'api.auth_expired');
  assert.equal(reportedEvents.at(-1)?.level, 'warn');
});

test('createTrip sends the X-Idempotency-Key header and POST body', async () => {
  let seenKey: string | null = null;
  let seenMethod = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (_url, init) => {
      seenKey = new Headers(init?.headers).get('x-idempotency-key');
      seenMethod = init?.method ?? 'GET';
      return jsonResponse({ data: { id: 'new-trip', name: 'Tokyo' } }, 201);
    },
  });
  const trip = await client.createTrip(
    { name: 'Tokyo' } as never,
    'idem-key-abc',
  );
  assert.equal(seenMethod, 'POST');
  assert.equal(seenKey, 'idem-key-abc');
  assert.equal((trip as { id: string }).id, 'new-trip');
});

test('updateTrip PATCHes the trip and unwraps the envelope', async () => {
  let seenUrl = '';
  let seenMethod = '';
  let seenBody = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenMethod = init?.method ?? 'GET';
      seenBody = String(init?.body);
      return jsonResponse({ data: { id: 't1', name: 'Maui (September)' } });
    },
  });
  const trip = await client.updateTrip('t1', { name: 'Maui (September)' });
  assert.equal(seenUrl, 'https://api.test/v1/trips/t1');
  assert.equal(seenMethod, 'PATCH');
  assert.deepEqual(JSON.parse(seenBody), { name: 'Maui (September)' });
  assert.equal(trip.name, 'Maui (September)');
});

test('updateTripStatus PATCHes {status} to the status endpoint', async () => {
  let seenUrl = '';
  let seenBody = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenBody = String(init?.body);
      return jsonResponse({ data: { id: 't1', status: 'paused' } });
    },
  });
  assert.equal(await client.updateTripStatus('t1', 'paused'), false);
  assert.equal(seenUrl, 'https://api.test/v1/trips/t1/status');
  assert.deepEqual(JSON.parse(seenBody), { status: 'paused' });
});

test('deleteTrip issues DELETE and tolerates a 204 empty body', async () => {
  let seenUrl = '';
  let seenMethod = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenMethod = init?.method ?? 'GET';
      return new Response(null, { status: 204 });
    },
  });
  await client.deleteTrip('t1');
  assert.equal(seenUrl, 'https://api.test/v1/trips/t1');
  assert.equal(seenMethod, 'DELETE');
});

test('deleteTrip surfaces failures as ApiError with telemetry', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () => jsonResponse({ title: 'Not found', detail: 'Trip not found' }, 404),
  });
  await assert.rejects(
    () => client.deleteTrip('missing'),
    (err: unknown) => err instanceof ApiError && (err as ApiError).status === 404,
  );
  assert.equal(reportedEvents.at(-1)?.event, 'api.request.failed');
});

test('deleteAccount issues DELETE /v1/users/me with the bearer token', async () => {
  let seenUrl = '';
  let seenMethod = '';
  let seenAuth: string | null = null;
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenMethod = init?.method ?? 'GET';
      seenAuth = new Headers(init?.headers).get('authorization');
      return new Response(null, { status: 204 });
    },
  });
  await client.deleteAccount();
  assert.equal(seenUrl, 'https://api.test/v1/users/me');
  assert.equal(seenMethod, 'DELETE');
  assert.equal(seenAuth, 'Bearer jwt');
});

test('deleteAccount surfaces failures as ApiError so the caller keeps the session', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () => jsonResponse({ title: 'Server error', detail: 'boom' }, 500),
  });
  await assert.rejects(
    () => client.deleteAccount(),
    (err: unknown) => err instanceof ApiError && (err as ApiError).status === 500,
  );
});

test('getTrip requests the full 100-snapshot history window (parity with web)', async () => {
  let seenUrl = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url) => {
      seenUrl = String(url);
      return jsonResponse({ data: { id: 't1' }, meta: null });
    },
  });
  await client.getTrip('t1');
  assert.equal(seenUrl, 'https://api.test/v1/trips/t1?page=1&limit=100');
});

test('refreshTrip POSTs and returns the refresh group id', async () => {
  let seenUrl = '';
  let seenMethod = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenMethod = init?.method ?? 'GET';
      return jsonResponse({ data: { refresh_group_id: 'rg-1' } });
    },
  });
  const started = await client.refreshTrip('t1');
  assert.equal(seenUrl, 'https://api.test/v1/trips/t1/refresh');
  assert.equal(seenMethod, 'POST');
  assert.equal(started.refresh_group_id, 'rg-1');
});

test('getRefreshStatus queries by refresh_group_id', async () => {
  let seenUrl = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url) => {
      seenUrl = String(url);
      return jsonResponse({
        data: { refresh_group_id: 'rg-1', status: 'completed', total: 1, completed: 1, failed: 0, in_progress: 0 },
      });
    },
  });
  const status = await client.getRefreshStatus('rg-1');
  assert.equal(seenUrl, 'https://api.test/v1/trips/refresh-status?refresh_group_id=rg-1');
  assert.equal(status.status, 'completed');
});

test('a transport failure surfaces as NetworkError, not AuthError', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () => {
      throw new TypeError('Network request failed');
    },
  });
  await assert.rejects(
    () => client.listTrips(),
    (err: unknown) => err instanceof NetworkError && !(err instanceof AuthError),
  );
});

test('getMe GETs /v1/auth/me and returns the unenveloped user', async () => {
  let seenUrl = '';
  let seenMethod = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenMethod = init?.method ?? '';
      return jsonResponse({
        id: 'u1',
        email: 'a@b.c',
        email_notifications_enabled: true,
        is_admin: true,
      });
    },
  });
  const me = await client.getMe();
  assert.equal(seenUrl, 'https://api.test/v1/auth/me');
  assert.equal(seenMethod, 'GET');
  assert.equal(me.id, 'u1');
  assert.equal(me.is_admin, true);
});

test('updatePreferences PATCHes only the provided fields', async () => {
  let seenMethod = '';
  let seenBody = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      assert.equal(String(url), 'https://api.test/v1/users/preferences');
      seenMethod = init?.method ?? 'GET';
      seenBody = String(init?.body);
      return jsonResponse({
        id: 'u1',
        email: 'a@b.c',
        email_notifications_enabled: false,
        push_notifications_enabled: true,
      });
    },
  });
  const updated = await client.updatePreferences({ email_notifications_enabled: false });
  assert.equal(seenMethod, 'PATCH');
  assert.deepEqual(JSON.parse(seenBody), { email_notifications_enabled: false });
  assert.equal(updated.email_notifications_enabled, false);
});

test('listFeatureFlags GETs /v1/feature-flags and returns the flags array', async () => {
  let seenMethod = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      assert.equal(String(url), 'https://api.test/v1/feature-flags');
      seenMethod = init?.method ?? '';
      return jsonResponse({
        flags: [{ name: 'kiwi_flights', description: 'Kiwi provider', enabled: true }],
      });
    },
  });
  const flags = await client.listFeatureFlags();
  assert.equal(seenMethod, 'GET');
  assert.equal(flags.length, 1);
  assert.equal(flags[0].name, 'kiwi_flights');
});

test('setFeatureFlag PATCHes the encoded flag name with the enabled body', async () => {
  let seenUrl = '';
  let seenBody = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenBody = String(init?.body);
      return jsonResponse({ name: 'beta optimizer', description: 'Beta', enabled: true });
    },
  });
  const flag = await client.setFeatureFlag('beta optimizer', true);
  assert.equal(seenUrl, 'https://api.test/v1/feature-flags/beta%20optimizer');
  assert.deepEqual(JSON.parse(seenBody), { enabled: true });
  assert.equal(flag.enabled, true);
});

test('concurrent 401s coalesce into a single refresh (single-flight)', async () => {
  let refreshCalls = 0;
  let refreshed = false;
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => (refreshed ? 'jwt-new' : 'jwt-old'),
    refresh: async () => {
      refreshCalls += 1;
      // Simulate async rotation so both in-flight requests overlap on it.
      await new Promise((r) => setTimeout(r, 5));
      refreshed = true;
      return true;
    },
    fetchImpl: async (_url, init) => {
      const auth = new Headers(init?.headers).get('authorization');
      if (auth === 'Bearer jwt-old') return jsonResponse({ detail: 'expired' }, 401);
      return jsonResponse({ data: [], meta: { total: 0 } });
    },
  });
  // Fire two requests at once; both get 401 and must share ONE refresh.
  await Promise.all([client.listTrips(), client.getTrip('t1')]);
  assert.equal(refreshCalls, 1);
});

test('refreshTrip POSTs to /v1/trips/{id}/refresh and unwraps the envelope', async () => {
  let seenUrl = '';
  let seenMethod = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenMethod = init?.method ?? '';
      return jsonResponse({ data: { refresh_group_id: 'rg-42' }, meta: null });
    },
  });
  const started = await client.refreshTrip('trip 1');
  assert.equal(seenUrl, 'https://api.test/v1/trips/trip%201/refresh');
  assert.equal(seenMethod, 'POST');
  assert.equal(started.refresh_group_id, 'rg-42');
});

test('getRefreshStatus GETs refresh-status with the group id and unwraps the envelope', async () => {
  let seenUrl = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url) => {
      seenUrl = String(url);
      return jsonResponse({
        data: {
          refresh_group_id: 'rg-42',
          status: 'completed',
          total: 1,
          completed: 1,
          failed: 0,
          in_progress: 0,
          error: null,
        },
        meta: null,
      });
    },
  });
  const status = await client.getRefreshStatus('rg-42');
  assert.equal(seenUrl, 'https://api.test/v1/trips/refresh-status?refresh_group_id=rg-42');
  assert.equal(status.status, 'completed');
});

test('excludeOffer POSTs {kind, offer_key} to the trip and unwraps the exclusion', async () => {
  let seenUrl = '';
  let seenMethod = '';
  let seenBody = '';
  let seenType: string | null = null;
  const exclusion = {
    id: 'x1',
    kind: 'hotel',
    offer_key: 'h1:the grand',
    label: 'The Grand',
    created_at: '2026-12-10T12:00:00Z',
  };
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenMethod = init?.method ?? 'GET';
      seenBody = String(init?.body);
      seenType = new Headers(init?.headers).get('content-type');
      return jsonResponse({ data: exclusion, meta: null }, 201);
    },
  });
  const result = await client.excludeOffer('t 1', 'hotel', 'h1:the grand');
  assert.equal(seenUrl, 'https://api.test/v1/trips/t%201/excluded-offers');
  assert.equal(seenMethod, 'POST');
  assert.equal(seenType, 'application/json');
  assert.deepEqual(JSON.parse(seenBody), { kind: 'hotel', offer_key: 'h1:the grand' });
  assert.deepEqual(result, exclusion);
});

test('excludeOffer surfaces a 422 as ApiError carrying the server detail', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () =>
      jsonResponse({ title: 'Unprocessable', detail: 'This trip already has 200 removed options' }, 422),
  });
  await assert.rejects(
    () => client.excludeOffer('t1', 'flight', 'f1:x'),
    (err: unknown) =>
      err instanceof ApiError && err.status === 422 && err.detail === 'This trip already has 200 removed options',
  );
});

test('restoreOffer DELETEs the exclusion and tolerates a 204 empty body', async () => {
  let seenUrl = '';
  let seenMethod = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenMethod = init?.method ?? 'GET';
      return new Response(null, { status: 204 });
    },
  });
  await client.restoreOffer('t1', 'x/1');
  assert.equal(seenUrl, 'https://api.test/v1/trips/t1/excluded-offers/x%2F1');
  assert.equal(seenMethod, 'DELETE');
});

test('restoreOffer passes a 404 through with the server detail, not a "trip not found" guess', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () => jsonResponse({ title: 'Not Found', detail: 'Removed option not found' }, 404),
  });
  await assert.rejects(
    () => client.restoreOffer('t1', 'x1'),
    (err: unknown) => err instanceof ApiError && err.status === 404 && err.detail === 'Removed option not found',
  );
});

test('bookingOptions asks for one side and unwraps the sellers', async () => {
  let seen: [string, unknown] | null = null;
  const found = { kind: 'hotel', checked_at: '2026-12-10T12:00:00Z', travelers: 2, tickets: [] };
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seen = [String(url), JSON.parse(String(init?.body))];
      return jsonResponse({ data: found });
    },
  });
  assert.deepEqual(await client.bookingOptions('t 1', 'hotel'), found);
  assert.deepEqual(seen, ['https://api.test/v1/trips/t%201/booking-options', { kind: 'hotel' }]);
});

test('markBought POSTs the purchase to the trip and unwraps it', async () => {
  let seenUrl = '';
  let seenMethod = '';
  let seenBody = '';
  let seenType: string | null = null;
  const purchase = {
    id: 'p1',
    kind: 'flight',
    price: '512.00',
    purchased_on: '2026-12-09',
    label: 'UA670 / UA702',
    offer_key: 'f1:x',
    created_at: '2026-12-10T12:00:00Z',
  };
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenMethod = init?.method ?? 'GET';
      seenBody = String(init?.body);
      seenType = new Headers(init?.headers).get('content-type');
      return jsonResponse({ data: purchase, meta: null }, 201);
    },
  });
  const body = {
    kind: 'flight' as const,
    price: '512.00',
    purchased_on: '2026-12-09',
    label: 'UA670 / UA702',
    offer_key: 'f1:x',
  };
  const result = await client.markBought('t 1', body);
  assert.equal(seenUrl, 'https://api.test/v1/trips/t%201/purchases');
  assert.equal(seenMethod, 'POST');
  assert.equal(seenType, 'application/json');
  assert.deepEqual(JSON.parse(seenBody), body);
  assert.deepEqual(result, purchase);
});

test('markBought surfaces a 409 as ApiError carrying the server detail', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () => jsonResponse({ title: 'Conflict', detail: 'Flights are already bought' }, 409),
  });
  await assert.rejects(
    () =>
      client.markBought('t1', { kind: 'flight', price: '1.00', purchased_on: '2026-12-09', label: 'x' }),
    (err: unknown) => err instanceof ApiError && err.status === 409 && err.detail === 'Flights are already bought',
  );
});

test('an ApiError carries the problem type, so a caller can tell 409s apart', async () => {
  const type = 'https://vacation-price-tracker.dev/problems/side-bought';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () => jsonResponse({ title: 'Conflict', detail: 'That side is bought', type }, 409),
  });
  await assert.rejects(
    () => client.markBought('t1', { kind: 'flight', price: '1.00', purchased_on: '2026-12-09', label: 'x' }),
    (err: unknown) => err instanceof ApiError && err.type === type && isProblem(err, 'side-bought'),
  );
});

test('isProblem matches an ApiError by its problem type slug', () => {
  const type = (slug: string) => `https://vacation-price-tracker.dev/problems/${slug}`;
  assert.equal(isProblem(new ApiError(409, 'Conflict', 'x', type('side-bought')), 'side-bought'), true);
  assert.equal(isProblem(new ApiError(409, 'Conflict', 'x', type('duplicate-trip-name')), 'side-bought'), false);
  // A slug that only ends the same way is not a match.
  assert.equal(isProblem(new ApiError(409, 'Conflict', 'x', type('not-side-bought')), 'side-bought'), false);
  assert.equal(isProblem(new ApiError(409, 'Conflict'), 'side-bought'), false);
  assert.equal(isProblem(new NetworkError(), 'side-bought'), false);
  assert.equal(isProblem(undefined, 'side-bought'), false);
});

test('undoPurchase DELETEs the purchase and tolerates a 204 empty body', async () => {
  let seenUrl = '';
  let seenMethod = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenMethod = init?.method ?? 'GET';
      return new Response(null, { status: 204 });
    },
  });
  await client.undoPurchase('t1', 'p/1');
  assert.equal(seenUrl, 'https://api.test/v1/trips/t1/purchases/p%2F1');
  assert.equal(seenMethod, 'DELETE');
});

test('undoPurchase passes a 404 through as ApiError', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () => jsonResponse({ title: 'Not Found', detail: 'Purchase not found' }, 404),
  });
  await assert.rejects(
    () => client.undoPurchase('t1', 'p1'),
    (err: unknown) => err instanceof ApiError && err.status === 404 && err.detail === 'Purchase not found',
  );
});

test('a cancellation deadline is PUT, and DELETEd by its revision', async () => {
  const seen: [string, string, unknown][] = [];
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seen.push([init?.method ?? 'GET', String(url), init?.body ? JSON.parse(String(init.body)) : null]);
      return init?.method === 'PUT' ? jsonResponse({ data: {} }) : new Response(null, { status: 204 });
    },
  });
  const body = { date: '2027-09-18', time: '18:00', time_zone: 'Europe/Berlin', remind: true, revision: null };
  await client.saveCancellation('t1', 'p/1', body);
  await client.removeCancellation('t1', 'p/1', 'r 1');
  const path = 'https://api.test/v1/trips/t1/purchases/p%2F1/cancellation';
  assert.deepEqual(seen, [
    ['PUT', path, body],
    ['DELETE', `${path}?revision=r%201`, null],
  ]);
});

test('getInsights GETs /v1/insights with the bearer token and unwraps the envelope', async () => {
  let seenUrl = '';
  let seenMethod = '';
  let seenAuth: string | null = null;
  const insights = { trips: [{ trip_id: 't1', headline: 'Cheapest now $600' }], generated_at: '2026-12-11T08:00:00Z' };
  const client = createApiClient({
    baseUrl: 'https://api.test/',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenMethod = init?.method ?? 'GET';
      seenAuth = new Headers(init?.headers).get('authorization');
      return jsonResponse({ data: insights, meta: null });
    },
  });
  assert.deepEqual(await client.getInsights(), insights);
  assert.equal(seenUrl, 'https://api.test/v1/insights');
  assert.equal(seenMethod, 'GET');
  assert.equal(seenAuth, 'Bearer jwt');
});

test('getInsightsSummary GETs /v1/insights/summary and unwraps the envelope', async () => {
  let seenUrl = '';
  const summary = { text: 'Good prices now: Maui flights.', source: 'fallback', generated_at: '2026-12-11T08:00:00Z' };
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url) => {
      seenUrl = String(url);
      return jsonResponse({ data: summary, meta: null });
    },
  });
  assert.deepEqual(await client.getInsightsSummary(), summary);
  assert.equal(seenUrl, 'https://api.test/v1/insights/summary');
});

test('the insights calls surface failures as ApiError with the status', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () => jsonResponse({ title: 'Service Unavailable' }, 503),
  });
  await assert.rejects(() => client.getInsights(), (err: unknown) => err instanceof ApiError && err.status === 503);
  await assert.rejects(
    () => client.getInsightsSummary(),
    (err: unknown) => err instanceof ApiError && err.status === 503,
  );
  assert.ok(reportedEvents.some((e) => e.event === 'api.request.failed' && e.context?.path === '/v1/insights'));
});

test('getFeatures GETs /v1/features and returns the body', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      assert.equal(String(url), 'https://api.test/v1/features');
      assert.equal(init?.method, 'GET');
      return jsonResponse({ multi_city_trips: true });
    },
  });
  assert.deepEqual(await client.getFeatures(), { multi_city_trips: true });
});

test('pickHotel PUTs the hotel key, or null, and unwraps trip detail', async () => {
  const seen: { url: string; method: string; body: unknown }[] = [];
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), method: init?.method ?? '', body: JSON.parse(String(init?.body)) });
      return jsonResponse({ data: { trip: { id: 't1' }, price_history: [] } });
    },
  });
  assert.equal((await client.pickHotel('t1', 'h1:kama')).trip.id, 't1');
  await client.pickHotel('t1', null);
  assert.deepEqual(seen, [
    { url: 'https://api.test/v1/trips/t1/hotel-pick', method: 'PUT', body: { key: 'h1:kama' } },
    { url: 'https://api.test/v1/trips/t1/hotel-pick', method: 'PUT', body: { key: null } },
  ]);
});

test('the flights compared on the chart are listed, added, removed and tracked', async () => {
  const seen: [string, string, unknown][] = [];
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      seen.push([init?.method ?? '', String(url).replace('https://api.test/v1/trips/t%201/compared-flights', ''), body]);
      const data = String(url).includes('/options') ? { legs: [], options: [] } : { trip: { id: 't 1' }, price_history: [] };
      return jsonResponse({ data });
    },
  });
  const flights = [{ leg_id: 'l1', key: 'k' }];
  assert.deepEqual(await client.comparedOptions('t 1', {}), { legs: [], options: [] });
  await client.comparedOptions('t 1', { l1: '2027-05-04:UA837', l2: 'b' });
  assert.equal((await client.addCompared('t 1', flights)).trip.id, 't 1');
  await client.removeCompared('t 1', 's1');
  await client.trackCompared('t 1', 's1');
  assert.deepEqual(seen, [
    ['GET', '/options', undefined],
    ['GET', '/options?flight=l1%7C2027-05-04%3AUA837&flight=l2%7Cb', undefined],
    ['POST', '', { flights }],
    ['DELETE', '/s1', undefined],
    ['POST', '/s1/track', undefined],
  ]);
});

test('pickFlight and setLegGrouping PATCH the leg and unwrap trip detail', async () => {
  const seen: { url: string; method: string; body: unknown }[] = [];
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), method: init?.method ?? '', body: JSON.parse(String(init?.body)) });
      return jsonResponse({ data: { trip: { id: 't 1' }, price_history: [] } });
    },
  });
  const picked = await client.pickFlight('t 1', 'leg-0', '2027-05-04:UA837');
  await client.pickFlight('t 1', 'leg-0', null);
  await client.setLegGrouping('t 1', 'leg-1', true);
  assert.equal(picked.trip.id, 't 1');
  assert.deepEqual(seen, [
    { url: 'https://api.test/v1/trips/t%201/legs/leg-0/pick', method: 'PATCH', body: { key: '2027-05-04:UA837' } },
    { url: 'https://api.test/v1/trips/t%201/legs/leg-0/pick', method: 'PATCH', body: { key: null } },
    { url: 'https://api.test/v1/trips/t%201/legs/leg-1/grouping', method: 'PATCH', body: { separate: true } },
  ]);
});

const PROBLEMS = 'https://vacation-price-tracker.dev/problems';

const ACCESS_USER = {
  id: 'u2',
  email: 'new@example.com',
  approved: true,
  admitted: true,
  exempt: false,
  is_admin: false,
  created_at: '2026-12-01T00:00:00Z',
  spent_today_usd: 0.12,
  hit_cap_today: false,
};

test('listUserAccess GETs /v1/user-access and returns the response as is', async () => {
  let seenUrl = '';
  let seenMethod = '';
  const payload = {
    users: [ACCESS_USER],
    cap_usd: 0.5,
    max_users: 10,
    seats_used: 1,
    signup_requires_approval: true,
    spent_today_usd: null,
  };
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenMethod = init?.method ?? '';
      return jsonResponse(payload);
    },
  });
  assert.deepEqual(await client.listUserAccess(), payload);
  assert.equal(seenUrl, 'https://api.test/v1/user-access');
  assert.equal(seenMethod, 'GET');
});

test('setUserApproved PATCHes the encoded user id with the approved body', async () => {
  let seenUrl = '';
  let seenMethod = '';
  let seenBody = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenMethod = init?.method ?? '';
      seenBody = String(init?.body);
      return jsonResponse({ ...ACCESS_USER, approved: false });
    },
  });
  const updated = await client.setUserApproved('u 2', false);
  assert.equal(seenUrl, 'https://api.test/v1/user-access/u%202');
  assert.equal(seenMethod, 'PATCH');
  assert.deepEqual(JSON.parse(seenBody), { approved: false });
  assert.equal(updated.approved, false);
});

test('setUserApproved surfaces a refusal as ApiError carrying the server detail', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () =>
      jsonResponse(
        { title: 'Conflict', detail: 'All seats are taken. Raise MAX_USERS or turn off another account first.' },
        409,
      ),
  });
  await assert.rejects(
    () => client.setUserApproved('u2', true),
    (err: unknown) =>
      err instanceof ApiError &&
      err.status === 409 &&
      err.detail === 'All seats are taken. Raise MAX_USERS or turn off another account first.',
  );
});

test('sendChatMessage POSTs the message and returns the raw streaming response', async () => {
  let seenUrl = '';
  let seenBody = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenBody = String(init?.body);
      return new Response('data: {"type":"done"}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  const res = await client.sendChatMessage({ message: 'Hi', thread_id: 't1' });
  assert.equal(seenUrl, 'https://api.test/v1/chat/messages');
  assert.deepEqual(JSON.parse(seenBody), { message: 'Hi', thread_id: 't1' });
  assert.equal(await res.text(), 'data: {"type":"done"}\n\n');
});

test('submitChatForm POSTs the form as the tool call\'s answer and returns the raw stream', async () => {
  let seenUrl = '';
  let seenBody = '';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenBody = String(init?.body);
      return new Response('data: {"type":"done"}\n\n', { status: 200 });
    },
  });
  const body = { thread_id: 't1', tool_name: 'create_trip', data: { name: 'Hawaii' } };
  const res = await client.submitChatForm('call/1', body);
  assert.equal(seenUrl, 'https://api.test/v1/chat/elicitation/call%2F1');
  assert.deepEqual(JSON.parse(seenBody), body);
  assert.equal(await res.text(), 'data: {"type":"done"}\n\n');
});

test('submitChatForm throws a refusal with the server detail', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () => jsonResponse({ title: 'Not found', detail: 'Conversation not found' }, 404),
  });
  await assert.rejects(
    () => client.submitChatForm('c', { thread_id: 't1', tool_name: 'create_trip', data: {} }),
    (err: unknown) => err instanceof ApiError && err.status === 404 && err.detail === 'Conversation not found',
  );
});

test('sendChatMessage throws the daily assistant limit as an ApiError with limit and retryAfter', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () =>
      jsonResponse(
        {
          type: `${PROBLEMS}/daily-limit-reached`,
          title: 'Daily limit reached',
          status: 429,
          detail: "You've reached today's assistant limit. It resets at midnight UTC.",
          limit: 'assistant',
          retry_after: 3600,
        },
        429,
      ),
  });
  await assert.rejects(
    () => client.sendChatMessage({ message: 'Hi' }),
    (err: unknown) =>
      err instanceof ApiError &&
      err.status === 429 &&
      isProblem(err, 'daily-limit-reached') &&
      err.limit === 'assistant' &&
      err.retryAfter === 3600 &&
      err.detail === "You've reached today's assistant limit. It resets at midnight UTC.",
  );
  assert.ok(reportedEvents.some((e) => e.event === 'api.request.failed' && e.context?.path === '/v1/chat/messages'));
});

test('sendChatMessage throws a 503 feature-disabled with the server detail', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () =>
      jsonResponse(
        { type: `${PROBLEMS}/feature-disabled`, title: 'Feature disabled', detail: 'The assistant is turned off right now.' },
        503,
      ),
  });
  await assert.rejects(
    () => client.sendChatMessage({ message: 'Hi' }),
    (err: unknown) =>
      err instanceof ApiError &&
      isProblem(err, 'feature-disabled') &&
      err.detail === 'The assistant is turned off right now.' &&
      err.limit === undefined &&
      err.retryAfter === undefined,
  );
});

test('refreshTrip reads the cooldown wait from the Retry-After header when the body has none', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () =>
      new Response(JSON.stringify({ type: `${PROBLEMS}/refresh-cooldown`, title: 'Refresh cooldown' }), {
        status: 429,
        headers: { 'content-type': 'application/problem+json', 'retry-after': '1500' },
      }),
  });
  await assert.rejects(
    () => client.refreshTrip('t1'),
    (err: unknown) => err instanceof ApiError && isProblem(err, 'refresh-cooldown') && err.retryAfter === 1500,
  );
});

test('refreshTrip carries the price check limit and its retry_after', async () => {
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async () =>
      jsonResponse(
        { type: `${PROBLEMS}/daily-limit-reached`, title: 'Daily limit reached', limit: 'price_checks', retry_after: 7200 },
        429,
      ),
  });
  await assert.rejects(
    () => client.refreshTrip('t1'),
    (err: unknown) => err instanceof ApiError && err.limit === 'price_checks' && err.retryAfter === 7200,
  );
});

test('the device token is registered with POST and removed with DELETE, both with a body', async () => {
  const seen: { url: string; method?: string; body: unknown; auth: string | null }[] = [];
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seen.push({
        url: String(url),
        method: init?.method,
        body: JSON.parse(String(init?.body)),
        auth: new Headers(init?.headers).get('authorization'),
      });
      return init?.method === 'DELETE' ? new Response(null, { status: 204 }) : jsonResponse({});
    },
  });
  const body = { expo_push_token: 'ExponentPushToken[a]', platform: 'ios' };
  await client.registerDeviceToken(body);
  await client.unregisterDeviceToken(body);
  const url = 'https://api.test/v1/notifications/device-token';
  assert.deepEqual(seen, [
    { url, method: 'POST', body, auth: 'Bearer jwt' },
    { url, method: 'DELETE', body, auth: 'Bearer jwt' },
  ]);
});

test('the plan and the fresh look at the stores have their own calls', async () => {
  const seen: string[] = [];
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      seen.push(`${init?.method} ${String(url)}`);
      return String(url).endsWith('/plan') ? jsonResponse({ state: 'new' }) : new Response(null, { status: 204 });
    },
  });
  assert.equal((await client.getPlan()).state, 'new');
  await client.refreshBilling();
  assert.deepEqual(seen, ['GET https://api.test/v1/account/plan', 'POST https://api.test/v1/billing/refresh']);
});

test('any answer that says to subscribe first locks the app', async () => {
  let locked = 0;
  let type = 'https://x/problems/subscription-required';
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    onLocked: () => (locked += 1),
    fetchImpl: async () => jsonResponse({ type, title: 'Subscribe' }, 403),
  });
  await assert.rejects(client.listTrips(), ApiError);
  assert.equal(locked, 1);
  type = 'https://x/problems/forbidden';
  await assert.rejects(client.listTrips(), ApiError);
  assert.equal(locked, 1);
});

test('comparisons read with GET, ask with POST, and say when pausing a trip would help', async () => {
  const seen: string[] = [];
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      const path = String(url).replace('https://api.test/v1/comparisons', '');
      seen.push(`${init?.method} ${path}`);
      if (path.endsWith('/trips')) return jsonResponse({ title: 'Full', detail: 'No room.', pausing_helps: true }, 409);
      return jsonResponse({ data: { id: path } });
    },
  });
  const search = { origin: 'SFO' } as Parameters<typeof client.comparisons.cost>[0];
  await client.comparisons.newest();
  await client.comparisons.nearby('t1');
  await client.comparisons.cost(search);
  await client.comparisons.start(search);
  assert.deepEqual(await client.comparisons.get('c1'), { id: '/c1' });
  await assert.rejects(
    client.comparisons.track('c1', { depart: '2027-09-13' } as Parameters<typeof client.comparisons.track>[1]),
    (err: unknown) => err instanceof ApiError && err.pausingHelps && err.detail === 'No room.',
  );
  assert.deepEqual(seen, ['GET /newest', 'GET /nearby/t1', 'POST /cost', 'POST ', 'GET /c1', 'POST /c1/trips']);
});

test('drafts are read, checked, tracked and dropped, and a pause travels in the same save', async () => {
  const seen: string[] = [];
  let key: string | null = null;
  const client = createApiClient({
    baseUrl: 'https://api.test',
    getToken: () => 'jwt',
    refresh: async () => true,
    fetchImpl: async (url, init) => {
      key = new Headers(init?.headers).get('x-idempotency-key') ?? key;
      const path = String(url).replace('https://api.test/v1', '');
      const body = typeof init?.body === 'string' ? ` ${init.body}` : '';
      seen.push(`${init?.method} ${path}${body}`);
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      if (path.endsWith('/d2/track')) return jsonResponse({ title: 'Gone', detail: 'It ended.' }, 410);
      return jsonResponse({ data: { trip_id: 'd1' }, meta: { paused_trip_id: 't1' } });
    },
  });
  const trip = { name: 'Munich' } as Parameters<typeof client.drafts.create>[0];
  assert.deepEqual(await client.drafts.current(), { trip_id: 'd1' });
  await client.drafts.create(trip, 'once-only');
  assert.equal(key, 'once-only');
  await client.drafts.update('d1', trip);
  await client.drafts.check('d1');
  await client.drafts.track('d1');
  await client.drafts.track('d1', 't1');
  await client.drafts.useCheapest('d1');
  await client.drafts.discard('d1');
  await assert.rejects(client.drafts.track('d2'), (err: unknown) => err instanceof ApiError && err.status === 410);
  assert.equal(await client.updateTripStatus('d1', 'active', 't1'), true);
  await client.refreshAll();
  assert.deepEqual(seen, [
    'GET /trip-drafts',
    'POST /trip-drafts {"name":"Munich"}',
    'PUT /trip-drafts/d1 {"name":"Munich"}',
    'POST /trip-drafts/d1/check',
    'POST /trip-drafts/d1/track {}',
    'POST /trip-drafts/d1/track {"pause_trip_id":"t1"}',
    'POST /trip-drafts/d1/use-cheapest',
    'DELETE /trip-drafts/d1',
    'POST /trip-drafts/d2/track {}',
    'PATCH /trips/d1/status {"status":"active","pause_trip_id":"t1"}',
    'POST /trips/refresh-all',
  ]);
});
