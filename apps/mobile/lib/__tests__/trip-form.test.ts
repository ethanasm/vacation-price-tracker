import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_DATE_DAYS_OUT,
  addDaysIso,
  adjustReturnDate,
  alertPayload,
  diffDaysIso,
  formatDisplayDate,
  hasNoErrors,
  hotelOccupancy,
  isoDate,
  monthGrid,
  monthInRange,
  monthLabel,
  nightsLabel,
  openingStep,
  untrackedAlertNote,
  pickTripDate,
  monthsByYear,
  calendarStartMonth,
  MONTH_GRID_CELLS,
  parseIsoDate,
  shiftMonth,
  shortMonthName,
  suggestTripName,
  todayIso,
  validateTripForm,
  validateTripFormFields,
  MAX_FLIGHT_LEGS,
  addLegRow,
  canAddLeg,
  canRemoveLeg,
  defaultHotelDates,
  isCustomStay,
  legsPayload,
  nextLegRow,
  removeLegRow,
  setLegRow,
  startLegs,
  tripTypeOfLegs,
  tripTypeOptions,
  type FlightLegRow,
  type TripFormValues,
} from '../trip-form';

describe('date helpers', () => {
  it('isoDate formats local dates zero-padded', () => {
    assert.equal(isoDate(new Date(2026, 7, 22)), '2026-08-22');
    assert.equal(isoDate(new Date(2026, 0, 5)), '2026-01-05');
  });

  it('parseIsoDate round-trips valid dates at local midnight', () => {
    const parsed = parseIsoDate('2026-08-22');
    assert.ok(parsed);
    assert.equal(isoDate(parsed), '2026-08-22');
    assert.equal(parsed.getHours(), 0);
  });

  it('parseIsoDate rejects malformed and impossible dates', () => {
    assert.equal(parseIsoDate(''), null);
    assert.equal(parseIsoDate('08/22/2026'), null);
    assert.equal(parseIsoDate('2026-8-22'), null);
    assert.equal(parseIsoDate('2026-02-30'), null);
    assert.equal(parseIsoDate('2026-13-01'), null);
  });

  it('addDaysIso adds days across month and year boundaries', () => {
    assert.equal(addDaysIso('2026-08-30', 3), '2026-09-02');
    assert.equal(addDaysIso('2026-12-31', 1), '2027-01-01');
    assert.equal(addDaysIso('2026-03-01', -1), '2026-02-28');
    // Malformed input passes through untouched.
    assert.equal(addDaysIso('nope', 5), 'nope');
  });

  it('todayIso matches isoDate(now)', () => {
    assert.equal(todayIso(), isoDate(new Date()));
  });

  it('formatDisplayDate renders a short month form', () => {
    assert.equal(formatDisplayDate('2026-08-22'), 'Aug 22, 2026');
    assert.equal(formatDisplayDate('2026-01-05'), 'Jan 5, 2026');
    assert.equal(formatDisplayDate('garbage'), 'garbage');
  });

  it('monthLabel names the 0-based month', () => {
    assert.equal(monthLabel(2026, 7), 'August 2026');
    assert.equal(monthLabel(2027, 0), 'January 2027');
  });
});

describe('monthGrid', () => {
  it('aligns the first day to its weekday and pads to whole weeks', () => {
    // August 2026 starts on a Saturday (weekday 6) and has 31 days.
    const grid = monthGrid(2026, 7);
    assert.equal(grid.length % 7, 0);
    assert.deepEqual(grid.slice(0, 7), [null, null, null, null, null, null, 1]);
    assert.equal(grid.filter((d) => d !== null).length, 31);
    assert.equal(grid[grid.length - 1 - grid.slice().reverse().findIndex((d) => d !== null)], 31);
  });

  it('handles February in a non-leap year', () => {
    const grid = monthGrid(2026, 1);
    assert.equal(grid.filter((d) => d !== null).length, 28);
  });

  it('is six weeks for every month, so the calendar sheet never changes height', () => {
    // February 2026 fits in four weeks, August 2026 needs six.
    for (let month = 0; month < 24; month += 1) {
      const grid = monthGrid(2026 + Math.floor(month / 12), month % 12);
      assert.equal(grid.length, MONTH_GRID_CELLS);
      assert.equal(MONTH_GRID_CELLS, 42);
    }
    assert.deepEqual(monthGrid(2026, 1).slice(28), new Array(14).fill(null));
  });
});

