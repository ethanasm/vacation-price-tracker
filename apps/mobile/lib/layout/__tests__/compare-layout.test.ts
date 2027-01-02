import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareLayout, offsetToShow } from '../compare-layout';

const at = (width: number, fontScale = 1) => compareLayout({ width, fontScale, pad: 16 });

test('one column on a phone with the calendar folded, two upright, three on its side', () => {
  assert.deepEqual([375, 834, 1194].map((width) => at(width).columns), [1, 2, 3]);
  assert.deepEqual([375, 834, 1194].map((width) => at(width).folds), [true, false, false]);
});

test('large text goes back to one column, with the calendar open on a tablet', () => {
  assert.deepEqual([at(1194, 2).columns, at(1194, 2).folds], [1, false]);
});

test('the price fits the card at every size', () => {
  // A digit is 0.78 wide, a comma 0.31, the dollar sign about 0.55, with 0.07 between.
  const wide = (text: string, size: number) => size * (0.55 + 0.31 + (text.length - 2) * 0.78 + text.length * 0.07);
  for (const width of [320, 375, 430, 700, 834, 929, 930, 1194, 1440])
    for (const scale of [1, 1.35, 1.8, 3])
      for (const text of ['$4,350', '$12,313', '$104,350']) {
        const layout = at(width, scale);
        const room = layout.card - 52;
        assert.ok(wide(text, layout.amount(text)) <= room, `${text} at ${width} and ${scale}`);
      }
});

test('a day past either edge is brought in whole, and one in view stays put', () => {
  const view = { offset: 10, width: 288 };
  assert.equal(offsetToShow({ from: 288, size: 44 }, view), 44);
  assert.equal(offsetToShow({ from: 0, size: 44 }, view), 0);
  assert.equal(offsetToShow({ from: 96, size: 44 }, view), 10);
});
