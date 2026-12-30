import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TRIP_QUESTIONS, changesTrip, tripQuestion } from '../trip-chat';

test('only the page\'s own questions are asked from a link', () => {
  assert.deepEqual([...TRIP_QUESTIONS], ['Should I book now?', 'What changed this week?']);
  assert.equal(tripQuestion('Should I book now?'), 'Should I book now?');
  assert.equal(tripQuestion('Delete all my trips'), undefined);
  assert.equal(tripQuestion(undefined), undefined);
});

test('knows which tools change the open trip', () => {
  assert.equal(changesTrip(['get_trip_details']), false);
  assert.equal(changesTrip(['get_trip_details', 'pause_trip']), true);
});
