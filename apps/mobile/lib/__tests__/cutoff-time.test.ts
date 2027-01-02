import assert from 'node:assert/strict';
import { it } from 'node:test';
import { COMMON_ZONES } from '../time-zones';
import { findZones, needsHalf, readTime, shownTime, timeText } from '../cutoff-time';

it('puts the colon in by itself', () => {
  assert.deepEqual(['6', '60', '600', '1800', '6:30 pm', '18005', ''].map(timeText), ['6', '60', '6:00', '18:00', '6:30', '18:00', '']);
});

it('asks for AM or PM only when the time reads both ways', () => {
  assert.deepEqual(['6:00', '12:00', '06:00', '0:30', '18:00', '6', ''].map(needsHalf), [true, true, true, false, false, false, false]);
});

it('reads a whole time and nothing less', () => {
  assert.equal(readTime('6:00', 'PM'), '18:00');
  assert.equal(readTime('6:00', 'AM'), '06:00');
  assert.equal(readTime('12:00', 'AM'), '00:00');
  assert.equal(readTime('12:30', 'PM'), '12:30');
  assert.equal(readTime('18:00', 'AM'), '18:00');
  assert.equal(readTime('0:30', null), '00:30');
  for (const [text, half] of [['6:00', null], ['6', 'PM'], ['25:00', 'PM'], ['6:75', 'PM'], ['', null]] as const)
    assert.equal(readTime(text, half), '');
});

it('shows a saved time so that it reads back the same', () => {
  assert.deepEqual(shownTime('18:00'), { text: '6:00', half: 'PM' });
  assert.deepEqual(shownTime(''), { text: '', half: null });
  for (const time of ['00:00', '00:30', '09:05', '12:00', '23:59']) {
    const { text, half } = shownTime(time);
    assert.equal(readTime(text, half), time);
  }
});

it('finds a time zone by its city', () => {
  assert.deepEqual(findZones(' '), COMMON_ZONES);
  assert.deepEqual(findZones('lisb'), ['Europe/Lisbon']);
  assert.deepEqual(findZones('Los Angeles'), ['America/Los_Angeles']);
  assert.equal(findZones('america').length, 8);
  assert.deepEqual(findZones('atlantis'), []);
});
