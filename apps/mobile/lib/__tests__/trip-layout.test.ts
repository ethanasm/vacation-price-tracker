import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Purchase } from '../api/client';
import { nothingLeftToTrack } from '../purchases';
import {
  pickLabel,
  sideRowCount,
  tripDateRange,
  tripFacts,
  tripLayout,
  tripNights,
  stayNights,
  type TripLayoutInput,
} from '../trip-layout';
import type { WidthClass } from '../layout/width-class';

const purchase = (kind: 'flight' | 'hotel'): Purchase =>
  ({ id: kind, kind, price: '100', label: kind, purchased_on: '2026-12-01' }) as unknown as Purchase;

// The thin-trip shapes from the redesign's Review Focus 2, as trip fields.
const SHAPES = {
  'round trip, both sides': { track_flights: true, track_hotels: true, hotel_prefs: {}, purchases: [] },
  'one-way': { track_flights: true, track_hotels: true, hotel_prefs: {}, purchases: [] },
  'flights-only': { track_flights: true, track_hotels: false, hotel_prefs: null, purchases: [] },
  'hotel-only': { track_flights: false, track_hotels: true, hotel_prefs: {}, purchases: [] },
  'flights bought': { track_flights: true, track_hotels: true, hotel_prefs: {}, purchases: [purchase('flight')] },
  'all booked': {
    track_flights: true,
    track_hotels: true,
    hotel_prefs: {},
    purchases: [purchase('flight'), purchase('hotel')],
  },
  'no prices yet': { track_flights: true, track_hotels: true, hotel_prefs: {}, purchases: [] },
} as const;

const layoutFor = (shape: keyof typeof SHAPES, widthClass: WidthClass) => {
  const trip = SHAPES[shape];
  const input: TripLayoutInput = {
    widthClass,
    nothingLeft: nothingLeftToTrack({ ...trip, purchases: [...trip.purchases] }),
    sideRows: sideRowCount({ ...trip, purchases: [...trip.purchases] }),
  };
  return tripLayout(input);
};

const WIDTHS: WidthClass[] = ['compact', 'medium', 'expanded', 'wide'];

describe('tripLayout thin-trip shapes', () => {
  for (const shape of Object.keys(SHAPES) as (keyof typeof SHAPES)[]) {
    for (const w of WIDTHS) {
      it(`${shape} at ${w} has no empty column or panel`, () => {
        const l = layoutFor(shape, w);
        // A right offers column only exists when there are offers to put in it.
        if (l.offersColumn !== null) assert.ok(l.panels.includes('offers'));
        // Pick beside verdict only when there is a verdict.
        if (l.pickBesideVerdict) assert.ok(l.panels.includes('verdict'));
        // Sides panel only with rows; two columns only with exactly two rows.
        const rows = sideRowCount({ ...SHAPES[shape], purchases: [...SHAPES[shape].purchases] });
        assert.equal(l.panels.includes('sides'), rows > 0);
        if (l.sidesColumns === 2) assert.equal(rows, 2);
      });
    }
  }

  it('all booked shows what was paid and the records only', () => {
    const l = layoutFor('all booked', 'expanded');
    assert.deepEqual(l.panels, ['pick', 'sides']);
    assert.equal(l.offersColumn, null);
    assert.equal(l.pickBesideVerdict, false);
    assert.equal(l.sidesColumns, 2);
  });

  it('flights-only and hotel-only keep one side row', () => {
    for (const shape of ['flights-only', 'hotel-only'] as const) {
      const l = layoutFor(shape, 'medium');
      assert.deepEqual(l.panels, ['pick', 'verdict', 'sides', 'chart', 'offers']);
      assert.equal(l.sidesColumns, 1);
    }
  });

  it('flights bought keeps the record beside the hotel side', () => {
    assert.equal(sideRowCount({ ...SHAPES['flights bought'], purchases: [purchase('flight')] }), 2);
    assert.equal(layoutFor('flights bought', 'medium').sidesColumns, 2);
  });

  it('drops the sides panel when nothing is tracked or bought', () => {
    const l = tripLayout({ widthClass: 'compact', nothingLeft: false, sideRows: 0 });
    assert.deepEqual(l.panels, ['pick', 'verdict', 'chart', 'offers']);
  });
});

