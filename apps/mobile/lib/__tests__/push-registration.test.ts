import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPushRegistrar, type PushRegistrarDeps } from '../push-registration';

const NATIVE = { type: 'ios', data: 'native-2' } as const;

/** A registrar over a fake server, logging each call as "POST t" / "DELETE t". */
function setup(overrides: Partial<PushRegistrarDeps> = {}) {
  const calls: string[] = [];
  const state = { allowed: true, token: 'tok' as string | null, online: true, pushOff: 0 };
  const send = (method: string) => async (body: { expo_push_token: string; platform: string }) => {
    if (!state.online) throw new Error('offline');
    assert.equal(body.platform, 'ios');
    calls.push(`${method} ${body.expo_push_token}`);
  };
  const registrar = createPushRegistrar({
    api: { registerDeviceToken: send('POST'), unregisterDeviceToken: send('DELETE') },
    platform: 'ios',
    hasPermission: async () => state.allowed,
    getToken: async () => state.token,
    disablePush: async () => void (state.pushOff += 1),
    ...overrides,
  });
  return { registrar, calls, state };
}

test('registers once per session, however often it syncs', async () => {
  const { registrar, calls } = setup();
  registrar.setUser('u1');
  await registrar.sync();
  registrar.setUser('u1');
  await registrar.sync();
  assert.deepEqual(calls, ['POST tok']);
});

test('does nothing while signed out, not allowed, or without a token', async () => {
  const { registrar, calls, state } = setup();
  await registrar.sync();
  registrar.setUser('u1');
  state.allowed = false;
  await registrar.sync();
  state.allowed = true;
  state.token = null;
  await registrar.sync();
  assert.deepEqual(calls, []);
});

test('a failed registration is retried by the next sync', async () => {
  const { registrar, calls, state } = setup();
  registrar.setUser('u1');
  state.online = false;
  assert.equal(await registrar.sync(), false);
  state.online = true;
  await registrar.sync();
  assert.deepEqual(calls, ['POST tok']);
});

test('a different user on the same phone registers again', async () => {
  const { registrar, calls } = setup();
  registrar.setUser('u1');
  await registrar.sync();
  registrar.setUser(null);
  registrar.setUser('u2');
  await registrar.sync();
  assert.deepEqual(calls, ['POST tok', 'POST tok']);
});

test('rotation passes the new native token on and registers only a changed Expo token', async () => {
  const seen: unknown[] = [];
  let expo = 'tok';
  const { registrar, calls } = setup({
    getToken: async (native) => {
      seen.push(native);
      return expo;
    },
  });
  registrar.setUser('u1');
  await registrar.sync();
  await registrar.rotate(NATIVE);
  expo = 'tok-2';
  await registrar.rotate(NATIVE);
  assert.deepEqual(calls, ['POST tok', 'POST tok-2']);
  assert.deepEqual(seen, [undefined, NATIVE, NATIVE]);
});

test('sign-out removes the device', async () => {
  const { registrar, calls, state } = setup();
  registrar.setUser('u1');
  assert.equal(await registrar.sync(), true);
  await registrar.unregister();
  assert.equal(await registrar.sync(), false);
  assert.deepEqual(calls, ['POST tok', 'DELETE tok']);
  assert.equal(state.pushOff, 1);
});

test('sign-out removes a device registered by an earlier launch', async () => {
  const { registrar, calls, state } = setup();
  registrar.setUser('u1');
  state.allowed = false;
  await registrar.sync();
  await registrar.unregister();
  assert.deepEqual(calls, ['DELETE tok']);
});

test('sign-out during a registration still ends unregistered', async () => {
  const calls: string[] = [];
  let finishPost = (): void => undefined;
  const { registrar } = setup({
    api: {
      registerDeviceToken: () =>
        new Promise<void>((resolve) => {
          finishPost = () => {
            calls.push('POST');
            resolve();
          };
        }),
      unregisterDeviceToken: async () => void calls.push('DELETE'),
    },
  });
  registrar.setUser('u1');
  const syncing = registrar.sync();
  await new Promise((resolve) => setImmediate(resolve));
  const leaving = registrar.unregister();
  finishPost();
  await Promise.all([syncing, leaving]);
  assert.deepEqual(calls, ['POST', 'DELETE']);
});

test('a session that ends while the token is fetched is never registered', async () => {
  let deliver = (_token: string): void => undefined;
  const { registrar, calls } = setup({
    getToken: () => new Promise((resolve) => (deliver = resolve)),
  });
  registrar.setUser('u1');
  const syncing = registrar.sync();
  await new Promise((resolve) => setImmediate(resolve));
  registrar.setUser(null);
  deliver('tok');
  await syncing;
  assert.deepEqual(calls, []);
});

test('sign-out does not fail offline, or hang on a server that never answers', async () => {
  const offline = setup();
  offline.registrar.setUser('u1');
  offline.state.online = false;
  await offline.registrar.unregister();
  // The server still lists the phone, so the phone itself goes quiet.
  assert.equal(offline.state.pushOff, 1);

  const { registrar } = setup({
    unregisterTimeoutMs: 5,
    api: { registerDeviceToken: async () => undefined, unregisterDeviceToken: () => new Promise(() => undefined) },
  });
  registrar.setUser('u1');
  await registrar.unregister();
});

test('sign-out with no token to be had sends nothing', async () => {
  const { registrar, calls, state } = setup();
  registrar.setUser('u1');
  state.token = null;
  await registrar.unregister();
  assert.deepEqual(calls, []);
});
