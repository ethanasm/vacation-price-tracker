import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CENTERED_SHEET_MAX_WIDTH,
  INSIGHTS_COLUMN_WIDTH,
  TAB_ITEM_MAX_WIDTH,
  tabBarSidePadding,
  tripsLayout,
} from '../trips-layout';

test('compact stacks the rows, heads the list with Insights and uses a bottom sheet', () => {
  assert.deepEqual(tripsLayout('compact'), {
    gutter: 16,
    row: 'stacked',
    insightsBeside: false,
    insightsWidth: INSIGHTS_COLUMN_WIDTH,
    insightColumns: 1,
    sheet: 'bottom',
  });
});

test('medium puts rows on one line, pairs insight cards and centres the sheet', () => {
  const l = tripsLayout('medium');
  assert.equal(l.gutter, 24);
  assert.equal(l.row, 'line');
  assert.equal(l.insightsBeside, false);
  assert.equal(l.insightColumns, 2);
  assert.equal(l.sheet, 'centered');
});

test('expanded and wide move Insights to a 300 column beside the list', () => {
  for (const wc of ['expanded', 'wide'] as const) {
    const l = tripsLayout(wc);
    assert.equal(l.gutter, 32, wc);
    assert.equal(l.row, 'line', wc);
    assert.equal(l.insightsBeside, true, wc);
    assert.equal(l.insightsWidth, 300, wc);
    assert.equal(l.insightColumns, 1, wc);
    assert.equal(l.sheet, 'centered', wc);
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
