import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstCheckCopy } from '../first-check';

const TRIP = {
  status: 'active',
  origin_airport: 'SFO',
  destination_code: 'MUC',
  legs: [],
  hotel_prefs: { city: 'Munich' },
  notification_prefs: { email_enabled: true, notify_without_threshold: true, threshold_value: '0' },
};

test('while the first check runs, it names what is being priced', () => {
  const copy = firstCheckCopy(TRIP, true, true);
  assert.equal(copy.title, 'Finding prices for SFO to MUC');
  assert.equal(copy.lines[1], 'After that, we check every day and tell you when the price drops.');
  assert.equal(copy.canRetry, false);
  assert.equal(firstCheckCopy(TRIP, false, true).title, 'Finding prices for hotels in Munich');
  assert.equal(firstCheckCopy({ ...TRIP, hotel_prefs: null }, false, true).title, 'Finding prices for hotels in MUC');
  const legs = [
    { origin: 'SFO', destination: 'MUC' },
    { origin: 'MUC', destination: 'VIE' },
    { origin: 'VIE', destination: 'BOS' },
  ];
  assert.equal(firstCheckCopy({ ...TRIP, legs }, true, true).title, 'Finding prices for SFO to MUC to VIE to BOS');
});

test('the promise matches the alert', () => {
  const line = (prefs: typeof TRIP.notification_prefs | null) =>
    firstCheckCopy({ ...TRIP, notification_prefs: prefs }, true, true).lines[1];
  assert.match(
    line({ email_enabled: true, notify_without_threshold: false, threshold_value: '1500.00' }),
    /when the price is \$1,500 or less/,
  );
  assert.equal(line({ ...TRIP.notification_prefs, email_enabled: false }), 'After that, we check every day.');
  assert.equal(line(null), 'After that, we check every day.');
});

test('with nothing found it offers another check, unless tracking is paused', () => {
  assert.equal(firstCheckCopy(TRIP, true, false).canRetry, true);
  const paused = firstCheckCopy({ ...TRIP, status: 'PAUSED' }, true, false);
  assert.equal(paused.canRetry, false);
  assert.match(paused.lines[0], /paused/);
});
