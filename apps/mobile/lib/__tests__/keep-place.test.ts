import { test } from 'node:test';
import assert from 'node:assert/strict';
import { optionToKeep } from '../keep-place';

const options = [0, 1, 2].map((i) => ({ key: `o${i}`, top: i * 100, bottom: i * 100 + 90 }));

test('keeps the pick while it is in view, else the first option that is', () => {
  assert.equal(optionToKeep(options, { top: 95, bottom: 250 }, 'o2'), 'o2');
  assert.equal(optionToKeep(options, { top: 95, bottom: 250 }, 'o0'), 'o1');
  assert.equal(optionToKeep(options, { top: 400, bottom: 500 }, 'o0'), null);
});
