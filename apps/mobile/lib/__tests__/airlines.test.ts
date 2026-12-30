import { test } from 'node:test';
import assert from 'node:assert/strict';
import { airlineCode, searchAirlines, withTypedAirline } from '../airlines';

test('finds an airline by name, part of a name, or code', () => {
  for (const [typed, code] of [
    ['united', 'UA'],
    ['United Airlines', 'UA'],
    ['american airlines', 'AA'],
    ['delt', 'DL'],
    ['delta air lines', 'DL'],
    ['china airlines', 'CI'],
    ['singapore airlines', 'SQ'],
    ['as', 'AS'],
    ['jet blue', 'B6'],
    ['japan air', 'JL'],
    ['all nippon', 'NH'],
    ['pacific', 'CX'],
    ['british', 'BA'],
    ['allegiant', 'G4'],
    // Codes the table has no name for stay as typed, whatever name they begin.
    ['SU', 'SU'],
    ['no', 'NO'],
    ['ZZ', 'ZZ'],
  ]) {
    assert.equal(airlineCode(typed), code, typed);
  }
  for (const typed of ['', '  ', 'qwerty', '12', 'a', 'air', 'virgin', 'south', 'china']) assert.equal(airlineCode(typed), null, typed);
});

test('lists the best match first, leaves out picked ones, and stops at five', () => {
  assert.deepEqual(searchAirlines('air ', []).length, 5);
  assert.equal(searchAirlines('air france')[0].code, 'AF');
  assert.ok(!searchAirlines('united', ['UA']).some((airline) => airline.code === 'UA'));
  assert.deepEqual(searchAirlines(''), []);
});

test('a name typed just before saving is added once', () => {
  assert.deepEqual(withTypedAirline(['UA'], 'delta'), ['UA', 'DL']);
  assert.deepEqual(withTypedAirline(['UA'], 'united'), ['UA']);
  assert.deepEqual(withTypedAirline(['UA'], ''), ['UA']);
});
