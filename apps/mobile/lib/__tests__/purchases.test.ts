import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ChartPoint } from '../aurora';
import type { Purchase } from '../api/client';
import { ApiError, NetworkError } from '../api/errors';
import {
  MARK_COPY,
  MARK_FAILED_TITLE,
  MARKED_MESSAGE,
  UNDO_FAILED_TITLE,
  undoLine,
  UNDONE_MESSAGE,
  PURCHASE_MIN_DATE,
  boughtChip,
  boughtSides,
  closesMarkSheet,
  orderedPurchases,
  buildPurchaseBody,
  bookedCardTotal,
  everythingBookedLine,
  formatMoney,
  isUndoGone,
  markerLabelPlacement,
  markPrefill,
  marksLine,
  markableSides,
  nothingLeftToTrack,
  paidTotal,
  priceInput,
  purchaseChipLabel,
  purchaseDayLabel,
  purchaseFor,
  purchaseMarkerIndex,
  purchaseMarkerLabel,
  purchaseRecordLine,
  syncTrackingSwitches,
  validatePurchaseForm,
  withPurchaseSlots,
  typedPrice,
} from '../purchases';

const purchase = (kind: 'flight' | 'hotel', price: string, extra: Partial<Purchase> = {}): Purchase => ({
  id: `p-${kind}`,
  kind,
  price,
  purchased_on: '2026-12-09',
  label: kind === 'flight' ? 'UA670 / UA702' : 'The Grand',
  offer_key: null,
  created_at: '2026-12-10T12:00:00Z',
  ...extra,
});

describe('copy', () => {
  it('matches the web copy word for word', () => {
    assert.deepEqual(MARK_COPY.flight, {
      button: 'I bought these flights',
      title: 'Mark flights as bought',
      field: 'Flights',
      submit: 'Mark bought',
    });
    assert.deepEqual(MARK_COPY.hotel, {
      button: 'I booked this hotel',
      title: 'Mark hotel as booked',
      field: 'Hotel',
      submit: 'Mark booked',
    });
    assert.equal(MARKED_MESSAGE.flight, "Flights marked as bought. They're no longer tracked.");
    assert.equal(MARKED_MESSAGE.hotel, 'Hotel marked as booked. Hotels are no longer tracked.');
    assert.equal(UNDONE_MESSAGE.flight, 'Flights are tracked again.');
    assert.equal(UNDONE_MESSAGE.hotel, 'Hotels are tracked again.');
    assert.equal(MARK_FAILED_TITLE, 'Failed to mark as bought');
    assert.equal(UNDO_FAILED_TITLE, 'Failed to undo');
    assert.equal(purchaseChipLabel('flight'), 'Flights bought');
    assert.equal(purchaseChipLabel('hotel'), 'Hotel booked');
  });
});

describe('formatMoney', () => {
  it('drops the cents when whole and keeps two places otherwise', () => {
    assert.equal(formatMoney('1488.00'), '$1,488');
    assert.equal(formatMoney('1488.5'), '$1,488.50');
    assert.equal(formatMoney(1488.5), '$1,488.50');
    assert.equal(formatMoney('512'), '$512');
    assert.equal(formatMoney('0.99'), '$0.99');
    assert.equal(formatMoney('100000.00'), '$100,000');
    assert.equal(formatMoney('1234567.891'), '$1,234,567.89');
  });

  it('reads a non-number as zero rather than printing NaN', () => {
    assert.equal(formatMoney('abc'), '$0');
  });
});

describe('purchaseDayLabel', () => {
  it('is Mon D', () => {
    assert.equal(purchaseDayLabel('2026-12-09'), 'Dec 9');
    assert.equal(purchaseDayLabel('2027-01-31'), 'Jan 31');
  });

  it('passes a malformed date through', () => {
    assert.equal(purchaseDayLabel('soon'), 'soon');
  });
});

