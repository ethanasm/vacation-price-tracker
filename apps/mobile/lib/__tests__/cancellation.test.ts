import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { HotelCancellation } from '../api/client';
import {
  channelWords,
  type CutoffDraft,
  cutoffBody,
  cutoffDays,
  cutoffDraft,
  cutoffProblem,
  deadlineLines,
  listingHint,
  momentsOf,
  ownClock,
  PASSED,
  placeOf,
  readCutoff,
  SKIPPED,
  UNKNOWN_ZONE,
  zoneLabel,
} from '../cancellation';
import { COMMON_ZONES, OTHER_ZONES } from '../time-zones';

const NOW = Date.parse('2027-03-01T12:00:00Z');
const berlin: CutoffDraft = { date: '2027-09-18', time: '18:00', timeZone: 'Europe/Berlin', repeated: '', remind: true };
const iso = (at: number) => new Date(at).toISOString();
const saved = (over: Partial<HotelCancellation> = {}): HotelCancellation => ({
  purchase_id: 'p1',
  date: '2027-09-18',
  time: '18:00:00',
  time_zone: 'Europe/Berlin',
  repeated_time: null,
  cutoff_at: '2027-09-18T16:00:00Z',
  remind: true,
  revision: 'r1',
  reminders: [
    { hours_before: 72, due_at: '2027-09-15T16:00:00Z', status: 'pending' },
    { hours_before: 24, due_at: '2027-09-17T16:00:00Z', status: 'pending' },
  ],
  ...over,
});
const ready = (draft: CutoffDraft, now = NOW, was?: HotelCancellation) => {
  const reading = readCutoff(draft, now, was);
  if (reading.state !== 'ready') throw new Error(`not ready: ${JSON.stringify(reading)}`);
  return reading;
};
const same = (got: unknown, want: unknown) => assert.deepEqual(got, want);
const reads = (got: string, want: RegExp) => assert.match(got, want);

test("the hotel's own clock decides the moment, and both reminders count back from it", () => {
  const reading = ready(berlin);
  same(iso(reading.at), '2027-09-18T16:00:00.000Z');
  same(reading.reminders.map((each) => [each.hoursBefore, iso(each.dueAt)]), [
    [72, '2027-09-15T16:00:00.000Z'],
    [24, '2027-09-17T16:00:00.000Z'],
  ]);
  same(reading.note, null);
});

test('midnight, half-hour zones and far-off ones keep their day', () => {
  const at = (date: string, time: string, zone: string) => momentsOf(date, time, zone).map(iso);
  same(at('2027-09-18', '00:00', 'Europe/Berlin'), ['2027-09-17T22:00:00.000Z']);
  same(at('2027-09-18', '12:00', 'Asia/Kolkata'), ['2027-09-18T06:30:00.000Z']);
  same(at('2027-09-18', '00:30', 'Pacific/Kiritimati'), ['2027-09-17T10:30:00.000Z']);
  same(at('2027-09-18', '23:45', 'Pacific/Pago_Pago'), ['2027-09-19T10:45:00.000Z']);
  same(at('2027-09-18', '', 'UTC'), []);
});

test('a time the clocks skip is refused', () => {
  const reading = readCutoff({ ...berlin, date: '2027-03-28', time: '02:30' }, NOW);
  same(cutoffProblem(reading), { field: 'time', message: SKIPPED });
});

test('a time that comes twice has to be told apart', () => {
  const draft: CutoffDraft = { ...berlin, date: '2027-10-31', time: '02:30' };
  const reading = readCutoff(draft, NOW);
  same(reading.state, 'twice');
  same(cutoffProblem(reading)?.field, 'repeated');
  same(iso(ready({ ...draft, repeated: 'first' }).at), '2027-10-31T00:30:00.000Z');
  const second = ready({ ...draft, repeated: 'second' });
  same(iso(second.at), '2027-10-31T01:30:00.000Z');
  same(cutoffBody({ ...draft, repeated: 'second' }, second, null).repeated_time, 'second');
  // A choice left over from another night is not sent.
  same(cutoffBody({ ...berlin, repeated: 'second' }, ready({ ...berlin, repeated: 'second' }), 'r1'), {
    date: '2027-09-18',
    time: '18:00',
    time_zone: 'Europe/Berlin',
    repeated_time: null,
    remind: true,
    revision: 'r1',
  });
});

