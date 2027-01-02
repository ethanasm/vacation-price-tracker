import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createRouteStore, routeInLink } from '../pinpoints-store';
import type { TextStorage } from '../trip-form-store';

const LINK = 'vpt://trip/new?from=pinpoints_ios&origin=BOS&dest=DEN';
const phone = (kept = new Map<string, string>(), over: Partial<TextStorage> = {}) =>
  createRouteStore({
    read: async (key) => kept.get(key) ?? null,
    write: async (key, value) => void kept.set(key, value),
    remove: async (key) => void kept.delete(key),
    ...over,
  });
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

it('finds the route in the app’s link and the website’s, and in no other', () => {
  for (const link of [LINK, LINK.replace('vpt://trip', '/trip'), LINK.replace('vpt://trip', 'https://vacation-price-tracker.ethanasm.me/trips')])
    assert.equal(routeInLink(link)?.dest, 'DEN', link);
  for (const link of ['vpt://trip/new', 'vpt://trip/new?from=chat', 'vpt://trip/9?from=pinpoints&dest=DEN', 'vpt://oauthredirect?from=pinpoints&dest=DEN'])
    assert.equal(routeInLink(link), null, link);
});

it('keeps the route and its half hour when the app starts again', async () => {
  const kept = new Map<string, string>();
  const first = phone(kept);
  let told = 0;
  const stop = first.subscribe(() => (told += 1));
  assert.equal(first.note(LINK), true);
  assert.equal(first.note('vpt://trip/9'), false);
  stop();
  first.keep({ ...first.waiting()!, stage: 'accepted' });
  assert.equal(told, 1);
  await settle();
  const again = phone(kept);
  await again.load();
  assert.deepEqual(again.waiting(), first.waiting());
  again.keep(null);
  await settle();
  assert.equal(kept.size, 0);
});

it('lets a link that opened the app win over what was left here', async () => {
  const kept = new Map<string, string>();
  phone(kept).note(LINK);
  await settle();
  const next = phone(kept);
  next.note(LINK.replace('DEN', 'LIS'));
  await next.load();
  assert.equal(next.waiting()?.route.dest, 'LIS');
});

it('goes with the account it belongs to, and waits for one before that', async () => {
  const kept = new Map<string, string>();
  const store = phone(kept);
  store.note(LINK);
  await store.forgetOwned();
  assert.equal(store.waiting()?.route.dest, 'DEN');
  store.keep({ ...store.waiting()!, owner: 'u1' });
  await store.forgetOwned();
  assert.equal(store.waiting(), null);
  assert.equal(kept.size, 0);
});

it('lives without storage that works', async () => {
  const fail = () => Promise.reject(new Error('locked'));
  const store = phone(undefined, { read: fail, write: fail, remove: fail });
  await store.load();
  assert.equal(store.waiting(), null);
  store.note(LINK);
  await settle();
  assert.equal(store.waiting()?.route.dest, 'DEN');
});

it('belongs to the first account that is known, and forgets one that ended long ago', async () => {
  const kept = new Map<string, string>();
  const first = phone(kept);
  first.claim('u1');
  assert.equal(first.waiting(), null);
  first.note(LINK);
  first.claim('u1');
  first.claim('u2');
  assert.equal(first.waiting()?.owner, 'u1');
  await first.forgetOwned();
  assert.equal(kept.size, 0);
  first.note(LINK);
  first.keep({ ...first.waiting()!, until: Date.now() - 60_000 });
  await settle();
  const soon = phone(kept);
  await soon.load();
  assert.ok(soon.waiting());
  soon.keep({ ...soon.waiting()!, until: Date.now() - 25 * 60 * 60_000 });
  await settle();
  const late = phone(kept);
  await late.load();
  await settle();
  assert.equal(late.waiting(), null);
  assert.equal(kept.size, 0);
});