describe('record, marker and booked lines', () => {
  it('words the record line per side', () => {
    assert.equal(purchaseRecordLine(purchase('flight', '512.00')), 'Flights bought Dec 9 · $512 · UA670 / UA702');
    assert.equal(purchaseRecordLine(purchase('hotel', '976.50')), 'Hotel booked Dec 9 · $976.50 · The Grand');
  });

  it('words the chart marker per side', () => {
    assert.equal(purchaseMarkerLabel(purchase('flight', '512.00')), 'Flights bought · $512');
    assert.equal(purchaseMarkerLabel(purchase('hotel', '976.50')), 'Hotel booked · $976.50');
  });

  it('sums what was paid in cents', () => {
    assert.equal(paidTotal([purchase('flight', '0.10'), purchase('hotel', '0.20')]), 0.3);
    assert.equal(paidTotal([]), 0);
    assert.equal(
      everythingBookedLine([purchase('flight', '512.00'), purchase('hotel', '976.50')]),
      "Everything's booked · $1,488.50 paid",
    );
    assert.equal(bookedCardTotal([purchase('flight', '512.00'), purchase('hotel', '976.00')]), 'Booked · $1,488');
  });
});

describe('purchaseFor and boughtSides', () => {
  it('finds the purchase for a side', () => {
    const ps = [purchase('hotel', '1.00')];
    assert.equal(purchaseFor(ps, 'hotel')?.id, 'p-hotel');
    assert.equal(purchaseFor(ps, 'flight'), null);
    assert.equal(purchaseFor(undefined, 'flight'), null);
  });

  it('says which sides are bought', () => {
    assert.deepEqual(boughtSides([purchase('flight', '1.00')]), { flight: true, hotel: false });
    assert.deepEqual(boughtSides(undefined), { flight: false, hotel: false });
  });
});

describe('nothingLeftToTrack', () => {
  it('is true when every side is bought or never tracked', () => {
    const both = [purchase('flight', '1.00'), purchase('hotel', '1.00')];
    assert.equal(nothingLeftToTrack({ track_flights: false, track_hotels: false, purchases: both }), true);
    // Flights-only trip whose flights are bought.
    assert.equal(
      nothingLeftToTrack({ track_flights: false, track_hotels: false, purchases: [purchase('flight', '1.00')] }),
      true,
    );
  });

  it('counts a bought side as untracked even when its stored flag is stale', () => {
    assert.equal(
      nothingLeftToTrack({ track_flights: true, track_hotels: false, purchases: [purchase('flight', '1.00')] }),
      true,
    );
  });

  it('is false while a side is still tracked, or when nothing was bought', () => {
    assert.equal(
      nothingLeftToTrack({ track_flights: false, track_hotels: true, purchases: [purchase('flight', '1.00')] }),
      false,
    );
    assert.equal(nothingLeftToTrack({ track_flights: false, track_hotels: false, purchases: [] }), false);
    assert.equal(nothingLeftToTrack({ track_flights: false, track_hotels: false }), false);
    assert.equal(nothingLeftToTrack(null), false);
  });
});

describe('markableSides', () => {
  it('offers each tracked side that has no purchase', () => {
    assert.deepEqual(markableSides({ trackFlights: true, trackHotels: true }, []), ['flight', 'hotel']);
    assert.deepEqual(markableSides({ trackFlights: true, trackHotels: false }, undefined), ['flight']);
    assert.deepEqual(markableSides({ trackFlights: false, trackHotels: true }, [purchase('flight', '1.00')]), [
      'hotel',
    ]);
    // A stale tracked flag with a purchase already recorded is not offered twice.
    assert.deepEqual(markableSides({ trackFlights: true, trackHotels: false }, [purchase('flight', '1.00')]), []);
  });
});

describe('markPrefill and priceInput', () => {
  it('starts from the pick: its label, its price and today', () => {
    assert.deepEqual(markPrefill('UA670 / UA702', '512.00', '2026-12-10'), {
      label: 'UA670 / UA702',
      price: '512',
      date: '2026-12-10',
    });
    assert.deepEqual(markPrefill(null, undefined, '2026-12-10'), { label: '', price: '', date: '2026-12-10' });
  });

  it('writes a price the way the user would type it', () => {
    assert.equal(priceInput('976.50'), '976.50');
    assert.equal(priceInput('976.5'), '976.50');
    assert.equal(priceInput('976'), '976');
    assert.equal(priceInput(null), '');
    // No pick: the hero's $0 is not a price to prefill.
    assert.equal(priceInput(0), '');
    assert.equal(priceInput('0.00'), '');
    assert.equal(priceInput(1488), '1488');
    assert.equal(priceInput('n/a'), '');
  });
});