test('reminders already past are left out and said so', () => {
  const left = (hours: number) => ready(berlin, Date.parse('2027-09-18T16:00:00Z') - hours * 3_600_000);
  same(left(30).reminders.map((each) => each.hoursBefore), [24]);
  same(left(30).note, 'The 72-hour reminder time has passed.');
  same(left(5).reminders, []);
  same(left(5).note, 'Both reminder times have passed.');
  same(ready({ ...berlin, remind: false }).note, 'Reminders off');
});

test('what is missing or out of range is named', () => {
  const problem = (over: Partial<CutoffDraft>) => cutoffProblem(readCutoff({ ...berlin, ...over }, NOW));
  same(problem({ date: '' })?.field, 'date');
  same(problem({ time: '' })?.field, 'time');
  same(problem({ timeZone: '' })?.field, 'timeZone');
  same(problem({ date: '2031-01-01' })?.message, 'Use a date within three years.');
  same(problem({ timeZone: 'Europe/Atlantis' }), { field: 'timeZone', message: UNKNOWN_ZONE });
  same(problem({}), null);
  same(cutoffDays(NOW), { min: '2020-01-01', max: '2030-02-28' });
});

test('a passed deadline can only be kept, to switch its reminders off', () => {
  const after = Date.parse('2027-09-19T00:00:00Z');
  same(cutoffProblem(readCutoff(berlin, after))?.message, PASSED);
  same(ready(cutoffDraft(saved()), after, saved()).note, PASSED);
  same(cutoffProblem(readCutoff({ ...berlin, time: '17:00' }, after, saved()))?.message, PASSED);
});

test('the form starts empty and opted out, or from what was saved', () => {
  same(cutoffDraft(), { date: '', time: '', timeZone: '', repeated: '', remind: false });
  same(cutoffDraft(saved({ repeated_time: 'first' })), { ...berlin, repeated: 'first' });
});

test("a saved deadline reads in the hotel's time", () => {
  const lines = (now: string, over: Partial<HotelCancellation> = {}) => deadlineLines(saved(over), Date.parse(now));
  const first = lines('2027-03-01T12:00:00Z');
  reads(first.headline, /^Cancel free until Sep 18, 6:00 PM (GMT\+2|CEST)$/);
  reads(first.detail, /^Europe\/Berlin · Next reminder Sep 1[56], /);
  same(lines('2027-03-01T12:00:00Z', { remind: false, reminders: [] }).detail, 'Europe/Berlin · Reminders off');
  same(lines('2027-09-18T12:00:00Z', { reminders: [] }).detail, 'Europe/Berlin · No reminders left');
  same(lines('2027-09-15T16:01:00Z').detail, 'Europe/Berlin · Sending a reminder');
  reads(lines('2027-09-20T00:00:00Z').headline, /^Free cancellation ended Sep 18, /);
  reads(lines('2026-12-31T12:00:00Z').headline, /^Cancel free until Sep 18, 2027, 6:00 PM /);
  reads(lines('2027-03-01T12:00:00Z', { time_zone: 'Europe/Atlantis' }).headline, /^Cancel free until Sep 1[89], /);
});

test('names, channels and hints', () => {
  same(placeOf('America/Argentina/Buenos_Aires'), 'Buenos Aires');
  same(zoneLabel('America/Los_Angeles'), 'America/Los Angeles');
  reads(ownClock(), / time$/);
  same(channelWords(['email', 'push']), 'Email and push');
  same(channelWords(['email']), 'Email');
  same(channelWords(['push']), 'Push');
  same(channelWords([]), null);
  same(listingHint('Sep 16'), 'Listing suggested Sep 16. Use the exact hotel time on your receipt.');
  same(listingHint(null), 'Use the exact hotel time on your receipt.');
});

test('every time zone offered is one this can read, once', () => {
  const all = [...COMMON_ZONES, ...OTHER_ZONES];
  same(new Set(all).size, all.length);
  for (const zone of all) same(momentsOf('2027-07-01', '12:00', zone).length, 1);
});
