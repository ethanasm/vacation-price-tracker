import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tripBoardLayout } from '../layout/trip-board-layout';

const at = (width: number, height: number, fontScale = 1, sideInsets = 0) =>
  tripBoardLayout({ width, height, fontScale, sideInsets });

describe('tripBoardLayout', () => {
  it('uses one column on a phone, the board over the rows on an upright tablet, and beside them on its side', () => {
    assert.equal(at(390, 844).shape, 'phone');
    assert.equal(at(834, 1194).shape, 'upright');
    assert.equal(at(1194, 834).shape, 'beside');
    // The 13-inch iPad too.
    assert.equal(at(1032, 1376).shape, 'upright');
    assert.equal(at(1194, 834).roomy, true);
  });

  it('puts two columns on a phone on its side, clear of its camera', () => {
    const turned = at(844, 390, 1, 94);
    assert.equal(turned.shape, 'beside');
    assert.ok(turned.board < at(844, 390).board);
    assert.ok(turned.amount * 4.3 < turned.board);
  });

  it('keeps the price inside the board at every text size', () => {
    for (const [width, height] of [[320, 568], [390, 844], [834, 1194], [1194, 834]]) {
      for (const scale of [1, 1.35, 2, 3]) {
        const { amount, board, stackedFace } = at(width, height, scale);
        const room = (board - 32) * (stackedFace ? 1 : 0.6);
        assert.ok(amount * 4.3 <= room, `${width} at ${scale}: ${amount * 4.3} in ${room}`);
      }
    }
  });

  it('stacks rows and options once their text is too large to share a line', () => {
    assert.equal(at(390, 844).stackedRows, false);
    assert.equal(at(390, 844).stackedOptions, false);
    assert.equal(at(390, 844, 2).stackedRows, true);
    assert.equal(at(390, 844, 2).stackedFace, true);
    assert.equal(at(390, 844, 2).stackedOptions, true);
  });
});
