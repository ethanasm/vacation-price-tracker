import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { revealOffset } from '../keyboard-reveal';

// A page scrolled by 300 under a 130 point header, with the keyboard at 540.
const page = { scrollTop: 130, contentTop: -170, keyboardTop: 540 };

describe('revealOffset', () => {
  it('leaves the page alone when the box and its buttons are above the keyboard', () => {
    assert.equal(revealOffset({ ...page, boxTop: 200, boxHeight: 320 }), null);
  });

  it('scrolls on by what the keyboard covers, plus a gap', () => {
    assert.equal(revealOffset({ ...page, boxTop: 400, boxHeight: 200 }), 300 + 60 + 12);
  });

  it('stops a box too tall for the space with its top in view', () => {
    assert.equal(revealOffset({ ...page, boxTop: 330, boxHeight: 900 }), 300 + 200);
  });

  it('never scrolls back to a box whose top has already passed', () => {
    assert.equal(revealOffset({ ...page, boxTop: 100, boxHeight: 900 }), null);
  });
});