describe('validatePurchaseForm', () => {
  const today = '2026-12-10';
  const ok = { label: 'The Grand', price: '976.50', date: today };

  it('accepts a valid form', () => {
    assert.deepEqual(validatePurchaseForm(ok, today), {});
    assert.deepEqual(validatePurchaseForm({ ...ok, date: PURCHASE_MIN_DATE }, today), {});
    // Tomorrow: the server's timezone slack.
    assert.deepEqual(validatePurchaseForm({ ...ok, date: '2026-12-11' }, today), {});
  });

  it('says what is wrong in the web copy', () => {
    assert.deepEqual(validatePurchaseForm({ label: '', price: '', date: '' }, today), {
      label: 'Name what you bought (up to 200 characters)',
      price: 'Enter what you paid, up to $100,000',
      date: 'Pick a date from 2020 to today',
    });
    assert.equal(validatePurchaseForm({ ...ok, price: '100000.01' }, today).price, 'Enter what you paid, up to $100,000');
    assert.equal(validatePurchaseForm({ ...ok, label: 'x'.repeat(201) }, today).label, 'Name what you bought (up to 200 characters)');
  });

  it('needs a name of 1 to 200 characters', () => {
    assert.ok(validatePurchaseForm({ ...ok, label: '  ' }, today).label);
    assert.ok(validatePurchaseForm({ ...ok, label: 'x'.repeat(201) }, today).label);
    assert.equal(validatePurchaseForm({ ...ok, label: ` ${'x'.repeat(200)} ` }, today).label, undefined);
  });

  it('needs a price over 0, at most 100000, with at most 2 decimals', () => {
    for (const price of ['', '0', '0.00', 'abc', '.', '100000.01', '12.345', '12.', '.5']) {
      assert.ok(validatePurchaseForm({ ...ok, price }, today).price, price);
    }
    for (const price of ['0.01', '100000', '12.3', '12.30']) {
      assert.equal(validatePurchaseForm({ ...ok, price }, today).price, undefined, price);
    }
  });

  it('accepts a dollar sign, thousands separators and spaces, as on web', () => {
    for (const price of ['$1,488', '1,488', '$1,488.50', ' $ 1,488 ', '$100,000']) {
      assert.equal(validatePurchaseForm({ ...ok, price }, today).price, undefined, price);
    }
    for (const price of ['$', '$100,000.01', '1,488.505', '$-5']) {
      assert.ok(validatePurchaseForm({ ...ok, price }, today).price, price);
    }
  });

  it('needs a date from 2020-01-01 to tomorrow', () => {
    assert.ok(validatePurchaseForm({ ...ok, date: '' }, today).date);
    assert.ok(validatePurchaseForm({ ...ok, date: '2019-12-31' }, today).date);
    assert.ok(validatePurchaseForm({ ...ok, date: '2026-12-12' }, today).date);
    assert.ok(validatePurchaseForm({ ...ok, date: '2026-13-01' }, today).date);
  });
});

describe('buildPurchaseBody', () => {
  it('sends the trimmed name, the price to the cent, the date and the pick key', () => {
    assert.deepEqual(
      buildPurchaseBody('hotel', { label: ' The Grand ', price: '976.5', date: '2026-12-09' }, 'h1:the grand'),
      { kind: 'hotel', price: '976.50', purchased_on: '2026-12-09', label: 'The Grand', offer_key: 'h1:the grand' },
    );
  });

  it('sends a formatted price as plain digits', () => {
    assert.equal(buildPurchaseBody('hotel', { label: 'The Grand', price: '$1,488.5', date: '2026-12-09' }, null).price, '1488.50');
    assert.equal(buildPurchaseBody('hotel', { label: 'The Grand', price: '1,488', date: '2026-12-09' }, null).price, '1488.00');
  });

  it('leaves offer_key out when there was no pick', () => {
    assert.deepEqual(buildPurchaseBody('flight', { label: 'Alaska', price: '512', date: '2026-12-09' }, null), {
      kind: 'flight',
      price: '512.00',
      purchased_on: '2026-12-09',
      label: 'Alaska',
    });
  });
});

describe('a typed price', () => {
  it('reads a comma before the cents as the decimal point, and any other as a separator', () => {
    const sent = (price: string) => buildPurchaseBody('hotel', { label: 'Eviva', price, date: '2026-12-09' }, null).price;
    assert.deepEqual(['185,25', '185,5', '1,850.25', '1,850'].map(sent), ['185.25', '185.50', '1850.25', '1850.00']);
    assert.equal(typedPrice('$1,850.25 USD'), '1,850.25');
  });
});

