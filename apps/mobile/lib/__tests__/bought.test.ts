import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Purchase, TripDetail } from '../api/client';
import { budgetLines, costLines, paymentsNote, remainingAlert, sideFacts, soldName } from '../bought';

const hotel = { id: 'p1', kind: 'hotel', price: '1850.25' } as Purchase;
const trip = (over: Record<string, unknown> = {}) =>
  ({
    depart_date: '2027-09-18',
    return_date: '2027-09-26',
    adults: 2,
    flight_prefs: { cabin: 'business' },
    hotel_prefs: { rooms: 1, check_in: '2027-09-19', check_out: '2027-09-26' },
    notification_prefs: { threshold_type: 'trip_total', threshold_value: '3600', notify_without_threshold: false, email_enabled: true },
    alert: { threshold_type: 'flight_total', threshold_value: '1749.75' },
    purchases: [hotel],
    ...over,
  }) as unknown as TripDetail;
const prefs = (over: Record<string, unknown>) => ({ notification_prefs: { ...trip().notification_prefs, ...over } });

it('names what each side is for', () => {
  assert.equal(sideFacts(trip(), 'flight'), 'Sep 18–26 · 2 adults · Business');
  assert.equal(sideFacts(trip(), 'hotel'), 'Sep 19–26 · 7 nights · 1 room');
  assert.equal(sideFacts(trip({ hotel_prefs: { rooms: 2 } }), 'hotel'), 'Sep 18–26 · 8 nights · 2 rooms');
  assert.equal(sideFacts(trip({ return_date: null, adults: 1, flight_prefs: null }), 'flight'), 'Sep 18 · 1 adult · Economy');
});

it('counts what is paid toward a whole-trip budget only', () => {
  assert.deepEqual(budgetLines(trip()), [
    { label: 'Already paid', amount: '$1,850.25' },
    { label: 'Trip budget', amount: '$3,600' },
  ]);
  const paidOnly = [{ label: 'Already paid', amount: '$1,850.25' }];
  assert.deepEqual(budgetLines(trip(prefs({ threshold_type: 'flight_total' }))), paidOnly);
  assert.deepEqual(budgetLines(trip(prefs({ notify_without_threshold: true }))), paidOnly);
  assert.deepEqual(budgetLines(trip(prefs({ email_enabled: false }))), paidOnly);
  assert.deepEqual(budgetLines(trip(prefs({ threshold_value: '0' }))), paidOnly);
  assert.deepEqual(budgetLines(trip({ purchases: [] })), []);
});

it('lists added costs, and what the trip comes to once every price is known', () => {
  const receipt = (estimated_total: string | null, costs = ['80.5']) => ({
    receipt: { extra_costs: costs.map((amount, i) => ({ id: `e${i}`, label: 'Train', amount })), estimated_total },
  });
  const open = { complete: true, allBought: false };
  assert.deepEqual(costLines(trip({ purchases: [], ...receipt('3750.5') }), open), [
    { label: 'Train', amount: '$80.50' },
    { label: 'Estimated total', amount: '$3,750.50' },
  ]);
  const labels = (over: Record<string, unknown>, state = open) => costLines(trip(over), state).map(({ label }) => label);
  assert.deepEqual(labels(receipt('3670', [])), ['Already paid', 'Trip budget', 'Estimated total']);
  assert.deepEqual(labels(receipt('3750'), { ...open, complete: false }), ['Already paid', 'Trip budget', 'Train']);
  assert.deepEqual(labels({ purchases: [], ...receipt('3670', []) }), []);
  assert.deepEqual(labels({ receipt: null }), ['Already paid', 'Trip budget']);
  assert.deepEqual(labels(receipt('3750'), { complete: true, allBought: true }), ['Train', 'Estimated total']);
  assert.deepEqual(labels(receipt('3670', []), { complete: true, allBought: true }), []);
});

it('says what is still watched', () => {
  assert.equal(remainingAlert(trip(), 'on'), 'Flights under $1,749.75');
  assert.equal(remainingAlert(trip({ alert: { threshold_type: 'hotel_total', threshold_value: '900' } }), 'on'), 'Hotel under $900');
  assert.equal(remainingAlert(trip({ alert: { threshold_type: 'trip_total', threshold_value: '900' } }), 'on'), 'Trip under $900');
  assert.equal(remainingAlert(trip({ alert: { threshold_type: 'flight_total', threshold_value: null } }), 'on'), 'Watching for price drops');
  assert.equal(remainingAlert(trip(), 'paused'), 'Price checks paused');
  assert.equal(remainingAlert(trip(), 'over'), 'Price checks ended');
  assert.equal(remainingAlert(trip({ alert: null }), 'on'), null);
  assert.equal(remainingAlert(trip({ alert: null, purchases: [{ ...hotel, price: '3600' }] }), 'on'), 'Alerts off · Budget used up');
  assert.equal(remainingAlert(trip({ purchases: [] }), 'on'), null);
});

it('says what paying changed', () => {
  assert.equal(paymentsNote(trip(), false), 'Payments count toward your $3,600 budget. Only unbought items get price checks.');
  assert.equal(paymentsNote(trip(prefs({ threshold_type: 'hotel_total' })), false), 'Only unbought items get price checks.');
  assert.equal(paymentsNote(trip(), true), 'Everything is bought, so price checks have stopped.');
});

it("spaces flight numbers, never a hotel's name", () => {
  assert.equal(soldName('flight', 'United UA194 + UA195 / B61234'), 'United UA 194 + UA 195 / B6 1234');
  assert.equal(soldName('hotel', 'Hotel AB12'), 'Hotel AB12');
});
