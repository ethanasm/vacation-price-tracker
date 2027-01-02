import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createWayBackStore } from '../way-back';
import type { TextStorage } from '../trip-form-store';

const MAP = 'https://pinpoints.ethanasm.me/?fly=BOS';
function phone(over: Partial<TextStorage> = {}) {
  const kept = new Map<string, string>();
  const storage: TextStorage = {
    read: async (key) => kept.get(key) ?? null,
    write: async (key, value) => void kept.set(key, value),
    remove: async (key) => void kept.delete(key),
    ...over,
  };
  return { kept, storage, store: createWayBackStore(storage) };
}

it('leads back to the map, in the order things happened and after a restart', async () => {
  const { storage, store } = phone();
  void store.keep('draft', MAP);
  void store.pass('draft', 'trip');
  void store.pass('other', 'plain');
  void store.pass(null, 'plain');
  assert.equal(await store.from('trip'), MAP);
  assert.equal(await store.from('plain'), null);
  await store.keep('trip', `${MAP}~DEN`);
  const later = createWayBackStore(storage);
  assert.equal(await later.from('trip'), `${MAP}~DEN`);
  assert.equal(await later.from('draft'), MAP);
});

it('keeps what fits in secure storage, the newest first', async () => {
  const kept = new Map<string, string>();
  const small: Partial<TextStorage> = {
    read: async (key) => kept.get(key) ?? null,
    write: async (key, value) => (value.length > 2048 ? Promise.reject(new Error('too large')) : void kept.set(key, value)),
  };
  const { store } = phone(small);
  for (let n = 0; n < 20; n++) await store.keep(`t${n}`, `${MAP}&name=${'x'.repeat(200)}`);
  // As after a restart.
  const later = phone(small).store;
  assert.ok(await later.from('t19'));
  assert.ok(await later.from('t13'));
  assert.equal(await later.from('t0'), null);
});

it('keeps the newest twenty, and nothing once signed out', async () => {
  const { kept, store } = phone();
  for (let n = 0; n <= 20; n++) await store.keep(`t${n}`, MAP);
  assert.equal(await store.from('t0'), null);
  assert.equal(await store.from('t1'), MAP);
  await store.forget();
  assert.equal(kept.size, 0);
});

it('leads nowhere but to Pinpoints', async () => {
  const { store } = phone();
  for (const back of ['https://pinpoints.ethanasm.me.evil.example/', 'javascript:alert(1)', 'http://pinpoints.ethanasm.me/', '']) {
    await store.keep('t', back);
    assert.equal(await store.from('t'), null);
  }
  for (const text of ['{not json', '{}', 'null', '[1,null]'])
    assert.equal(await phone({ read: async () => text }).store.from('t'), null);
});

it('lives without storage', async () => {
  const fails = () => Promise.reject(new Error('locked'));
  const { store } = phone({ read: fails, write: fails, remove: fails });
  await store.keep('t', MAP);
  assert.equal(await store.from('t'), MAP);
  await store.forget();
  assert.equal(await store.from('t'), null);
});