describe('monthsByYear', () => {
  it('lists every month with a day in range, grouped by year (the trip form range)', () => {
    assert.deepEqual(monthsByYear('2026-12-12', '2027-12-06'), [
      { year: 2026, months: [11] },
      { year: 2027, months: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
    ]);
  });

  it('covers several years for the purchase date range', () => {
    const groups = monthsByYear('2020-01-01', '2026-12-12');
    assert.deepEqual(groups.map((g) => g.year), [2020, 2021, 2022, 2023, 2024, 2025, 2026]);
    assert.ok(groups.every((g) => g.months.length === 12));
  });

  it('is one month when the range sits inside it, and empty for a bad or reversed range', () => {
    assert.deepEqual(monthsByYear('2027-03-04', '2027-03-20'), [{ year: 2027, months: [2] }]);
    assert.deepEqual(monthsByYear('2027-04-01', '2027-03-01'), []);
    assert.deepEqual(monthsByYear('', '2027-03-01'), []);
  });

  it('calendarStartMonth opens on the value, then the caller month, then the earliest day', () => {
    const min = '2026-12-12';
    const max = '2027-12-06';
    assert.deepEqual(calendarStartMonth('2027-05-20', '2027-02-01', min, max), { year: 2027, month: 4 });
    assert.deepEqual(calendarStartMonth('', '2027-07-04', min, max), { year: 2027, month: 6 });
    assert.deepEqual(calendarStartMonth('', '', min, max), { year: 2026, month: 11 });
  });

  it('calendarStartMonth clamps into the allowed months, so the month list always has it', () => {
    const min = '2026-12-12';
    const max = '2027-12-06';
    // A saved departure before today, or a return the departure moved past.
    assert.deepEqual(calendarStartMonth('2026-08-01', '', min, max), { year: 2026, month: 11 });
    assert.deepEqual(calendarStartMonth('2028-03-01', '', min, max), { year: 2027, month: 11 });
  });

  it('shortMonthName gives the three-letter name', () => {
    assert.equal(shortMonthName(0), 'Jan');
    assert.equal(shortMonthName(7), 'Aug');
  });
});

describe('shiftMonth / monthInRange', () => {
  it('shiftMonth steps across year boundaries in both directions', () => {
    assert.deepEqual(shiftMonth(2026, 11, 1), { year: 2027, month: 0 });
    assert.deepEqual(shiftMonth(2026, 0, -1), { year: 2025, month: 11 });
    assert.deepEqual(shiftMonth(2026, 5, 14), { year: 2027, month: 7 });
  });

  it('monthInRange is true only when the month overlaps [min, max]', () => {
    assert.equal(monthInRange(2026, 7, '2026-08-15', '2026-09-10'), true);
    assert.equal(monthInRange(2026, 8, '2026-08-15', '2026-09-10'), true);
    assert.equal(monthInRange(2026, 6, '2026-08-15', '2026-09-10'), false);
    assert.equal(monthInRange(2026, 9, '2026-08-15', '2026-09-10'), false);
  });
});

describe('validateTripForm', () => {
  const today = todayIso();
  const valid: TripFormValues = {
    name: 'Summer in Bend',
    origin: 'SFO',
    destination: 'RDM',
    isRoundTrip: true,
    departDate: addDaysIso(today, 10),
    returnDate: addDaysIso(today, 15),
    flightEnabled: true,
    hotelEnabled: true,
    hotelCity: 'Bend',
  };

  it('accepts a valid round-trip form', () => {
    assert.equal(validateTripForm(valid, today), null);
  });

  it('accepts a one-way form and ignores the stale return date', () => {
    const values = { ...valid, isRoundTrip: false, returnDate: '' };
    assert.equal(validateTripForm(values, today), null);
    // A leftover return date before departure is irrelevant once one-way.
    assert.equal(validateTripForm({ ...values, returnDate: addDaysIso(today, 2) }, today), null);
  });

  it('requires a name of at most 100 characters', () => {
    assert.match(validateTripForm({ ...valid, name: '  ' }, today) ?? '', /name is required/i);
    assert.match(validateTripForm({ ...valid, name: 'x'.repeat(101) }, today) ?? '', /100 characters/);
  });

  it('requires 3-letter IATA codes, normalizing case and whitespace', () => {
    assert.match(validateTripForm({ ...valid, origin: 'SF' }, today) ?? '', /origin airport/);
    assert.match(validateTripForm({ ...valid, destination: 'Redmond' }, today) ?? '', /destination airport/);
    assert.equal(validateTripForm({ ...valid, origin: ' sfo ' }, today), null);
  });

  it('bounds the departure date to [min, today + 359]', () => {
    assert.match(validateTripForm({ ...valid, departDate: '' }, today) ?? '', /Departure date is required/);
    assert.match(
      validateTripForm({ ...valid, departDate: addDaysIso(today, -1) }, today) ?? '',
      /cannot be in the past/,
    );
    assert.match(
      validateTripForm({ ...valid, isRoundTrip: false, departDate: addDaysIso(today, MAX_DATE_DAYS_OUT + 1) }, today) ?? '',
      /more than 359 days/,
    );
  });

  it('lets the edit form keep an already-departed date via minDepartIso', () => {
    const past = addDaysIso(today, -30);
    const values = { ...valid, isRoundTrip: false, departDate: past };
    assert.match(validateTripForm(values, today) ?? '', /cannot be in the past/);
    assert.equal(validateTripForm(values, past), null);
  });

  it('requires a return date strictly after departure for round trips', () => {
    assert.match(validateTripForm({ ...valid, returnDate: '' }, today) ?? '', /Return date is required/);
    assert.match(
      validateTripForm({ ...valid, returnDate: valid.departDate }, today) ?? '',
      /after departure/,
    );
    assert.match(
      validateTripForm({ ...valid, returnDate: addDaysIso(today, MAX_DATE_DAYS_OUT + 1) }, today) ?? '',
      /more than 359 days/,
    );
  });

  it('requires at least one tracking target and a hotel city when tracking hotels', () => {
    assert.match(
      validateTripForm({ ...valid, flightEnabled: false, hotelEnabled: false }, today) ?? '',
      /at least flights or hotels/,
    );
    assert.match(validateTripForm({ ...valid, hotelCity: ' ' }, today) ?? '', /Hotel city is required/);
    assert.match(
      validateTripForm({ ...valid, hotelCity: 'x'.repeat(201) }, today) ?? '',
      /200 characters/,
    );
    assert.equal(validateTripForm({ ...valid, hotelEnabled: false, hotelCity: '' }, today), null);
  });
});

describe('validateTripFormFields', () => {
  const today = todayIso();
  const valid: TripFormValues = {
    name: 'Summer in Bend',
    origin: 'SFO',
    destination: 'RDM',
    isRoundTrip: true,
    departDate: addDaysIso(today, 10),
    returnDate: addDaysIso(today, 15),
    flightEnabled: true,
    hotelEnabled: true,
    hotelCity: 'Bend',
  };

  it('returns an empty map for a valid form', () => {
    const errors = validateTripFormFields(valid, today);
    assert.equal(hasNoErrors(errors), true);
    assert.deepEqual(errors, {});
  });

  it('flags every invalid field at once', () => {
    const errors = validateTripFormFields(
      { ...valid, name: '', origin: '', destination: '', departDate: '', returnDate: '', hotelCity: '' },
      today,
    );
    assert.equal(hasNoErrors(errors), false);
    assert.match(errors.name ?? '', /required/i);
    assert.match(errors.origin ?? '', /origin airport/);
    assert.match(errors.destination ?? '', /destination airport/);
    assert.match(errors.departDate ?? '', /required/i);
    assert.match(errors.returnDate ?? '', /required/i);
    assert.match(errors.hotelCity ?? '', /required/i);
  });

  it('skips the after-departure return check while the departure itself is invalid', () => {
    const errors = validateTripFormFields({ ...valid, departDate: '', returnDate: addDaysIso(today, 5) }, today);
    assert.match(errors.departDate ?? '', /required/i);
    assert.equal(errors.returnDate, undefined);
  });

  it('flags tracking when both flights and hotels are off', () => {
    const errors = validateTripFormFields({ ...valid, flightEnabled: false, hotelEnabled: false, hotelCity: '' }, today);
    assert.match(errors.tracking ?? '', /at least flights or hotels/);
    assert.equal(errors.hotelCity, undefined);
  });

  it('counts a bought side as tracked, so a booked trip can still be saved', () => {
    const off = { ...valid, flightEnabled: false, hotelEnabled: false, hotelCity: '' };
    assert.equal(validateTripFormFields({ ...off, flightBought: true }, today).tracking, undefined);
    assert.equal(validateTripFormFields({ ...off, hotelBought: true }, today).tracking, undefined);
    assert.equal(validateTripFormFields({ ...off, flightBought: true, hotelBought: true }, today).tracking, undefined);
    assert.match(
      validateTripFormFields({ ...off, flightBought: false, hotelBought: false }, today).tracking ?? '',
      /at least flights or hotels/,
    );
  });
});

describe('adjustReturnDate', () => {
  it('keeps a return that is still after the new departure', () => {
    assert.equal(adjustReturnDate('2026-08-20', '2026-08-22', '2026-08-27', '2027-08-01'), '2026-08-27');
  });

  it('preserves the trip length when the departure moves past the return', () => {
    // 7-night trip moved from Aug 20 to Sep 10 keeps 7 nights.
    assert.equal(adjustReturnDate('2026-08-20', '2026-09-10', '2026-08-27', '2027-08-01'), '2026-09-17');
  });

  it('falls back to one night when the previous departure is malformed', () => {
    assert.equal(adjustReturnDate('', '2026-09-10', '2026-08-27', '2027-08-01'), '2026-09-11');
  });

  it('clears the return when the preserved date would exceed maxIso', () => {
    assert.equal(adjustReturnDate('2026-08-20', '2026-09-10', '2026-08-27', '2026-09-12'), '');
  });

  it('passes through empty returns and malformed new departures', () => {
    assert.equal(adjustReturnDate('2026-08-20', '2026-09-10', '', '2027-08-01'), '');
    assert.equal(adjustReturnDate('2026-08-20', 'nope', '2026-08-27', '2027-08-01'), '2026-08-27');
  });
});

describe('diffDaysIso', () => {
  it('returns whole-day differences and null on malformed input', () => {
    assert.equal(diffDaysIso('2026-08-20', '2026-08-27'), 7);
    assert.equal(diffDaysIso('2026-08-27', '2026-08-20'), -7);
    assert.equal(diffDaysIso('2026-12-31', '2027-01-01'), 1);
    assert.equal(diffDaysIso('nope', '2026-08-20'), null);
  });
});

describe('hotelOccupancy', () => {
  it('books one room up to four adults, then splits into more rooms', () => {
    assert.deepEqual(hotelOccupancy(1), { rooms: 1, adultsPerRoom: 1 });
    assert.deepEqual(hotelOccupancy(2), { rooms: 1, adultsPerRoom: 2 });
    assert.deepEqual(hotelOccupancy(4), { rooms: 1, adultsPerRoom: 4 });
    assert.deepEqual(hotelOccupancy(5), { rooms: 2, adultsPerRoom: 3 });
    assert.deepEqual(hotelOccupancy(9), { rooms: 3, adultsPerRoom: 3 });
  });

  it('never books meaningfully past the party size', () => {
    for (let adults = 1; adults <= 9; adults += 1) {
      const { rooms, adultsPerRoom } = hotelOccupancy(adults);
      const capacity = rooms * adultsPerRoom;
      assert.ok(capacity >= adults, `capacity ${capacity} fits ${adults}`);
      assert.ok(capacity - adults < rooms, `capacity ${capacity} not inflated for ${adults}`);
      assert.ok(adultsPerRoom >= 1 && adultsPerRoom <= 4);
    }
  });

  it('clamps nonsense input into the 1–9 adult range', () => {
    assert.deepEqual(hotelOccupancy(0), { rooms: 1, adultsPerRoom: 1 });
    assert.deepEqual(hotelOccupancy(-3), { rooms: 1, adultsPerRoom: 1 });
    assert.deepEqual(hotelOccupancy(42), { rooms: 3, adultsPerRoom: 3 });
    assert.deepEqual(hotelOccupancy(Number.NaN), { rooms: 1, adultsPerRoom: 1 });
  });
});

describe('suggestTripName', () => {
  it('renders same-month ranges compactly', () => {
    assert.equal(suggestTripName('Maui', '2026-08-20', '2026-08-27', true), 'Maui · Aug 20–27');
  });

  it('spells out cross-month ranges', () => {
    assert.equal(suggestTripName('Kahului', '2026-08-28', '2026-09-03', true), 'Kahului · Aug 28 – Sep 3');
  });

  it('uses only the departure for one-way trips or a missing return', () => {
    assert.equal(suggestTripName('Maui', '2026-08-20', '2026-08-27', false), 'Maui · Aug 20');
    assert.equal(suggestTripName('Maui', '2026-08-20', '', true), 'Maui · Aug 20');
  });

  it('degrades to the bare place, and to empty without a destination', () => {
    assert.equal(suggestTripName('Maui', '', '', true), 'Maui');
    assert.equal(suggestTripName('  ', '2026-08-20', '2026-08-27', true), '');
  });

  it('caps every branch at the 100-character name limit', () => {
    const longPlace = 'x'.repeat(120);
    assert.equal(suggestTripName(longPlace, '2026-08-20', '2026-08-27', true).length, 100);
    assert.equal(suggestTripName(longPlace, '2026-08-20', '', true).length, 100);
    assert.equal(suggestTripName(longPlace, '', '', true).length, 100);
  });
});

describe('multi-city form rows', () => {
  const row = (origin: string, destination: string, date: string): FlightLegRow => ({ origin, destination, date });

  it('offers Multi-city as a third trip type only when the flag is on', () => {
    assert.deepEqual(tripTypeOptions(false).map((o) => o.value), ['round_trip', 'one_way']);
    assert.deepEqual(tripTypeOptions(true), [
      { value: 'round_trip', label: 'Round trip' },
      { value: 'one_way', label: 'One-way' },
      { value: 'multi_city', label: 'Multi-city' },
    ]);
  });

  it('a new row starts where the row above lands, on its date', () => {
    assert.deepEqual(nextLegRow(row('SFO', 'NRT', '2027-05-04')), row('NRT', '', '2027-05-04'));
  });

  it('starts Multi-city with two rows from the current route', () => {
    assert.deepEqual(startLegs('SFO', 'NRT', '2027-05-04'), [
      row('SFO', 'NRT', '2027-05-04'),
      row('NRT', '', '2027-05-04'),
    ]);
  });

  it('Add flight appends a prefilled row, up to six', () => {
    const two = [row('SFO', 'NRT', '2027-05-04'), row('NRT', 'KIX', '2027-05-10')];
    const three = addLegRow(two);
    assert.equal(three.length, 3);
    assert.deepEqual(three[2], row('KIX', '', '2027-05-10'));
    let legs = three;
    while (legs.length < MAX_FLIGHT_LEGS) legs = addLegRow(legs);
    assert.equal(legs.length, 6);
    assert.equal(canAddLeg(legs), false);
    assert.equal(canAddLeg(three), true);
    assert.equal(addLegRow(legs), legs);
  });

  it('removes any row after the first, never below two', () => {
    const three = [row('SFO', 'NRT', '2027-05-04'), row('NRT', 'KIX', '2027-05-10'), row('KIX', 'SFO', '2027-05-18')];
    assert.deepEqual(removeLegRow(three, 1), [three[0], three[2]]);
    assert.equal(removeLegRow(three, 0), three);
    assert.equal(removeLegRow(three.slice(0, 2), 1).length, 2);
    assert.equal(canRemoveLeg(three, 0), false);
    assert.equal(canRemoveLeg(three, 2), true);
    assert.equal(canRemoveLeg(three.slice(0, 2), 1), false);
  });

  it('names the shape of a list of legs like the server does', () => {
    assert.equal(tripTypeOfLegs([row('SFO', 'NRT', '')]), 'one_way');
    assert.equal(tripTypeOfLegs([row('SFO', 'NRT', ''), row('NRT', 'SFO', '')]), 'round_trip');
    assert.equal(tripTypeOfLegs([row('SFO', 'NRT', ''), row('KIX', 'SFO', '')]), 'multi_city');
    assert.equal(tripTypeOfLegs([row('SFO', 'NRT', ''), row('NRT', 'KIX', ''), row('KIX', 'SFO', '')]), 'multi_city');
  });

  it('sends legs trimmed and uppercased, in order', () => {
    assert.deepEqual(legsPayload([row(' sfo', 'nrt ', '2027-05-04'), row('KIX', 'SFO', '2027-05-18')]), [
      { origin: 'SFO', destination: 'NRT', depart_date: '2027-05-04' },
      { origin: 'KIX', destination: 'SFO', depart_date: '2027-05-18' },
    ]);
  });

  it('prefills hotel dates from the first and last flight dates', () => {
    const legs = [row('SFO', 'NRT', '2027-05-04'), row('KIX', 'SFO', '2027-05-18')];
    assert.deepEqual(defaultHotelDates(legs), { checkIn: '2027-05-04', checkOut: '2027-05-18' });
    // Same-day flights still give a one-night stay.
    assert.deepEqual(defaultHotelDates([row('SFO', 'LAX', '2027-05-04'), row('LAX', 'SFO', '2027-05-04')]), {
      checkIn: '2027-05-04',
      checkOut: '2027-05-05',
    });
    assert.deepEqual(defaultHotelDates([row('SFO', 'LAX', ''), row('LAX', 'SFO', '')]), { checkIn: '', checkOut: '' });
  });

  it('treats a saved stay as custom only when it differs from the flight dates', () => {
    const legs = [row('SFO', 'NRT', '2027-05-04'), row('KIX', 'SFO', '2027-05-18')];
    // Trip creation always saves a stay: one matching the flights still follows them.
    assert.equal(isCustomStay({ checkIn: '2027-05-04', checkOut: '2027-05-18' }, legs), false);
    assert.equal(isCustomStay({ checkIn: '2027-05-05', checkOut: '2027-05-18' }, legs), true);
    assert.equal(isCustomStay({ checkIn: '2027-05-04', checkOut: '2027-05-17' }, legs), true);
    assert.equal(isCustomStay(null, legs), false);
    // Same-day flights give a one-night stay, which still follows them.
    const sameDay = [row('SFO', 'LAX', '2027-05-04'), row('LAX', 'SFO', '2027-05-04')];
    assert.equal(isCustomStay({ checkIn: '2027-05-04', checkOut: '2027-05-05' }, sameDay), false);
    assert.equal(isCustomStay({ checkIn: '2027-05-04', checkOut: '2027-05-04' }, sameDay), true);
  });
});

describe('validateTripFormFields for Multi-city', () => {
  const today = todayIso();
  const d = (days: number) => addDaysIso(today, days);
  const base: TripFormValues = {
    name: 'Japan in May',
    origin: '',
    destination: '',
    isRoundTrip: false,
    tripType: 'multi_city',
    departDate: '',
    returnDate: '',
    legs: [
      { origin: 'SFO', destination: 'NRT', date: d(10) },
      { origin: 'NRT', destination: 'KIX', date: d(16) },
      { origin: 'KIX', destination: 'SFO', date: d(24) },
    ],
    flightEnabled: true,
    hotelEnabled: true,
    hotelCity: 'Tokyo',
    hotelCheckIn: d(10),
    hotelCheckOut: d(24),
  };
  const withRow = (index: number, patch: Partial<FlightLegRow>): TripFormValues => ({
    ...base,
    legs: (base.legs ?? []).map((leg, i) => (i === index ? { ...leg, ...patch } : leg)),
  });

  it('accepts valid rows and ignores the round-trip fields', () => {
    assert.deepEqual(validateTripFormFields(base, today), {});
  });

  it('puts each row error under its row', () => {
    const errors = validateTripFormFields(withRow(1, { destination: 'NRT' }), today);
    assert.deepEqual(errors.legs, [undefined, 'Pick two different airports', undefined]);
    assert.equal(hasNoErrors(errors), false);
    assert.equal(validateTripForm(withRow(1, { destination: 'NRT' }), today), 'Pick two different airports');
  });

  it('flags a flight dated before the one above it', () => {
    const errors = validateTripFormFields(withRow(2, { date: d(12) }), today);
    assert.deepEqual(errors.legs, [undefined, undefined, 'This flight is before the one above it']);
  });

  it('allows two flights on the same day', () => {
    assert.deepEqual(validateTripFormFields(withRow(1, { date: d(10) }), today), {});
  });

  it('flags a past date, a missing date and unchosen airports', () => {
    assert.deepEqual(validateTripFormFields(withRow(0, { date: d(-1) }), today).legs?.[0], 'Departure date cannot be in the past.');
    assert.deepEqual(validateTripFormFields(withRow(0, { date: '' }), today).legs?.[0], 'Departure date is required.');
    assert.deepEqual(validateTripFormFields(withRow(0, { origin: '' }), today).legs?.[0], 'Choose an origin airport from the list.');
    assert.deepEqual(validateTripFormFields(withRow(0, { destination: 'X' }), today).legs?.[0], 'Choose a destination airport from the list.');
    assert.match(
      validateTripFormFields(withRow(2, { date: d(MAX_DATE_DAYS_OUT + 1) }), today).legs?.[2] ?? '',
      /more than 359 days/,
    );
  });

  it('checks the hotel stay only when tracking hotels', () => {
    assert.equal(
      validateTripFormFields({ ...base, hotelCheckOut: d(10) }, today).hotelCheckOut,
      'Check-out must be after check-in.',
    );
    assert.equal(validateTripFormFields({ ...base, hotelCheckIn: '' }, today).hotelCheckIn, 'Check-in date is required.');
    assert.deepEqual(validateTripFormFields({ ...base, hotelEnabled: false, hotelCity: '', hotelCheckIn: '' }, today), {});
  });

  it('validates hotel check-in and check-out on one-way trips when hotel tracking is enabled', () => {
    const oneWay = {
      name: 'San Diego · May 10',
      origin: 'SFO',
      destination: 'SAN',
      isRoundTrip: false,
      tripType: 'one_way' as const,
      departDate: d(10),
      returnDate: '',
      flightEnabled: true,
      hotelEnabled: true,
      hotelCity: 'San Diego',
      hotelCheckIn: d(10),
      hotelCheckOut: d(13),
    };
    assert.deepEqual(validateTripFormFields(oneWay, today), {});
    assert.equal(
      validateTripFormFields({ ...oneWay, hotelCheckIn: '' }, today).hotelCheckIn,
      'Check-in date is required.',
    );
    assert.equal(
      validateTripFormFields({ ...oneWay, hotelCheckOut: d(10) }, today).hotelCheckOut,
      'Check-out must be after check-in.',
    );
    assert.deepEqual(
      validateTripFormFields({ ...oneWay, hotelEnabled: false, hotelCity: '', hotelCheckIn: '', hotelCheckOut: '' }, today),
      {},
    );
  });
});

describe('setLegRow', () => {
  const rows = [
    { origin: 'SFO', destination: 'BER', date: '2027-08-20' },
    { origin: 'BER', destination: 'MUC', date: '2027-08-25' },
  ];

  it('the next row leaves from where this one lands', () => {
    const next = setLegRow(rows, 0, { ...rows[0], destination: 'CDG' });
    assert.deepEqual(next[1], { origin: 'CDG', destination: 'MUC', date: '2027-08-25' });
  });

  it('fills an empty From below', () => {
    const empty = [rows[0], { origin: '', destination: '', date: '2027-08-25' }];
    assert.equal(setLegRow(empty, 0, { ...rows[0], destination: 'LHR' })[1].origin, 'LHR');
  });

  it('leaves a From the traveler changed alone', () => {
    const own = [rows[0], { ...rows[1], origin: 'PRG' }];
    assert.equal(setLegRow(own, 0, { ...rows[0], destination: 'CDG' })[1].origin, 'PRG');
  });

  it('changes nothing below when only the date or From changes', () => {
    const next = setLegRow(rows, 0, { ...rows[0], origin: 'OAK', date: '2027-08-21' });
    assert.equal(next[1], rows[1]);
  });

  it('the last row has nothing below to follow it', () => {
    const next = setLegRow(rows, 1, { ...rows[1], destination: 'VIE' });
    assert.deepEqual(next, [rows[0], { ...rows[1], destination: 'VIE' }]);
  });
});

describe('pickTripDate', () => {
  const max = '2028-04-24';
  it('takes the departure, then the return', () => {
    assert.deepEqual(pickTripDate('depart', '2027-05-10', '', '', max), { departDate: '2027-05-10', returnDate: '', next: 'return' });
    assert.deepEqual(pickTripDate('return', '2027-05-17', '2027-05-10', '', max), { departDate: '2027-05-10', returnDate: '2027-05-17', next: null });
  });

  it('keeps the length of a trip whose departure moves past its return', () => {
    assert.deepEqual(pickTripDate('depart', '2027-05-20', '2027-05-10', '2027-05-13', max), { departDate: '2027-05-20', returnDate: '2027-05-23', next: 'return' });
  });

  it('reads a day on or before the departure, or a return with no departure, as a new departure', () => {
    for (const [iso, depart] of [['2027-05-05', '2027-05-10'], ['2027-05-10', '2027-05-10'], ['2027-05-05', '']]) {
      assert.deepEqual(pickTripDate('return', iso, depart, '2027-05-13', max), { departDate: iso, returnDate: '', next: 'return' });
    }
  });
});

test('nightsLabel counts nights and is empty without a stay', () => {
  assert.equal(nightsLabel('2027-05-10', '2027-05-17'), '7 nights');
  assert.equal(nightsLabel('2027-05-10', '2027-05-11'), '1 night');
  assert.equal(nightsLabel('2027-05-10', ''), '');
  assert.equal(nightsLabel('2027-05-10', '2027-05-10'), '');
});

test('alertPayload: any drop, a price, and a price kept while off', () => {
  const on = { enabled: true, type: 'trip_total' as const };
  assert.deepEqual(alertPayload({ ...on, price: '' }), { threshold_type: 'trip_total', threshold_value: 0, notify_without_threshold: true, email_enabled: true });
  assert.deepEqual(alertPayload({ ...on, price: '0' }).notify_without_threshold, true);
  assert.equal(alertPayload({ ...on, price: '185,25' }).threshold_value, 185.25);
  assert.equal(alertPayload({ ...on, price: '1,850' }).threshold_value, 1850);
  // Off, with something in the field that isn't a price: the saved one stays.
  assert.equal(alertPayload({ ...on, enabled: false, price: '12.' }, '1500').threshold_value, 1500);
  assert.equal(alertPayload({ ...on, enabled: false, price: '' }, '1500').threshold_value, 0);
  assert.deepEqual(alertPayload({ enabled: false, type: 'hotel_total', price: '640.5' }), { threshold_type: 'hotel_total', threshold_value: 640.5, notify_without_threshold: false, email_enabled: false });
});

test('openingStep: the return waits for a departure', () => {
  assert.equal(openingStep('return', ''), 'depart');
  assert.equal(openingStep('return', '2027-05-10'), 'return');
  assert.equal(openingStep('depart', ''), 'depart');
});

test('untrackedAlertNote: only for an alert on a side the trip does not track', () => {
  assert.equal(untrackedAlertNote('hotel_total', true, false), "This trip doesn't track hotels, so this alert won't go off.");
  assert.equal(untrackedAlertNote('flight_total', false, true), "This trip doesn't track flights, so this alert won't go off.");
  assert.equal(untrackedAlertNote('hotel_total', false, true), null);
  assert.equal(untrackedAlertNote('trip_total', true, false), null);
});

test('airline text that fits no one airline stops the save, only while flights are tracked', () => {
  const values = {
    name: 'Maui', origin: 'SFO', destination: 'OGG', isRoundTrip: false, departDate: todayIso(), returnDate: '',
    flightEnabled: true, hotelEnabled: false, hotelCity: '',
  };
  const error = (extra: object) => validateTripFormFields({ ...values, ...extra }, todayIso()).airlines;
  assert.match(error({ airlineText: 'aegean' }) ?? '', /two-letter code/);
  assert.equal(error({ airlineText: 'united' }), undefined);
  assert.equal(error({ airlineText: ' ' }), undefined);
  assert.equal(error({ airlineText: 'aegean', flightEnabled: false }), undefined);
});

const FORM: TripFormValues = {
  name: 'Maui', origin: 'SFO', destination: 'OGG', isRoundTrip: false, departDate: todayIso(), returnDate: '',
  flightEnabled: true, hotelEnabled: false, hotelCity: '',
};

test('an alert price that is not a price stops the form, unless the alert is off', () => {
  const error = (price: string, enabled = true) => {
    const form = { ...FORM, alert: { enabled, type: 'trip_total' as const, price } };
    return validateTripFormFields(form, FORM.departDate).alertPrice;
  };
  for (const fine of ['', '0', '2500', '185,25', '1,850']) assert.equal(error(fine), undefined, fine);
  assert.equal(error('1.850,25'), 'Enter a price above $0, or leave it blank');
  assert.equal(error('100000000'), 'Enter a price up to $99,999,999');
  assert.equal(error('12.', false), undefined);
});

test('a round trip or one-way needs two different airports', () => {
  for (const isRoundTrip of [true, false]) {
    const values = {
      name: 'Maui', origin: 'SFO', destination: ' sfo', isRoundTrip, departDate: '2027-05-04', returnDate: '2027-05-10',
      flightEnabled: true, hotelEnabled: false, hotelCity: '',
    };
    const errors = validateTripFormFields(values, '2027-05-01');
    assert.equal(errors.origin, undefined);
    assert.equal(errors.destination, 'Pick two different airports');
    assert.equal(validateTripFormFields({ ...values, destination: 'OGG' }, '2027-05-01').destination, undefined);
  }
});