describe('closesMarkSheet', () => {
  const problem = (slug: string) => `https://vacation-price-tracker.dev/problems/${slug}`;

  it('closes the sheet when the trip changed elsewhere: already bought, side not tracked, any conflict', () => {
    assert.equal(closesMarkSheet(new ApiError(409, 'Conflict', 'Flights are already bought', problem('already-bought'))), true);
    assert.equal(
      closesMarkSheet(new ApiError(422, 'Unprocessable', 'This trip does not track hotels', problem('side-not-tracked'))),
      true,
    );
    assert.equal(closesMarkSheet(new ApiError(409, 'Conflict', 'The trip changed', problem('conflict'))), true);
    assert.equal(closesMarkSheet(new ApiError(409, 'Conflict')), true);
  });

  it('keeps the sheet and what was typed on a refused input or a failure worth retrying', () => {
    assert.equal(closesMarkSheet(new ApiError(422, 'Unprocessable', 'price: bad', problem('validation-error'))), false);
    assert.equal(closesMarkSheet(new ApiError(422, 'Unprocessable')), false);
    assert.equal(closesMarkSheet(new ApiError(500, 'Server Error')), false);
    assert.equal(closesMarkSheet(new ApiError(404, 'Not Found')), false);
    assert.equal(closesMarkSheet(new NetworkError()), false);
    assert.equal(closesMarkSheet(new Error('boom')), false);
  });
});

describe('orderedPurchases', () => {
  it('lists flights before the hotel, whatever order the API sent', () => {
    const hotelFirst = [purchase('hotel', '1.00'), purchase('flight', '2.00')];
    assert.deepEqual(orderedPurchases(hotelFirst).map((p) => p.kind), ['flight', 'hotel']);
    assert.deepEqual(orderedPurchases(undefined), []);
  });
});

describe('isUndoGone', () => {
  it('is true only for an API 404', () => {
    assert.equal(isUndoGone(new ApiError(404, 'Not Found', 'Purchase not found')), true);
    assert.equal(isUndoGone(new ApiError(409, 'Conflict')), false);
    assert.equal(isUndoGone(new NetworkError()), false);
    assert.equal(isUndoGone(undefined), false);
  });
});

describe('syncTrackingSwitches', () => {
  const none = { flight: false, hotel: false };

  it('turns a side off once it is bought, and on again once its purchase is undone', () => {
    assert.deepEqual(
      syncTrackingSwitches(none, { flight: true, hotel: false }, { flight: true, hotel: true }),
      { flight: false, hotel: true },
    );
    assert.deepEqual(
      syncTrackingSwitches({ flight: false, hotel: true }, none, { flight: true, hotel: false }),
      { flight: true, hotel: true },
    );
  });

  it("leaves the user's own switch alone when nothing about the purchases changed", () => {
    const enabled = { flight: false, hotel: true };
    assert.equal(syncTrackingSwitches(none, none, enabled), enabled);
    assert.equal(
      syncTrackingSwitches({ flight: true, hotel: false }, { flight: true, hotel: false }, enabled),
      enabled,
    );
  });
});

describe('withPurchaseSlots on the Now point', () => {
  it('a purchase made today adds no slot beside Now', () => {
    const base = { total: 1, hotel: 0, minFlight: 1 };
    const points: ChartPoint[] = [
      { ...base, day: '2026-12-06', label: 'Dec 6' },
      { ...base, nowDay: '2026-12-08', label: 'Now' },
    ];
    assert.equal(withPurchaseSlots(points, ['2026-12-08']), points);
    assert.equal(withPurchaseSlots(points, ['2026-12-07']).length, 3);
    assert.equal(purchaseMarkerIndex(points, '2026-12-08'), 1);
  });
});

describe('withPurchaseSlots', () => {
  const row = (day?: string) => ({ ...(day ? { day } : {}), label: day ?? 'Now', total: 1, hotel: 1, minFlight: 0 });
  const points = [row('2026-12-05'), row('2026-12-09'), row()];

  it('gives a purchase on a day with no check its own empty slot, in date order', () => {
    const out = withPurchaseSlots(points, ['2026-12-07']);
    assert.deepEqual(out.map((p) => p.day ?? 'Now'), ['2026-12-05', '2026-12-07', '2026-12-09', 'Now']);
    assert.deepEqual(out[1], { day: '2026-12-07', label: 'Dec 7', total: 0, hotel: 0, minFlight: 0, empty: true });
  });

  it('puts a purchase after the last check before Now', () => {
    assert.deepEqual(
      withPurchaseSlots(points, ['2026-12-10']).map((p) => p.day ?? 'Now'),
      ['2026-12-05', '2026-12-09', '2026-12-10', 'Now'],
    );
  });

  it('adds nothing for a purchase on a charted day, before the chart, or on a chart with no days', () => {
    assert.equal(withPurchaseSlots(points, ['2026-12-09']), points);
    assert.equal(withPurchaseSlots(points, ['2026-11-01']), points);
    assert.equal(withPurchaseSlots(points, []), points);
    const nowOnly = [row()];
    assert.equal(withPurchaseSlots(nowOnly, ['2026-12-09']), nowOnly);
  });

  it('adds one slot for two purchases on the same day', () => {
    assert.equal(withPurchaseSlots(points, ['2026-12-07', '2026-12-07']).length, 4);
  });
});

