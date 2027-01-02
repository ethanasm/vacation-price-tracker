import { it } from 'node:test';
import assert from 'node:assert/strict';
import { emptyTrip } from '../new-trip';
import { createTripFormStore, inTheWay, type TextStorage } from '../trip-form-store';

const TODAY = '2027-01-02';
function phone(over: Partial<TextStorage> = {}) {
  const kept = new Map<string, string>();
  const store = createTripFormStore({
    read: async (key) => kept.get(key) ?? null,
    write: async (key, value) => void kept.set(key, value),
    remove: async (key) => void kept.delete(key),
    ...over,
  });
  return { kept, store };
}
const form = { ...emptyTrip(TODAY), destination: 'MUC' };

it('gives the form back only to the account that wrote it', async () => {
  const { store } = phone();
  await store.saveForm('u1', { form, draftId: 'd1' });
  assert.deepEqual(await store.savedForm('u1', TODAY), { form, draftId: 'd1', arrival: null });
  const arrival = { source: 'pinpoints' as const, until: 5, back: 'https://pinpoints.ethanasm.me' };
  await store.saveForm('u1', { form, draftId: null, arrival });
  assert.deepEqual((await store.savedForm('u1', TODAY))?.arrival, arrival);
  assert.equal(await store.savedForm('u2', TODAY), null);
  await store.saveForm('u1', { form, draftId: null });
  assert.equal((await store.savedForm('u1', TODAY))?.draftId, null);
  await store.saveForm('u1', null);
  assert.equal(await store.savedForm('u1', TODAY), null);
});

it('forgets it, and writes in the order things were typed', async () => {
  const { kept, store } = phone();
  void store.saveForm('u1', { form, draftId: null });
  void store.saveForm('u1', { form: { ...form, destination: 'LIS' }, draftId: null });
  assert.equal((await store.savedForm('u1', TODAY))?.form.destination, 'LIS');
  await store.forget();
  assert.equal(kept.size, 0);
});

it('lives without storage that fails or holds something else', async () => {
  const broken = phone({ read: () => Promise.reject(new Error('locked')), write: () => Promise.reject(new Error('full')) });
  await broken.store.saveForm('u1', { form, draftId: null });
  // Kept for as long as the app is open.
  assert.equal((await broken.store.savedForm('u1', TODAY))?.form.destination, 'MUC');
  assert.equal(await broken.store.savedForm('u2', TODAY), null);
  await broken.store.saveForm('u1', null);
  assert.equal(await broken.store.savedForm('u1', TODAY), null);
  const odd = phone({ read: async () => '{not json' });
  assert.equal(await odd.store.savedForm('u1', TODAY), null);
});

it('stands in the way of another trip once started, and a route’s form until its half hour ends', () => {
  const arrival = { source: 'pinpoints' as const, until: 10, back: '' };
  assert.equal(inTheWay(null), false);
  assert.equal(inTheWay({ form: emptyTrip(TODAY), draftId: null }), false);
  assert.equal(inTheWay({ form, draftId: null }), true);
  assert.equal(inTheWay({ form: { ...emptyTrip(TODAY), city: 'Denver', ownCity: true }, draftId: null }), true);
  assert.equal(inTheWay({ form: emptyTrip(TODAY), draftId: null, arrival }, 9), true);
  assert.equal(inTheWay({ form, draftId: null, arrival }, 10), false);
});