describe('tripLayout width classes', () => {
  it('moves offers to a right column from expanded (500, then 540)', () => {
    assert.equal(layoutFor('round trip, both sides', 'compact').offersColumn, null);
    assert.equal(layoutFor('round trip, both sides', 'medium').offersColumn, null);
    assert.equal(layoutFor('round trip, both sides', 'expanded').offersColumn, 500);
    assert.equal(layoutFor('round trip, both sides', 'wide').offersColumn, 540);
  });

  it('puts pick beside verdict and two sides in a row from medium', () => {
    const compact = layoutFor('round trip, both sides', 'compact');
    assert.equal(compact.pickBesideVerdict, false);
    assert.equal(compact.sidesColumns, 1);
    const medium = layoutFor('round trip, both sides', 'medium');
    assert.equal(medium.pickBesideVerdict, true);
    assert.equal(medium.sidesColumns, 2);
  });
});

describe('trip band facts', () => {
  it('words a date range in the same and across months', () => {
    assert.equal(tripDateRange('2026-12-20', '2026-12-26'), 'Dec 20 to 26');
    assert.equal(tripDateRange('2027-03-27', '2027-04-05'), 'Mar 27 to Apr 5');
    assert.equal(tripDateRange('2027-01-09', null), 'Jan 9');
    assert.equal(tripDateRange(null, '2027-01-09'), '');
    assert.equal(tripDateRange('2027-13-09', null), '');
    assert.equal(tripDateRange('2027-01-09', 'soon'), 'Jan 9');
  });

  it('counts nights for round trips only', () => {
    assert.equal(tripNights('2026-12-20', '2026-12-26'), 6);
    assert.equal(tripNights('2026-12-20', '2026-12-20'), 1);
    assert.equal(tripNights('2026-12-20', null), null);
    assert.equal(tripNights('2026-12-20', 'nope'), null);
  });

  it('lists dates, nights and adults, leaving nights out of a one-way trip', () => {
    assert.deepEqual(tripFacts({ depart_date: '2026-12-20', return_date: '2026-12-26', adults: 2 }), [
      'Dec 20 to 26',
      '6 nights',
      '2 adults',
    ]);
    assert.deepEqual(tripFacts({ depart_date: '2027-01-09', return_date: null }), ['Jan 9', '1 adult']);
    assert.deepEqual(tripFacts({ depart_date: '2027-01-09', return_date: '2027-01-10', adults: 1 }), [
      'Jan 9 to 10',
      '1 night',
      '1 adult',
    ]);
  });

  it('counts the stay from the hotel check-in and check-out when set', () => {
    const trip = { depart_date: '2027-05-04', return_date: '2027-05-18' };
    assert.equal(stayNights(trip), 14);
    assert.equal(stayNights({ ...trip, hotel_prefs: { check_in: '2027-05-05', check_out: '2027-05-10' } }), 5);
    assert.equal(stayNights({ ...trip, hotel_prefs: { check_in: '2027-05-05', check_out: null } }), 14);
    assert.equal(stayNights({ depart_date: '2027-05-04', return_date: null }), null);
  });

  it('reads "<n> flights" in place of nights on a multi-city trip', () => {
    const legs = [
      { origin: 'SFO', destination: 'NRT' },
      { origin: 'NRT', destination: 'KIX' },
      { origin: 'KIX', destination: 'SFO' },
    ];
    assert.deepEqual(tripFacts({ depart_date: '2027-05-04', return_date: '2027-05-18', adults: 1, legs }), [
      'May 4 to 18',
      '3 flights',
      '1 adult',
    ]);
    // A plain round trip keeps its nights.
    assert.deepEqual(
      tripFacts({ depart_date: '2027-05-04', return_date: '2027-05-18', adults: 1, legs: [legs[0], { origin: 'NRT', destination: 'SFO' }] }),
      ['May 4 to 18', '14 nights', '1 adult'],
    );
  });

  it('names the tracked sides in the pick label', () => {
    assert.equal(pickLabel(true, true), 'Your pick, flights and hotel');
    assert.equal(pickLabel(true, false), 'Your pick, flights');
    assert.equal(pickLabel(false, true), 'Your pick, hotel');
    assert.equal(pickLabel(false, false), 'Your pick');
  });

  it('treats a missing trip as tracking flights', () => {
    assert.equal(sideRowCount(null), 1); // flights default to tracked
  });
});
