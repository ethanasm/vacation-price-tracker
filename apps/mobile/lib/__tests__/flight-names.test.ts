import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { arrivalDays, flightsLabel, priceCovers, type LegBoard, type TripLegDetail } from '../leg-board';

const board = (options: unknown[], extra: Partial<LegBoard> = {}) => ({ stale: false, options, ...extra }) as LegBoard;
const leg = (fields: Partial<TripLegDetail>) => ({ id: 'leg', picked_key: null, picked_label: null, ...fields }) as TripLegDetail;

describe('flightsLabel', () => {
  const nameOf = (code: string) => ({ LH: 'Lufthansa', OS: 'Austrian', TP: 'TAP Portugal' })[code] ?? code;
  const flown = (label: string, code: string) => ({
    key: label,
    label,
    price: '1446.00',
    price_kind: 'from',
    stops: 0,
    carriers: [code],
  });
  const legOf = (id: string, label: string, code: string, extra: Partial<LegBoard> = {}) =>
    leg({ id, picked_key: label, picked_label: label, board: board([flown(label, code)], extra) });

  it('names each flight with its airline', () => {
    assert.equal(flightsLabel([legOf('a', 'LH459', 'LH'), legOf('b', 'OS73', 'OS')], nameOf), 'Lufthansa LH459 + Austrian OS73');
  });

  it('names one airline once', () => {
    assert.equal(flightsLabel([legOf('a', 'TP238', 'TP'), legOf('b', 'TP237', 'TP')], nameOf), 'TAP Portugal TP238 + TP237');
  });

  it('names nothing while a flight is unknown', () => {
    assert.equal(flightsLabel([], nameOf), null);
    assert.equal(flightsLabel([legOf('a', 'LH459', 'LH'), leg({ id: 'b', board: null })], nameOf), null);
    // A return listed for another outbound is not this trip's flight.
    const stale = leg({ id: 'b', board: board([flown('OS73', 'OS')], { stale: true }) });
    assert.equal(flightsLabel([legOf('a', 'LH459', 'LH'), stale], nameOf), null);
  });
});

describe('arrivalDays', () => {
  it('counts the days between takeoff and landing', () => {
    assert.equal(arrivalDays('2027-08-25T14:00:00', '2027-08-26T09:35:00'), '+1');
    assert.equal(arrivalDays('2027-08-31T23:00:00', '2027-09-02T06:00:00'), '+2');
    assert.equal(arrivalDays('2027-08-25T00:30:00', '2027-08-24T18:00:00'), '-1');
  });

  it('says nothing on the same day or without a time', () => {
    assert.equal(arrivalDays('2027-08-25T14:00:00', '2027-08-25T18:00:00'), null);
    assert.equal(arrivalDays(null, '2027-08-25T18:00:00'), null);
    assert.equal(arrivalDays('2027-08-25T14:00:00', '6:00 PM'), null);
  });
});

describe('priceCovers', () => {
  it('names the cabin and the travelers', () => {
    assert.equal(priceCovers('business', 2), 'Business, total for 2 adults');
    assert.equal(priceCovers('premium_economy', 1), 'Premium economy, total for 1 adult');
    assert.equal(priceCovers(null, null), 'Economy, total for 1 adult');
    assert.equal(priceCovers('suite', 3), 'suite, total for 3 adults');
  });
});
