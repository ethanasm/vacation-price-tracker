import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { searchAirports } from '../locations';
import { emptyTrip, tripPayload, tripProblem } from '../new-trip';
import {
  arrived,
  formFromRoute,
  PINPOINTS_URL,
  previewOf,
  readRoute,
  readWaiting,
  routeQuery,
  stillWaiting,
  WAIT_MS,
} from '../pinpoints';
import { placeFor as placeForAirport } from '@/components/compare/place';

const contract = JSON.parse(readFileSync(path.resolve(__dirname, '../../../api/tests/fixtures/pinpoints/contract.json'), 'utf8')) as {
  links: { query: string; draft: object }[];
};

const TODAY = '2027-01-02';
const read = (query: string) => readRoute(new URLSearchParams(query), placeForAirport);
const route = (query: string) => {
  const found = read(`from=pinpoints&${query}`);
  if (!found) throw new Error('no route');
  return found;
};
const say = (query: string, today = TODAY) => previewOf(route(query), today, placeForAirport, () => 'United');
const fill = (query: string, today = TODAY) => formFromRoute(route(query), today, placeForAirport);

it('keeps Western Sydney distinct from SYD in a Pinpoints link and typeahead', () => {
  const route = read('from=pinpoints_ios&origin=WSI&dest=AKL&nonstop=1');
  assert.ok(route);
  assert.equal(formFromRoute(route, TODAY, placeForAirport).origin, 'WSI');
  assert.equal(searchAirports('WSI')[0]?.code, 'WSI');
});

it('reads every link Pinpoints agreed to send, and writes it again', () => {
  for (const { query, draft } of contract.links) {
    assert.deepEqual(read(query), draft);
    assert.deepEqual(read(routeQuery(draft as never)), draft);
  }
});

it('finds no route in our own links, in a bare name, or in one that is too long', () => {
  assert.equal(read('from=billing&origin=SFO'), null);
  assert.equal(read('from=pinpoints'), null);
  assert.equal(read(`from=pinpoints&origin=SFO&x=${'a'.repeat(2048)}`), null);
  assert.equal(route('origin=SFO&return_to=nonsense').return_to, undefined);
  assert.equal(route('origin=SFO&alliance=toString').alliance, undefined);
});

it('says what came along and what is still to be chosen', () => {
  assert.deepEqual(say('origin=BOS&dest=DEN&alliance=STAR_ALLIANCE&nonstop=1&month=04'), {
    kicker: 'Round trip · Nonstop',
    title: 'BOS → DEN',
    places: 'Boston to Denver',
    month: 'April 2027',
    carried: 'Departure and destination airports, round trip and nonstop flights. April is a suggestion.',
    confirm: 'Choose dates, travelers and a hotel. Star Alliance is a hint. No airline filter is applied.',
  });
  assert.equal(say('origin=SFO&type=oneway&airline=UA').carried, 'Departure airport, one way and United flights.');
  assert.equal(say('origin=SFO').confirm, 'Choose where you’re going, dates, travelers and a hotel.');
  assert.equal(say('dest=DEN').title, 'To DEN');
  assert.ok(say('dest=DEN').confirm.includes('Choose where you leave from, dates'));
  const hotel = say('hotel_city=Denver&hotel_name=Test+Hyatt');
  assert.equal(hotel.title, 'Denver');
  assert.equal(hotel.kicker, 'Hotel');
  assert.ok(hotel.confirm.includes('Test Hyatt isn’t picked yet.'));
  assert.equal(say('origin=SFO&dest=DEN&month=01', '2027-02-10').month, 'January 2028');
  assert.equal(say('origin=SFO&dest=DEN&month=12', '2027-12-31').month, 'December 2028');
});

