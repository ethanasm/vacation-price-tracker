import { it } from 'node:test';
import assert from 'node:assert/strict';
import { emptyTrip } from '../new-trip';
import { createTripFormStore, type TextStorage } from '../trip-form-store';

const TODAY = '2027-01-02';
const PICKS = { flights: ['UA194'], hotel: 'Hof' };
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
  assert.deepEqual(await store.savedForm('u1', TODAY), { form, draftId: 'd1' });
  assert.equal(await store.savedForm('u2', TODAY), null);
  await store.saveForm('u1', { form, draftId: null });
  assert.equal((await store.savedForm('u1', TODAY))?.draftId, null);
  await store.saveForm('u1', null);
  assert.equal(await store.savedForm('u1', TODAY), null);
});

it('keeps what was picked before an edit, for that trip only', async () => {
  const { store } = phone();
  await store.savePicksBefore('u1', 'd1', PICKS);
  assert.deepEqual(await store.picksBefore('u1', 'd1'), PICKS);
  assert.equal(await store.picksBefore('u1', 'd2'), null);
  await store.savePicksBefore('u1', 'd1', { flights: [], hotel: null });
  assert.deepEqual(await store.picksBefore('u1', 'd1'), { flights: [], hotel: null });
});

it('forgets both, and writes in the order things were typed', async () => {
  const { kept, store } = phone();
  void store.saveForm('u1', { form, draftId: null });
  void store.saveForm('u1', { form: { ...form, destination: 'LIS' }, draftId: null });
  void store.savePicksBefore('u1', 'd1', PICKS);
  assert.equal((await store.savedForm('u1', TODAY))?.form.destination, 'LIS');
  await store.forget();
  assert.equal(kept.size, 0);
});

it('lives without storage that fails or holds something else', async () => {
  const broken = phone({ read: () => Promise.reject(new Error('locked')), write: () => Promise.reject(new Error('full')) });
  await broken.store.saveForm('u1', { form, draftId: null });
  assert.equal(await broken.store.savedForm('u1', TODAY), null);
  const odd = phone({ read: async () => '{not json' });
  assert.equal(await odd.store.picksBefore('u1', 'd1'), null);
});
