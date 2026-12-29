import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPriceDropNotification, DISMISS_ACTION_ID, tripIdFromTap, VIEW_TRIP_ACTION_ID } from '../notifications';

test('builds the price-drop notification content matching the handoff copy', () => {
  const n = buildPriceDropNotification({ tripName: 'Test 2', threshold: 750, total: 724, tripId: 't1' });
  assert.equal(n.title, '📉 Test 2 just dropped below $750');
  assert.equal(n.body, 'Now $724 total — tap to view the trip.');
  assert.deepEqual(n.data, { trip_id: 't1' });
});

test('omits the threshold phrasing when no threshold is set', () => {
  const n = buildPriceDropNotification({ tripName: 'Maui', threshold: null, total: 1800, tripId: 't2' });
  assert.equal(n.title, '📉 Maui price drop');
  assert.equal(n.body, 'Now $1,800 total — tap to view the trip.');
});

const DEFAULT_ACTION = 'expo.modules.notifications.actions.DEFAULT';
const tap = (actionIdentifier: string, data?: Record<string, unknown> | null) => ({
  actionIdentifier,
  notification: { request: { content: { data } } },
});

test('a tapped server push opens the trip named by data.trip_id', () => {
  // The payload apps/worker/worker/activities/notifications.py sends.
  assert.equal(tripIdFromTap(tap(DEFAULT_ACTION, { trip_id: 't1' })), 't1');
  assert.equal(tripIdFromTap(tap(VIEW_TRIP_ACTION_ID, { trip_id: 't1' })), 't1');
});

test('the dev preview carries the same key as a server push', () => {
  const { data } = buildPriceDropNotification({ tripName: 'Maui', threshold: null, total: 1, tripId: 't9' });
  assert.equal(tripIdFromTap(tap(DEFAULT_ACTION, data)), 't9');
});

test('a dismissed push, or one without a trip, opens nothing', () => {
  assert.equal(tripIdFromTap(tap(DISMISS_ACTION_ID, { trip_id: 't1' })), null);
  for (const data of [undefined, null, {}, { trip_id: '' }, { trip_id: 7 }]) {
    assert.equal(tripIdFromTap(tap(DEFAULT_ACTION, data)), null);
  }
});
