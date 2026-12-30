import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRoute } from '../lock-route';

test('a locked account sees only paying and Settings', () => {
  for (const segment of ['(tabs)', 'trip', undefined]) assert.equal(lockRoute(segment, true), '/subscribe');
  for (const segment of ['subscribe', 'settings', '(auth)']) assert.equal(lockRoute(segment, true), null);
});

test('an open account leaves the subscribe screen, and nothing else', () => {
  assert.equal(lockRoute('subscribe', false), '/(tabs)');
  for (const segment of ['(tabs)', 'trip', 'settings', undefined]) assert.equal(lockRoute(segment, false), null);
});

test('nobody is moved before the server has said', () => {
  for (const segment of ['subscribe', '(tabs)', undefined]) assert.equal(lockRoute(segment, undefined), null);
});
