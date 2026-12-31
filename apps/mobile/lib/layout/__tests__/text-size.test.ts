/* eslint-disable @typescript-eslint/no-require-imports */
import { test } from 'node:test';
import assert from 'node:assert/strict';

require('../../../components/__tests__/_setup-rn-mocks.cjs');

const { isLargeText } = require('../text-size.ts') as typeof import('../text-size');
const { tripsLayout } = require('../trips-layout.ts') as typeof import('../trips-layout');

test("only iOS's accessibility sizes count as large text", () => {
  assert.equal(isLargeText(1), false);
  assert.equal(isLargeText(1.353), false); // extra-extra-extra-large
  assert.equal(isLargeText(1.786), true); // the first accessibility size
});

test('large text stacks the trip rows on an iPad, and changes nothing else', () => {
  assert.equal(tripsLayout('medium').row, 'line');
  assert.deepEqual(tripsLayout('medium', true), { ...tripsLayout('medium'), row: 'stacked' });
});
