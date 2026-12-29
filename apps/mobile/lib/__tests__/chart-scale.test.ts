import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { alertPrice, dayNumber, dayPositions, lowestPoint, withAlertPrice } from '../chart-scale';

const row = (day: string, total?: number) => ({ day, label: day, total });

describe('dayNumber', () => {
  it('counts days, across months and daylight saving', () => {
    assert.equal(dayNumber('2026-12-09') - dayNumber('2026-12-02'), 7);
    assert.equal(dayNumber('2026-11-02') - dayNumber('2026-10-31'), 2);
  });
});

describe('dayPositions', () => {
  it('puts days at their true distance', () => {
    assert.deepEqual(dayPositions(['2026-12-01', '2026-12-02', '2026-12-11']), [0, 0.1, 1]);
  });

  it('puts a point with no day a day after the last', () => {
    assert.deepEqual(dayPositions(['2026-12-01', '2026-12-02', undefined]), [0, 0.5, 1]);
    assert.deepEqual(dayPositions([undefined, undefined]), [0, 1]);
  });

  it('puts one day at the end and never runs backward', () => {
    assert.deepEqual(dayPositions(['2026-12-01']), [1]);
    assert.deepEqual(dayPositions([]), []);
    assert.deepEqual(dayPositions(['2026-12-01', '2026-12-03', '2026-12-02']), [0, 1, 1]);
  });
});

describe('lowestPoint', () => {
  const total = (r: { total?: number }) => r.total;

  it('finds the lowest price on the latest day it was seen', () => {
    const rows = [row('a', 300), row('b', 200), row('c'), row('d', 200), row('e', 250)];
    assert.deepEqual(lowestPoint(rows, total), { point: rows[3], value: 200 });
  });

  it('marks nothing on a flat line, one point or no prices', () => {
    assert.equal(lowestPoint([row('a', 200), row('b', 200)], total), null);
    assert.equal(lowestPoint([row('a', 200)], total), null);
    assert.equal(lowestPoint([row('a', 0), row('b')], total), null);
  });
});

describe('alertPrice', () => {
  const both = { trackFlights: true, trackHotels: true };
  const prefs = {
    threshold_type: 'trip_total',
    threshold_value: '15000.00',
    notify_without_threshold: false,
    email_enabled: true,
  };

  it('shows on the view it watches', () => {
    assert.equal(alertPrice({ notification_prefs: prefs }, 'total', both), 15000);
    assert.equal(alertPrice({ notification_prefs: prefs }, 'flight', both), null);
    assert.equal(alertPrice({ notification_prefs: { ...prefs, threshold_type: 'hotel_total' } }, 'hotel', both), 15000);
  });

  it('a trip total is the one tracked side price', () => {
    assert.equal(alertPrice({ notification_prefs: prefs }, 'flight', { trackFlights: true, trackHotels: false }), 15000);
  });

  it('is null when alerts are off, tell of any drop, or have no price', () => {
    assert.equal(alertPrice({}, 'total', both), null);
    assert.equal(alertPrice({ notification_prefs: { ...prefs, email_enabled: false } }, 'total', both), null);
    assert.equal(alertPrice({ notification_prefs: { ...prefs, notify_without_threshold: true } }, 'total', both), null);
    assert.equal(alertPrice({ notification_prefs: { ...prefs, threshold_value: 0 } }, 'total', both), null);
  });

  it('follows the adjusted alert once a side is bought', () => {
    const adjusted = { threshold_type: 'hotel_total', threshold_value: '2000', notify_without_threshold: false };
    const hotelOnly = { trackFlights: false, trackHotels: true };
    assert.equal(alertPrice({ notification_prefs: prefs, alert_adjustment: adjusted }, 'hotel', hotelOnly), 2000);
    const off = { threshold_type: null, threshold_value: null };
    assert.equal(alertPrice({ notification_prefs: prefs, alert_adjustment: off }, 'hotel', hotelOnly), null);
  });
});

describe('withAlertPrice', () => {
  it('stretches the range to hold a near alert price', () => {
    const [lo, hi] = withAlertPrice([15100, 15600], 15000);
    assert.ok(lo < 15000);
    assert.equal(hi, 15600);
    assert.ok(withAlertPrice([15100, 15600], 15800)[1] > 15800);
  });

  it('leaves a far one off, so the line is not squashed', () => {
    assert.deepEqual(withAlertPrice([15100, 15600], 5000), [15100, 15600]);
    assert.deepEqual(withAlertPrice([15100, 15600], null), [15100, 15600]);
  });
});
