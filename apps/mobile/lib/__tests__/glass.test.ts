import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  glassEnabledFor,
  isGlassAvailable,
  subscribeReduceTransparency,
  type ReduceTransparencySource,
} from '../glass';

test('glassEnabledFor: only iOS with Liquid Glass and transparency allowed', () => {
  assert.equal(glassEnabledFor({ os: 'ios', liquidGlass: true, reduceTransparency: false }), true);
  // Reduce Transparency → solid Wayfinding surface.
  assert.equal(glassEnabledFor({ os: 'ios', liquidGlass: true, reduceTransparency: true }), false);
  // iOS < 26 (or an opted-out build) → solid.
  assert.equal(glassEnabledFor({ os: 'ios', liquidGlass: false, reduceTransparency: false }), false);
  // Android and web never draw glass, even if a probe lied.
  assert.equal(glassEnabledFor({ os: 'android', liquidGlass: true, reduceTransparency: false }), false);
  assert.equal(glassEnabledFor({ os: 'web', liquidGlass: true, reduceTransparency: false }), false);
});

test('isGlassAvailable: asks the probe on iOS only', () => {
  let calls = 0;
  const yes = () => {
    calls += 1;
    return true;
  };
  assert.equal(isGlassAvailable('android', yes), false);
  assert.equal(isGlassAvailable('web', yes), false);
  assert.equal(calls, 0);
  assert.equal(isGlassAvailable('ios', yes), true);
  assert.equal(calls, 1);
  assert.equal(isGlassAvailable('ios', () => false), false);
});

test('isGlassAvailable: a throwing probe (stale dev client) is unavailable', () => {
  assert.equal(
    isGlassAvailable('ios', () => {
      throw new Error("Cannot find native module 'ExpoGlassEffect'");
    }),
    false,
  );
});

function fakeSource(initial: Promise<boolean>) {
  let handler: ((enabled: boolean) => void) | undefined;
  let removed = false;
  const source: ReduceTransparencySource = {
    isReduceTransparencyEnabled: () => initial,
    addEventListener: (_event, h) => {
      handler = h;
      return { remove: () => (removed = true) };
    },
  };
  return { source, emit: (v: boolean) => handler?.(v), isRemoved: () => removed };
}

const flush = () => new Promise((r) => setImmediate(r));

test('subscribeReduceTransparency: reports the initial value then changes', async () => {
  const f = fakeSource(Promise.resolve(true));
  const seen: boolean[] = [];
  const off = subscribeReduceTransparency(f.source, (v) => seen.push(v));
  await flush();
  f.emit(false);
  assert.deepEqual(seen, [true, false]);
  off();
  assert.equal(f.isRemoved(), true);
  f.emit(true);
  assert.deepEqual(seen, [true, false], 'nothing after unsubscribe');
});

test('subscribeReduceTransparency: a late initial answer does not override an event', async () => {
  let resolve!: (v: boolean) => void;
  const f = fakeSource(new Promise<boolean>((r) => (resolve = r)));
  const seen: boolean[] = [];
  subscribeReduceTransparency(f.source, (v) => seen.push(v));
  f.emit(true);
  resolve(false);
  await flush();
  assert.deepEqual(seen, [true]);
});

test('subscribeReduceTransparency: a failed query reports false; unsubscribed early reports nothing', async () => {
  const failed = fakeSource(Promise.reject(new Error('unsupported')));
  const seen: boolean[] = [];
  subscribeReduceTransparency(failed.source, (v) => seen.push(v));
  await flush();
  assert.deepEqual(seen, [false]);

  const early = fakeSource(Promise.resolve(true));
  const none: boolean[] = [];
  subscribeReduceTransparency(early.source, (v) => none.push(v))();
  await flush();
  assert.deepEqual(none, []);

  const earlyFail = fakeSource(Promise.reject(new Error('x')));
  const none2: boolean[] = [];
  subscribeReduceTransparency(earlyFail.source, (v) => none2.push(v))();
  await flush();
  assert.deepEqual(none, []);
});

test('withAlpha appends a clamped alpha byte to 6-digit hex only', async () => {
  const { withAlpha } = await import('../glass');
  assert.equal(withAlpha('#FFFFFF', 0.72), '#FFFFFFB8');
  assert.equal(withAlpha('#1e2126', 1), '#1e2126FF');
  assert.equal(withAlpha('#1E2126', 0), '#1E212600');
  assert.equal(withAlpha('#1E2126', 2), '#1E2126FF');
  assert.equal(withAlpha('#1E2126', -1), '#1E212600');
  assert.equal(withAlpha('#FFF', 0.5), '#FFF');
  assert.equal(withAlpha('white', 0.5), 'white');
});