it('fills in the form, and leaves the rest to be confirmed', () => {
  const form = fill('origin=BOS&dest=DEN&nonstop=1&month=04&airline=UA&name=Ski');
  assert.deepEqual([form.origin, form.destination, form.city, form.stops, form.name], ['BOS', 'DEN', 'Denver', 'nonstop', 'Ski']);
  assert.deepEqual([form.depart, form.back, form.checkIn], ['2027-04-01', '2027-04-09', '2027-04-01']);
  assert.deepEqual(form.airlines, ['UA']);
  assert.equal(tripProblem(form, TODAY), null);
  assert.equal(tripProblem(fill('origin=BOS&dest=DEN&type=oneway'), TODAY), null);
  // An alliance is a hint, never a filter.
  assert.deepEqual(fill('origin=BOS&dest=DEN&alliance=ONEWORLD').airlines, []);
  assert.equal(fill('dest=DEN&hotel_city=Boulder').city, 'Boulder');
  // This month goes on from tomorrow. On its last day it is next year's, which isn't sold yet: the usual dates.
  assert.equal(fill('origin=BOS&dest=DEN&month=01').depart, '2027-01-03');
  assert.equal(fill('origin=BOS&dest=DEN&month=12', '2027-12-31').depart, emptyTrip('2027-12-31').depart);
  assert.equal(fill('origin=BOS&dest=DEN&month=01', '2027-02-02').depart, emptyTrip('2027-02-02').depart);
});

it('waits half an hour, for one account', () => {
  const waiting = arrived(route('origin=BOS&dest=DEN&return_to=https%3A%2F%2Fpinpoints.ethanasm.me%2F%3Ffly%3DBOS'), 1000);
  const mine = stillWaiting(waiting, 'u1', 2000);
  assert.deepEqual(mine, { ...waiting, owner: 'u1' });
  assert.deepEqual(stillWaiting(waiting, null, 2000), waiting);
  const over = { ended: true, back: 'https://pinpoints.ethanasm.me/?fly=BOS' };
  assert.deepEqual(stillWaiting(waiting, 'u1', 1000 + WAIT_MS), over);
  assert.deepEqual(stillWaiting({ ...waiting, owner: 'u1' }, 'u2', 2000), over);
  assert.deepEqual(stillWaiting(arrived(route('origin=BOS'), 0), null, WAIT_MS), { ended: true, back: PINPOINTS_URL });
});

it('reads back only what it stored', () => {
  const waiting = { ...arrived(route('origin=BOS&dest=DEN&nonstop=1&month=04'), 1000), owner: 'u1', stage: 'later' as const };
  assert.deepEqual(readWaiting(JSON.stringify(waiting), placeForAirport), waiting);
  assert.deepEqual(readWaiting(JSON.stringify({ ...waiting, stage: '?', owner: 3 }), placeForAirport), { ...waiting, stage: 'new', owner: null });
  for (const text of [null, 'no', '{}', '{"route":{"source":"x"},"until":1}', '{"route":{},"until":"1"}'])
    assert.equal(readWaiting(text, placeForAirport), null);
});

it('keeps only the airline when a link also names an alliance, in the preview, the form and a kept route', () => {
  const both = read('from=pinpoints_ios&origin=BOS&dest=DEN&nonstop=1&month=04&airline=UA&alliance=STAR_ALLIANCE');
  const united = read('from=pinpoints_ios&origin=BOS&dest=DEN&nonstop=1&month=04&airline=UA');
  assert.deepEqual(both, united);
  if (!both) throw new Error('no route');
  const kept = { ...arrived(both, 0), route: { ...both, alliance: 'STAR_ALLIANCE' } };
  assert.deepEqual(readWaiting(JSON.stringify(kept), placeForAirport)?.route, united);
  const said = previewOf(both, TODAY, placeForAirport, () => 'United');
  assert.ok(said.carried.includes('United flights'));
  assert.ok(!said.confirm.includes('No airline filter'));
  assert.deepEqual(tripPayload(formFromRoute(both, TODAY, placeForAirport), placeForAirport).flight_prefs?.airlines, ['UA']);
  // A hotel has no flights to filter.
  assert.deepEqual(route('hotel_city=Denver&airline=UA&alliance=SKYTEAM'), route('hotel_city=Denver'));
  // An airline that isn't one leaves the hint alone.
  assert.equal(route('origin=BOS&airline=united&alliance=SKYTEAM').alliance, 'SKYTEAM');
  assert.deepEqual(fill('origin=BOS&airline=united&alliance=SKYTEAM').airlines, []);
});
