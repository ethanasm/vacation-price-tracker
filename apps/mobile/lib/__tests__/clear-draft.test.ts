import { it } from 'node:test';
import assert from 'node:assert/strict';
import { clearDraft } from '../clear-draft';

it('drops the draft, and lets someone leave though it can’t', async () => {
  const dropped: string[] = [];
  const discard = async (id: string) => void dropped.push(id);
  await clearDraft({ current: async () => ({ trip_id: 'd1' }), discard });
  await clearDraft({ current: async () => null, discard });
  await clearDraft({ current: async () => Promise.reject(new Error('offline')), discard });
  await clearDraft({ current: () => new Promise(() => undefined), discard }, 5);
  assert.deepEqual(dropped, ['d1']);
});