describe('purchaseMarkerIndex', () => {
  const points = [
    { day: '2026-12-01', routeHistory: 300 },
    { day: '2026-12-05' },
    { day: '2026-12-07', empty: true },
    { day: '2026-12-09' },
    {},
  ];

  it('sits on the purchase day', () => {
    assert.equal(purchaseMarkerIndex(points, '2026-12-05'), 1);
    assert.equal(purchaseMarkerIndex(points, '2026-12-07'), 2);
    assert.equal(purchaseMarkerIndex(points, '2026-12-09'), 3);
  });

  it("is clamped to the chart's first day", () => {
    assert.equal(purchaseMarkerIndex(points, '2020-01-01'), 0);
  });

  it('sits on Now when the chart has no days, and is left out when nothing is plotted', () => {
    assert.equal(purchaseMarkerIndex([{}], '2026-12-04'), 0);
    assert.equal(purchaseMarkerIndex([], '2026-12-04'), null);
  });

  it('falls back to the next day when the slot was not added', () => {
    assert.equal(purchaseMarkerIndex(points, '2026-12-08'), 3);
    assert.equal(purchaseMarkerIndex(points, '2026-12-10'), 4);
  });
});

describe('markerLabelPlacement', () => {
  const plotBottom = 18;

  it('sits at the foot of the plot, clear of the Now badge in the top-right corner', () => {
    // Bought today: the marker is at the right edge, right under the badge.
    const today = markerLabelPlacement(316, 320, 0, plotBottom);
    assert.equal('top' in today, false);
    assert.deepEqual(today, { right: 8, bottom: 22 });
  });

  it('reads rightward from a line in the left half and leftward in the right half', () => {
    assert.deepEqual(markerLabelPlacement(100, 320, 0, plotBottom), { left: 104, bottom: 22 });
    assert.deepEqual(markerLabelPlacement(200, 320, 0, plotBottom), { right: 124, bottom: 22 });
    assert.deepEqual(markerLabelPlacement(330, 320, 0, plotBottom), { right: 0, bottom: 22 });
  });

  it('climbs a line for each later marker', () => {
    assert.equal(markerLabelPlacement(100, 320, 1, plotBottom).bottom, 38);
    assert.equal(markerLabelPlacement(100, 320, 2, plotBottom).bottom, 54);
    // Larger text makes the labels taller, so the step grows with them.
    assert.equal(markerLabelPlacement(100, 320, 1, plotBottom, 1.3).bottom, 22 + 16 * 1.3);
  });
});

describe("the redesigned trip page's words", () => {
  it('says what was paid and what stays tracked', () => {
    assert.equal(boughtChip(purchase('hotel', '1488.50')), 'Bought Dec 9 · $1,488.50');
    assert.equal(marksLine(['flight']), 'No booking is made. Flights stay tracked.');
    assert.equal(marksLine(['hotel']), 'No booking is made. The hotel stays tracked.');
    assert.equal(marksLine([]), 'No booking is made. Price checks stop for this trip.');
    assert.match(undoLine('hotel', 'on'), /any cancellation reminders\. Price checks resume\./);
    assert.match(undoLine('flight', 'paused'), /This trip stays paused\./);
  });

  it('sends the deadline with the hotel', () => {
    const cancellation = { date: '2027-09-18', time: '18:00', time_zone: 'Europe/Berlin', remind: false, revision: null };
    const form = { label: 'Eviva', price: '538', date: '2026-12-10' };
    assert.deepEqual(buildPurchaseBody('hotel', form, null, cancellation).cancellation, cancellation);
    assert.equal('cancellation' in buildPurchaseBody('hotel', form, null, null), false);
  });
});
