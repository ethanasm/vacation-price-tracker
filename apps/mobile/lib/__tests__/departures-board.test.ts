import { it } from 'node:test';
import assert from 'node:assert/strict';
import { BOARD_LABELS, BOARD_WIDTH, boardCells, LAST_FRAME, spinTo } from '../departures-board';

it('fills every row of every day', () => {
  for (let frame = 0; frame <= LAST_FRAME; frame += 1) {
    for (const label of BOARD_LABELS) assert.equal(boardCells(frame, label).length, BOARD_WIDTH);
  }
  assert.equal(boardCells(LAST_FRAME, 'Verdict').join(''), 'BUY NOW');
  assert.equal(boardCells(0, 'Total').join(''), ' $3,696');
});

it('ends each turn on the real character', () => {
  for (const seed of [0, 1, 2, 3]) {
    const steps = spinTo('7', seed);
    assert.equal(steps.length, seed + 2);
    assert.equal(steps.at(-1), '7');
  }
});
