import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { QueryClient } from '@tanstack/react-query';
import {
  insightsSummaryKey,
  invalidateTrip,
  invalidateTripLists,
  purchaseChanged,
  refetchInsights,
  refreshTripDetail,
  storeTripDetail,
} from '../trip-queries';

function seeded(): QueryClient {
  const qc = new QueryClient();
  for (const key of [['trips'], ['insights'], ['insights', 'summary'], ['trip', 't1'], ['trip', 't2']]) {
    qc.setQueryData(key, { seeded: true });
  }
  return qc;
}
const invalidated = (qc: QueryClient, key: unknown[]) => qc.getQueryState(key)?.isInvalidated ?? false;

describe('invalidateTripLists', () => {
  it('invalidates the trip list and the insight cards, not the summary (it follows the cards)', async () => {
    const qc = seeded();
    await invalidateTripLists(qc);
    assert.equal(invalidated(qc, ['trips']), true);
    assert.equal(invalidated(qc, ['insights']), true);
    assert.equal(invalidated(qc, ['insights', 'summary']), false);
    assert.equal(invalidated(qc, ['trip', 't1']), false);
  });
});

describe('invalidateTrip', () => {
  it('invalidates the lists, insights and that trip only', async () => {
    const qc = seeded();
    await invalidateTrip(qc, 't1');
    assert.equal(invalidated(qc, ['trips']), true);
    assert.equal(invalidated(qc, ['insights']), true);
    assert.equal(invalidated(qc, ['insights', 'summary']), false);
    assert.equal(invalidated(qc, ['trip', 't1']), true);
    assert.equal(invalidated(qc, ['trip', 't2']), false);
  });
});

describe('purchaseChanged', () => {
  it('refreshes the list, the insight cards and that trip after a mark-bought or undo', async () => {
    const qc = seeded();
    await purchaseChanged(qc, 't2');
    assert.equal(invalidated(qc, ['trips']), true);
    assert.equal(invalidated(qc, ['insights']), true);
    assert.equal(invalidated(qc, ['insights', 'summary']), false);
    assert.equal(invalidated(qc, ['trip', 't2']), true);
    assert.equal(invalidated(qc, ['trip', 't1']), false);
  });
});

describe('refreshTripDetail', () => {
  it('invalidates that trip only, for a poll that should not reload the lists', async () => {
    const qc = seeded();
    await refreshTripDetail(qc, 't1');
    assert.equal(invalidated(qc, ['trip', 't1']), true);
    assert.equal(invalidated(qc, ['trip', 't2']), false);
    assert.equal(invalidated(qc, ['trips']), false);
    assert.equal(invalidated(qc, ['insights']), false);
  });
});

describe('insightsSummaryKey', () => {
  it('changes with each cards load, so the summary refetches after the cards do', () => {
    assert.deepEqual(insightsSummaryKey(100), ['insights', 'summary', 100]);
    assert.notDeepEqual(insightsSummaryKey(100), insightsSummaryKey(200));
  });
});

describe('refetchInsights', () => {
  it('refetches the cards only: the summary follows them, the trip list refetches itself', async () => {
    const qc = new QueryClient();
    const fetched: string[] = [];
    const observe = (key: string[]) =>
      qc.prefetchQuery({ queryKey: key, queryFn: async () => fetched.push(key.join('/')) });
    await Promise.all([observe(['trips']), observe(['insights']), observe(['insights', 'summary'])]);
    fetched.length = 0;
    await refetchInsights(qc);
    assert.deepEqual(fetched, ['insights']);
  });
});

// Insights go stale whenever a trip does, so no screen may invalidate or
// refetch a trip, trip-list or insights key by hand: it goes through
// lib/trip-queries.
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
  const MANUAL =
    /\.(invalidateQueries|refetchQueries|resetQueries|removeQueries)\(\s*\{\s*queryKey:\s*(\[\s*['"`](trips|trip|insights)['"`]|(TRIPS|INSIGHTS|INSIGHTS_SUMMARY)_KEY\b)/;

  it('catches every spelling of a manual trip or insights invalidation', () => {
    for (const bad of [
      "queryClient.invalidateQueries({ queryKey: ['trips'] })",
      'queryClient.invalidateQueries({ queryKey: ["trips"] })',
      'qc.refetchQueries({queryKey: [`trips`]})',
      "queryClient.invalidateQueries({\n  queryKey: ['trip', id],\n})",
      'queryClient.refetchQueries({ queryKey: INSIGHTS_KEY })',
      'queryClient.resetQueries({ queryKey: TRIPS_KEY })',
    ]) {
      assert.match(bad, MANUAL, bad);
    }
    assert.doesNotMatch("useQuery({ queryKey: ['trips'], queryFn })", MANUAL);
  });

  it('never invalidate or refetch a trip, trip list or insights key directly', () => {
    const offenders = files.filter((f) => MANUAL.test(readFileSync(f, 'utf8')));
    assert.deepEqual(offenders.map((f) => path.relative(root, f)), []);
  });
});

describe('storeTripDetail', () => {
  it("keeps a save's answer over a read that started before it", async () => {
    const qc = seeded();
    let land: (value: unknown) => void = () => {};
    const read = qc
      .fetchQuery({ queryKey: ['trip', 't1'], queryFn: () => new Promise((resolve) => (land = resolve)) })
      .catch(() => undefined);
    await storeTripDetail(qc, 't1', { pick: 'new' });
    land({ pick: 'old' });
    await read;
    assert.deepEqual(qc.getQueryData(['trip', 't1']), { pick: 'new' });
    qc.clear();
  });
});
