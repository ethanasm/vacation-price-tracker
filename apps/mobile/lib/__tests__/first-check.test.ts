import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstCheckCopy, isRechecking, noPriceYet, ticketIds } from '../first-check';

const TRIP = {
  status: 'active',
  origin_airport: 'SFO',
  destination_code: 'MUC',
  legs: [],
  hotel_prefs: { city: 'Munich' },
  notification_prefs: { email_enabled: true, notify_without_threshold: true, threshold_value: '0' },
};

const RUNNING = { trackFlights: true, checking: true };
const ENDED = { trackFlights: true, checking: false };
const EMPTY = { flight_price: null, hotel_price: null };

test('while the first check runs, it names what is being priced', () => {
  const copy = firstCheckCopy(TRIP, [], RUNNING);
  assert.equal(copy.title, 'Finding prices for SFO to MUC');
  assert.equal(copy.lines[1], 'After that, we check every day and tell you when the price drops.');
  assert.equal(copy.canRetry, false);
  assert.equal(firstCheckCopy(TRIP, [], { ...RUNNING, trackFlights: false }).title, 'Finding prices for hotels in Munich');
  assert.equal(firstCheckCopy({ ...TRIP, hotel_prefs: null }, [], { ...RUNNING, trackFlights: false }).title, 'Finding prices for hotels in MUC');
  const legs = [
    { origin: 'SFO', destination: 'MUC' },
    { origin: 'MUC', destination: 'VIE' },
    { origin: 'VIE', destination: 'BOS' },
  ];
  assert.equal(firstCheckCopy({ ...TRIP, legs }, [], RUNNING).title, 'Finding prices for SFO to MUC to VIE to BOS');
});

test('the promise matches the alert', () => {
  const line = (prefs: typeof TRIP.notification_prefs | null) =>
    firstCheckCopy({ ...TRIP, notification_prefs: prefs }, [], RUNNING).lines[1];
  assert.match(
    line({ email_enabled: true, notify_without_threshold: false, threshold_value: '1500.00' }),
    /when the price is \$1,500 or less/,
  );
  assert.match(
    line({ email_enabled: true, notify_without_threshold: false, threshold_value: '1500.50' }),
    /\$1,500\.50 or less/,
  );
  assert.equal(line({ ...TRIP.notification_prefs, email_enabled: false }), 'After that, we check every day.');
  assert.equal(line(null), 'After that, we check every day.');
});

test('the promise names the side the alert watches', () => {
  const line = (threshold_type: string, threshold_value: string) =>
    firstCheckCopy(
      { ...TRIP, notification_prefs: { ...TRIP.notification_prefs, threshold_type, threshold_value, notify_without_threshold: threshold_value === '0' } },
      [],
      RUNNING,
    ).lines[1];
  assert.match(line('flight_total', '900'), /when the flight price is \$900 or less/);
  assert.match(line('hotel_total', '0'), /when the hotel price drops/);
  assert.match(line('trip_total', '900'), /when the price is \$900 or less/);
});

test('an alert that cannot reach the user is not promised', () => {
  const blocked = 'Alerts are off for now.';
  const line = (trip: Parameters<typeof firstCheckCopy>[0]) => firstCheckCopy(trip, [], RUNNING).lines[1];
  assert.equal(line({ ...TRIP, alert_blocked: blocked }), `After that, we check every day. ${blocked}`);
  // No alert, so nothing is blocked.
  const off = { ...TRIP.notification_prefs, email_enabled: false };
  assert.equal(line({ ...TRIP, notification_prefs: off, alert_blocked: blocked }), 'After that, we check every day.');
});

test('a picked hotel no check lists keeps the page, where the pick is undone', () => {
  assert.equal(noPriceYet(TRIP, [EMPTY]), true);
  assert.equal(noPriceYet({ ...TRIP, picked_hotel: { key: 'h1:kama', name: 'Kama' } }, [EMPTY]), false);
});

test('after a check ends, it says whether nothing fit or the check broke', () => {
  assert.match(firstCheckCopy(TRIP, [EMPTY], ENDED).lines[0], /Nothing we found fits/);
  assert.match(firstCheckCopy(TRIP, [], ENDED).lines[0], /didn't get a price/);
  assert.match(firstCheckCopy({ ...TRIP, tickets: [{ status: 'failed' }] }, [EMPTY], ENDED).lines[0], /didn't get a price/);
  assert.match(firstCheckCopy({ ...TRIP, status: 'PAUSED' }, [], ENDED).lines[0], /next daily check/);
});

test('it offers another check only once the server would take it', () => {
  const now = Date.parse('2027-05-01T12:00:00Z');
  const at = (created_at: string) => firstCheckCopy({ ...TRIP, created_at }, [], { ...ENDED, now }).canRetry;
  assert.equal(at('2027-05-01T11:45:00Z'), false);
  assert.equal(at('2027-05-01T11:30:00Z'), true);
  assert.equal(firstCheckCopy(TRIP, [], ENDED).canRetry, true);
  // A retry starts the wait again.
  assert.equal(firstCheckCopy(TRIP, [], { ...ENDED, now, lastCheckAt: now - 60_000 }).canRetry, false);
  assert.equal(firstCheckCopy({ ...TRIP, status: 'PAUSED' }, [], ENDED).canRetry, false);
  for (const history of [[], [EMPTY]])
    assert.deepEqual(firstCheckCopy({ ...TRIP, status: 'expired' }, history, ENDED), {
      title: 'No prices',
      lines: ["This trip's dates have passed, so it isn't checked any more."],
      canRetry: false,
    });
});

test('a trip is unpriced until a check has a price, a purchase, or something to say about a flight', () => {
  assert.equal(noPriceYet(TRIP, []), true);
  assert.equal(noPriceYet(TRIP, [EMPTY]), true);
  assert.equal(noPriceYet({ ...TRIP, tickets: [{ status: 'failed', price: null }] }, [EMPTY]), true);
  assert.equal(noPriceYet(TRIP, [EMPTY, { flight_price: null, hotel_price: '900.00' }]), false);
  assert.equal(noPriceYet({ ...TRIP, purchases: [{}] }, []), false);
  assert.equal(noPriceYet({ ...TRIP, flights_paused: true }, []), false);
  assert.equal(noPriceYet({ ...TRIP, current_hotel_price: '900.00' }, []), false);
  for (const status of ['no_fare', 'pick_not_found']) {
    assert.equal(noPriceYet({ ...TRIP, tickets: [{ status, price: null }] }, [EMPTY]), false, status);
  }
});

test('an edited trip is being checked again until a check ends for its new tickets', () => {
  const edited = { ...TRIP, tickets: [{ id: 'new', status: 'pricing' }] };
  assert.equal(isRechecking(edited, null), true);
  assert.equal(isRechecking(edited, 'old'), true);
  assert.equal(isRechecking(edited, ticketIds(edited)), false);
  assert.equal(isRechecking({ ...TRIP, tickets: [{ id: 'new', status: 'failed' }] }, null), false);
});
