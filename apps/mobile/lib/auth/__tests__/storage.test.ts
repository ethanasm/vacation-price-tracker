import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveSession, loadSession, clearSession, type SecureStoreLike } from '../storage';

function memoryStore(): SecureStoreLike & { dump: () => Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItemAsync: async (k) => map.get(k) ?? null,
    setItemAsync: async (k, v) => {
      map.set(k, v);
    },
    deleteItemAsync: async (k) => {
      map.delete(k);
    },
    dump: () => Object.fromEntries(map),
  };
}

const session = {
  accessToken: 'a',
  refreshToken: 'r',
  user: { id: 'u1', email: 'a@b.com', email_notifications_enabled: true },
};

test('save then load round-trips the session', async () => {
  const store = memoryStore();
  await saveSession(store, session);
  const loaded = await loadSession(store);
  assert.deepEqual(loaded, session);
});

test('loadSession returns null when nothing is stored', async () => {
  const store = memoryStore();
  assert.equal(await loadSession(store), null);
});

test('loadSession returns null on a corrupt user blob', async () => {
  const store = memoryStore();
  await store.setItemAsync('vpt.auth.accessToken', 'a');
  await store.setItemAsync('vpt.auth.refreshToken', 'r');
  await store.setItemAsync('vpt.auth.user', '{not json');
  assert.equal(await loadSession(store), null);
});

test('clearSession removes every key', async () => {
  const store = memoryStore();
  await saveSession(store, session);
  assert.equal(await clearSession(store), true);
  assert.deepEqual(store.dump(), {});
});

const broken = async (): Promise<never> => {
  throw new Error('keychain');
};

test('a value that cannot be deleted is blanked, and the session does not load', async () => {
  const store = memoryStore();
  await saveSession(store, session);
  store.deleteItemAsync = broken;
  assert.equal(await clearSession(store), true);
  assert.deepEqual(Object.values(store.dump()), ['', '', '']);
  assert.equal(await loadSession(store), null);
});

test('a delete that fails once is tried again', async () => {
  const store = memoryStore();
  await saveSession(store, session);
  const remove = store.deleteItemAsync;
  let failures = 3;
  store.deleteItemAsync = async (key) => (failures-- > 0 ? broken() : remove(key));
  assert.equal(await clearSession(store), true);
  assert.deepEqual(store.dump(), {});
});

test('says when a part of the session is, or may be, still there', async () => {
  const store = memoryStore();
  await saveSession(store, session);
  const remove = store.deleteItemAsync;
  store.setItemAsync = broken;
  store.deleteItemAsync = async (key) => (key.endsWith('refreshToken') ? broken() : remove(key));
  assert.equal(await clearSession(store), false);
  assert.equal(await loadSession(store), null);
  store.getItemAsync = broken;
  assert.equal(await clearSession(store), false);
  store.getItemAsync = async () => null;
  assert.equal(await clearSession(store), true);
});
