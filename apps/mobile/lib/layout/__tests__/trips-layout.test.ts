import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CENTERED_SHEET_MAX_WIDTH,
  INSIGHTS_COLUMN_WIDTH,
  MEDIUM_BESIDE_MIN,
  TAB_ITEM_MAX_WIDTH,
  tabBarSidePadding,
  tripsLayout,
} from '../trips-layout';

test('compact stacks the rows, folds each trip\'s insight into its row and uses a bottom sheet', () => {
  assert.deepEqual(tripsLayout('compact'), {
    gutter: 16,
    row: 'stacked',
    insightsInRows: true,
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
  assert.equal(l.insightsInRows, false);
  assert.equal(l.insightColumns, 2);
  assert.equal(l.sheet, 'centered');
});

test('a big medium window (open iPhone Duo, 13-inch iPad portrait) also gets the column', () => {
  assert.deepEqual(MEDIUM_BESIDE_MIN, { width: 900, height: 600 });
  const duo = tripsLayout('medium', { width: 951, height: 668 });
  assert.equal(duo.insightsBeside, true);
  assert.equal(duo.insightColumns, 1);
  assert.equal(duo.gutter, 24);
  assert.equal(duo.row, 'line');
  assert.equal(tripsLayout('medium', { width: 1032, height: 1376 }).insightsBeside, true);
  // iPhone landscape (as wide, not as tall) and iPad 11-inch portrait keep it above the list.
  assert.equal(tripsLayout('medium', { width: 956, height: 440 }).insightsBeside, false);
  assert.equal(tripsLayout('medium', { width: 834, height: 1210 }).insightsBeside, false);
  assert.equal(tripsLayout('medium', { width: 899, height: 700 }).insightsBeside, false);
  assert.equal(tripsLayout('medium', { width: 900, height: 599 }).insightsBeside, false);
  assert.equal(tripsLayout('medium', { width: 900, height: 600 }).insightsBeside, true);
  // The size only matters in medium.
  assert.equal(tripsLayout('compact', { width: 900, height: 900 }).insightsBeside, false);
});

test('expanded and wide move Insights to a 300 column beside the list', () => {
  for (const wc of ['expanded', 'wide'] as const) {
    const l = tripsLayout(wc);
    assert.equal(l.gutter, 32, wc);
    assert.equal(l.row, 'line', wc);
    assert.equal(l.insightsBeside, true, wc);
    assert.equal(l.insightsInRows, false, wc);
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
