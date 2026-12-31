/**
 * The real AuthProvider, API client and push registrar together, over a fake
 * server whose access tokens have expired. Covers what the pieces can't show
 * alone: the retry after a refresh, and a sign-out during one.
 */
require('./_setup-rn-mocks.cjs');
const Module = require('module');
const React = require('react');

const storage = new Map();
const STUBS = {
  'expo-secure-store': {
    getItemAsync: async (k) => storage.get(k) ?? null,
    setItemAsync: async (k, v) => void storage.set(k, v),
    deleteItemAsync: async (k) => void storage.delete(k),
  },
  'expo-auth-session/providers/google': { useIdTokenAuthRequest: () => [null, null, async () => ({})] },
  'expo-apple-authentication': { isAvailableAsync: async () => false, AppleAuthenticationScope: {} },
  'expo-web-browser': { maybeCompleteAuthSession() {} },
};
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return STUBS[request] ?? load.call(this, request, ...rest);
};

const { afterEach, beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { AuthProvider, useAuth } = require('../../lib/auth/index.tsx');
const { ApiClientProvider, useApiClient } = require('../../lib/api/provider.tsx');
const { createPushRegistrar } = require('../../lib/push-registration.ts');

const h = React.createElement;
const act = TestRenderer.act;
const realFetch = globalThis.fetch;
let auth;
let api;
let log;
let refreshGate;

function Grab({ onRender }) {
  onRender(useAuth(), useApiClient());
  return null;
}
const keep = (currentAuth, client) => {
  auth = currentAuth;
  api = client;
};
const registrar = (options) => {
  const r = createPushRegistrar({
    api,
    platform: 'ios',
    hasPermission: async () => true,
    getToken: async () => 'tok',
    disablePush: async () => undefined,
    ...options,
  });
  r.setUser('A');
  return r;
};

beforeEach(async () => {
  log = [];
  refreshGate = Promise.resolve();
  storage.clear();
  storage.set('vpt.auth.accessToken', 'expired');
  storage.set('vpt.auth.refreshToken', 'r1');
  storage.set('vpt.auth.user', JSON.stringify({ id: 'A', email: 'a@example.com' }));
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(String(url)).pathname;
    if (path.includes('telemetry') || path.endsWith('/auth/options')) return Response.json({});
    if (path.includes('refresh')) {
      await refreshGate;
      return Response.json({ access_token: 'fresh', refresh_token: 'r2' });
    }
    const status = new Headers(init.headers).get('authorization') === 'Bearer fresh' ? 200 : 401;
    log.push(`${init.method} ${status}`);
    return Response.json({}, { status });
  };
  await act(async () => {
    TestRenderer.create(h(QueryClientProvider, { client: new QueryClient() }, h(AuthProvider, null, h(ApiClientProvider, null, h(Grab, { onRender: keep })))));
  });
  assert.equal(auth.user.id, 'A');
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('an expired access token', () => {
  it('is refreshed, and the retry carries the new one', async () => {
    await act(async () => {
      assert.equal(await registrar().sync(), true);
    });
    assert.deepEqual(log, ['POST 401', 'POST 200']);
  });

  it('does not stop sign-out from unregistering the phone', async () => {
    await act(() => registrar().unregister());
    assert.deepEqual(log, ['DELETE 401', 'DELETE 200']);
  });
});

it('a refresh that outlasts sign-out does not bring the session back', async () => {
  let finishRefresh;
  refreshGate = new Promise((resolve) => (finishRefresh = resolve));
  await act(async () => {
    await registrar({ unregisterTimeoutMs: 5 }).unregister();
    await auth.signOut();
  });
  await act(async () => {
    finishRefresh();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.equal(auth.user, null);
  assert.equal(auth.getToken(), null);
  assert.deepEqual([...storage.keys()], []);
});
