import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localDayKey } from '../local-day';

// A check at 5:20 PM on Dec 13 in California is stored at 01:20 UTC on Dec 14.
// Moments are shown in the viewer's own day; plain dates never shift.

test('localDayKey puts 2026-12-14T01:20:00Z on Dec 13 in America/Los_Angeles', () => {
  assert.equal(localDayKey('2026-12-14T01:20:00Z', 'America/Los_Angeles'), '2026-12-13');
  assert.equal(localDayKey('2026-12-14T01:20:00+00:00', 'America/Los_Angeles'), '2026-12-13');
  assert.equal(localDayKey('2026-12-14T01:20:00Z', 'UTC'), '2026-12-14');
  assert.equal(localDayKey('2026-12-14T01:20:00Z', 'Asia/Tokyo'), '2026-12-14');
});

test('localDayKey reads a timestamp without an offset as UTC, as the API stores it', () => {
  assert.equal(localDayKey('2026-12-14T01:20:00', 'America/Los_Angeles'), '2026-12-13');
  assert.equal(localDayKey('2026-12-14T01:20:00.123456', 'America/Los_Angeles'), '2026-12-13');
});

test("localDayKey uses the viewer's zone by default", () => {
  // Built from local clock parts, so the expected day holds in any zone; west of
  // UTC the late one is already tomorrow in UTC, east of UTC the early one is
  // still yesterday.
  assert.equal(localDayKey(new Date(2026, 11, 13, 23, 59).toISOString()), '2026-12-13');
  assert.equal(localDayKey(new Date(2026, 11, 13, 0, 1).toISOString()), '2026-12-13');
});

test('localDayKey keeps a plain date as it is and gives empty for junk', () => {
  assert.equal(localDayKey('2027-05-04', 'Pacific/Kiritimati'), '2027-05-04');
  assert.equal(localDayKey('garbage'), '');
  assert.equal(localDayKey(''), '');
  assert.equal(localDayKey(null), '');
  assert.equal(localDayKey(undefined), '');
});
