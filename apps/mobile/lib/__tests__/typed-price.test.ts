import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainPrice, readPrice, typedPrice } from '../typed-price';

test('a comma before the cents is the decimal point, and any other a separator', () => {
  const read = ['185,25', '185,5', '$1,850.25', '1,850', '1,234,567', ' 1 850 ', '0'].map(readPrice);
  assert.deepEqual(read, [185.25, 185.5, 1850.25, 1850, 1234567, 1850, 0]);
  assert.equal(plainPrice('185,25'), '185.25');
});

test('anything else is no price, never a guess', () => {
  for (const text of ['', '-5', 'abc', '12.', '1.234', '1.850,25', '1,850,25', '1,85,25', '12,3456', '12abc']) assert.equal(readPrice(text), null, text);
});

test('a price field keeps both separators', () => {
  assert.equal(typedPrice('$1,850.25 USD'), '1,850.25');
});
