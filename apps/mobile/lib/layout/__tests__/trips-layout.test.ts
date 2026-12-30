import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CENTERED_SHEET_MAX_WIDTH,
  TAB_ITEM_MAX_WIDTH,
  tabBarSidePadding,
  tripsLayout,
} from '../trips-layout';

test('a phone stacks the rows and uses a bottom sheet', () => {
  assert.deepEqual(tripsLayout('compact'), { gutter: 16, row: 'stacked', sheet: 'bottom' });
});

test('wider screens put rows on one line and centre the sheet', () => {
  assert.deepEqual(tripsLayout('medium'), { gutter: 24, row: 'line', sheet: 'centered' });
  for (const wc of ['expanded', 'wide'] as const) {
    assert.deepEqual(tripsLayout(wc), { gutter: 32, row: 'line', sheet: 'centered' }, wc);
  }
  assert.equal(CENTERED_SHEET_MAX_WIDTH, 520);
});

test('tab bar padding fills a phone and centres two capped items on an iPad', () => {
  assert.equal(TAB_ITEM_MAX_WIDTH, 240);
  assert.equal(tabBarSidePadding(375), 16);
  assert.equal(tabBarSidePadding(488), 16);
  // 834 wide: (834 - 2*240 - 8) / 2 = 173
  assert.equal(tabBarSidePadding(834), 173);
  assert.equal(tabBarSidePadding(1194), 353);
  assert.equal(tabBarSidePadding(1194, 3), Math.floor((1194 - 3 * 240 - 16) / 2));
});
