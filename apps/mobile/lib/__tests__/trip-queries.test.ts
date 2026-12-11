import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { QueryClient } from '@tanstack/react-query';
import { invalidateTrip, invalidateTripLists } from '../trip-queries';

function seeded(): QueryClient {
  const qc = new QueryClient();
  for (const key of [['trips'], ['insights'], ['insights', 'summary'], ['trip', 't1'], ['trip', 't2']]) {
    qc.setQueryData(key, { seeded: true });
  }
  return qc;
}
const invalidated = (qc: QueryClient, key: unknown[]) => qc.getQueryState(key)?.isInvalidated ?? false;

describe('invalidateTripLists', () => {
  it('invalidates the trip list, the insight cards and the summary', async () => {
    const qc = seeded();
    await invalidateTripLists(qc);
    assert.equal(invalidated(qc, ['trips']), true);
    assert.equal(invalidated(qc, ['insights']), true);
    assert.equal(invalidated(qc, ['insights', 'summary']), true);
    assert.equal(invalidated(qc, ['trip', 't1']), false);
  });
});

describe('invalidateTrip', () => {
  it('invalidates the lists, insights and that trip only', async () => {
    const qc = seeded();
    await invalidateTrip(qc, 't1');
    assert.equal(invalidated(qc, ['trips']), true);
    assert.equal(invalidated(qc, ['insights']), true);
    assert.equal(invalidated(qc, ['insights', 'summary']), true);
    assert.equal(invalidated(qc, ['trip', 't1']), true);
    assert.equal(invalidated(qc, ['trip', 't2']), false);
  });
});

// Insights go stale whenever the trip list does, so no screen may invalidate
// ['trips'] by hand: it must go through lib/trip-queries.
describe('call sites', () => {
  const root = path.resolve(__dirname, '../..');
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) return name === '__tests__' ? [] : sources(full);
      return /\.tsx?$/.test(name) ? [full] : [];
    });
  }
  const files = [...sources(path.join(root, 'app')), ...sources(path.join(root, 'components'))];

  it('never invalidate the trip list directly', () => {
    const offenders = files.filter((f) => /invalidateQueries\(\{\s*queryKey:\s*\['trips'\]/.test(readFileSync(f, 'utf8')));
    assert.deepEqual(offenders.map((f) => path.relative(root, f)), []);
  });

  it('refresh insights after marking bought or undoing on the trip screen', () => {
    const src = readFileSync(path.join(root, 'app/trip/[id].tsx'), 'utf8');
    const refetch = src.match(/const refetchPurchases = [\s\S]*?\n {2}\};/)?.[0] ?? '';
    assert.match(refetch, /invalidateTrip\(queryClient, trip\.id\)/);
    assert.match(src, /markBought[\s\S]*?confirmPurchaseChange/);
  });
});
