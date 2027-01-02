/** Whose a waiting Pinpoints route is, in the app's real layout: nobody's until the server knows the account. */
/* eslint-disable no-undef */
globalThis.window ??= {};
require('./_setup-rn-mocks.cjs');
const Module = require('module');
const path = require('path');
const { afterEach, beforeEach, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const query = require('@tanstack/react-query');

/** Without the timers that would keep the test running. */
class QueryClient extends query.QueryClient {
  constructor() {
    super({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  }
}
const Pass = ({ children }) => children ?? null;
const None = () => null;
const router = { canDismiss: () => false, replace: () => undefined, dismissAll: () => undefined };
let auth;
let api;
const STUBS = {
  '@tanstack/react-query': { ...query, QueryClient },
  'expo-router': { Stack: Object.assign(Pass, { Screen: None }), useRouter: () => router, useSegments: () => ['(tabs)'] },
  'expo-status-bar': { StatusBar: None },
  'expo-splash-screen': { preventAutoHideAsync: async () => undefined, hideAsync: async () => undefined },
  'react-native-gesture-handler': { GestureHandlerRootView: Pass },
  'react-native-safe-area-context': { SafeAreaProvider: Pass },
  '@/lib/theme': { ThemeProvider: Pass },
  '@/lib/auth': { AuthProvider: Pass, useAuth: () => auth },
  '@/lib/fonts': { useAppFonts: () => true },
  '@/lib/api/provider': { ApiClientProvider: Pass, useApiClient: () => api },
  '@/lib/store': { store: null },
  '@/lib/notifications': { configureNotificationHandler: () => undefined },
  '@/components/thank-you': { ThankYou: None },
  '@/components/journeys/appearance': { restoreLook: async () => undefined },
  '@/components/journeys/toast': { Toasts: None },
  '@/components/use-features': { useFeatures: () => ({ journeysV2: true }) },
  '@/components/push-registration': { NotificationTapHandler: None, PushRegistrationProvider: Pass },
};
const load = Module._load;
Module._load = function patched(request, ...rest) {
  return STUBS[request] ?? load.call(this, request, ...rest);
};
let forgotten = 0;
const at = path.resolve(__dirname, '../journeys/form-store.ts');
const textStorage = { read: async () => null, write: async () => undefined, remove: async () => undefined };
require.cache[at] = { id: at, filename: at, loaded: true, exports: { textStorage, formStore: { forget: async () => undefined }, wayBackStore: { forget: async () => void (forgotten += 1) } } };

const { routeStore } = require('../journeys/route-store.ts');
const Layout = require('../../app/_layout.tsx').default;

let app;
const settle = async (run = () => undefined) => {
  await TestRenderer.act(async () => void run());
  for (let i = 0; i < 5; i += 1) await TestRenderer.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));
};
const draw = () => React.createElement(Layout);
beforeEach(() => {
  auth = { user: { id: 'u1' }, isLoading: false };
  routeStore.note('vpt://trip/new?from=pinpoints&origin=BOS&dest=DEN');
});
afterEach(() => TestRenderer.act(() => app.unmount()));

it('still waits when the phone’s saved session turns out to be over', async () => {
  let refuse;
  api = { getMe: () => new Promise((_, reject) => (refuse = reject)) };
  await settle(() => (app = TestRenderer.create(draw())));
  assert.equal(routeStore.waiting().owner, null);
  await settle(() => {
    refuse(new Error('401'));
    auth = { user: null, isLoading: false };
    app.update(draw());
  });
  assert.equal(routeStore.waiting()?.route.dest, 'DEN');
});

it('goes with the account that had it, even one without a plan', async () => {
  api = { getMe: async () => ({ id: 'u1', locked: true }) };
  await settle(() => (app = TestRenderer.create(draw())));
  assert.equal(routeStore.waiting().owner, 'u1');
  forgotten = 0;
  await settle(() => {
    auth = { user: null, isLoading: false };
    app.update(draw());
  });
  assert.equal(routeStore.waiting(), null);
  assert.equal(forgotten, 1);
});
