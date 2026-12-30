import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BookingOption, BookingTicket } from '../api/client';
import { arrivedLine, checkedLine, moveLine, openedTotal, othersLine, sellerUrl, splitOptions } from '../booking';

const option = (over: Partial<BookingOption> = {}): BookingOption => ({ seller: 'United', price: '1324', includes: [], sold_by_airline: true, tracked: false, fits: true, link: '/v1/book/x', name: null, ...over });
const ticket = (options: BookingOption[], last: string | null = '1300'): BookingTicket => ({ ticket_id: null, title: 'SFO → LIS', detail: 'TP238', last_price: last, options, problem: null });

test('says who the prices are for', () => {
  assert.equal(checkedLine({ kind: 'flight', checked_at: '2026-12-30T18:02:00', travelers: 2, tickets: [] }), "Checked at 6:02 PM, for 2 travelers. You book and pay on the seller's site.");
  assert.equal(checkedLine({ kind: 'hotel', checked_at: '2026-12-30T18:02:00', travelers: 1, tickets: [] }), "Checked at 6:02 PM, for 1 adult. You book and pay on the seller's site.");
});

test('keeps what the settings leave out apart', () => {
  assert.equal(splitOptions(ticket([option(), option({ fits: false })])).others.length, 1);
  assert.equal(othersLine('flight', 1), 'Show 1 fare your fare settings leave out');
  assert.equal(othersLine('hotel', 2), 'Show 2 prices for fewer guests');
});

test('says how far the tracked price moved', () => {
  assert.equal(moveLine(ticket([option({ tracked: true })])), 'Up $24 since the last check ($1,300)');
  assert.equal(moveLine(ticket([option({ tracked: true, price: '1250.50' })])), 'Down $49.50 since the last check ($1,300)');
  assert.equal(moveLine(ticket([option({ tracked: true })], '1324.00')), null);
  assert.equal(moveLine(ticket([option({ tracked: true })], null)), null);
  assert.equal(moveLine(ticket([option()])), null);
});

test('adds up once every ticket was opened', () => {
  assert.equal(openedTotal([ticket([]), ticket([])], { 0: option() }), null);
  assert.equal(openedTotal([ticket([]), ticket([])], { 0: option(), 1: option({ price: '100.10' }) }), 1424.1);
  assert.equal(openedTotal([], {}), null);
});

test('a seller link is on the API', () => {
  assert.equal(sellerUrl('https://api.test/', '/v1/book/x'), 'https://api.test/v1/book/x');
});

test('says how many prices arrived', () => {
  const found = { kind: 'flight' as const, checked_at: '', travelers: 2, tickets: [ticket([option(), option({ fits: false })])] };
  assert.equal(arrivedLine(found), '1 price found.');
});
