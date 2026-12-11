require('./_setup-rn-mocks.cjs');

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { PurchaseRecord, MarkBoughtButton } = require('../aurora/purchase-record.tsx');
const { MarkBoughtSheet } = require('../aurora/mark-bought-sheet.tsx');
const { TripCard } = require('../aurora/trip-card.tsx');
const { TripActionSheet } = require('../aurora/trip-action-sheet.tsx');
const { PriceChart } = require('../aurora/price-chart.tsx');

function render(Component, props) {
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(React.createElement(ThemeProvider, null, React.createElement(Component, props)));
  });
  return r;
}
const byTestId = (r, type, id) => r.root.findAll((n) => n.type === type && n.props.testID === id);
const pressable = (r, id) => byTestId(r, 'rn-pressable', id)[0];
const texts = (r) =>
  r.root
    .findAllByType('rn-text')
    .map((n) => [].concat(n.props.children).join(''));

const FLIGHT_PURCHASE = {
  id: 'p1',
  kind: 'flight',
  price: '512.00',
  purchased_on: '2026-12-09',
  label: 'UA670 / UA702',
  offer_key: 'f1:x',
  created_at: '2026-12-10T12:00:00Z',
};
const HOTEL_PURCHASE = { ...FLIGHT_PURCHASE, id: 'p2', kind: 'hotel', price: '976.50', label: 'The Grand' };

describe('PurchaseRecord', () => {
  it('shows the record line and reports Undo', () => {
    let undone = 0;
    const r = render(PurchaseRecord, { purchase: FLIGHT_PURCHASE, onUndo: () => undone++, undoing: false });
    assert.equal(byTestId(r, 'rn-view', 'purchase-record-flight').length, 1);
    assert.ok(texts(r).includes('Flights bought Dec 9 · $512 · UA670 / UA702'));
    assert.ok(texts(r).includes('Undo'));
    assert.equal(
      pressable(r, 'purchase-undo-flight').props.accessibilityLabel,
      'Undo: Flights bought Dec 9 · $512 · UA670 / UA702',
    );
    TestRenderer.act(() => pressable(r, 'purchase-undo-flight').props.onPress());
    assert.equal(undone, 1);
  });

  it('words a hotel and disables Undo while one is in flight', () => {
    const r = render(PurchaseRecord, { purchase: HOTEL_PURCHASE, onUndo: () => {}, undoing: true });
    assert.ok(texts(r).includes('Hotel booked Dec 9 · $976.50 · The Grand'));
    assert.equal(pressable(r, 'purchase-undo-hotel').props.disabled, true);
  });
});

describe('MarkBoughtButton', () => {
  for (const [kind, label] of [
    ['flight', 'I bought these flights'],
    ['hotel', 'I booked this hotel'],
  ]) {
    it(`reads "${label}" and reports the press`, () => {
      let pressed = 0;
      const r = render(MarkBoughtButton, { kind, onPress: () => pressed++ });
      assert.ok(texts(r).includes(label));
      TestRenderer.act(() => pressable(r, `mark-bought-${kind}`).props.onPress());
      assert.equal(pressed, 1);
    });
  }
});

describe('MarkBoughtSheet', () => {
  const today = '2026-12-10';
  const request = { kind: 'flight', initial: { label: 'UA670 / UA702', price: '512', date: today } };

  it('is hidden without a request', () => {
    const r = render(MarkBoughtSheet, { request: null, today, submitting: false, onSubmit: () => {}, onCancel: () => {} });
    assert.equal(r.root.findAllByType('rn-modal')[0].props.visible, false);
  });

  it('opens prefilled from the pick with the flights copy', () => {
    const r = render(MarkBoughtSheet, { request, today, submitting: false, onSubmit: () => {}, onCancel: () => {} });
    assert.equal(r.root.findAllByType('rn-modal')[0].props.visible, true);
    const t = texts(r);
    for (const want of ['Mark flights as bought', 'Flights', 'Paid', 'Date', 'Mark bought', 'Cancel']) {
      assert.ok(t.includes(want), want);
    }
    assert.equal(byTestId(r, 'rn-textinput', 'mark-bought-label-input')[0].props.value, 'UA670 / UA702');
    assert.equal(byTestId(r, 'rn-textinput', 'mark-bought-price-input')[0].props.value, '512');
    assert.equal(pressable(r, 'mark-bought-date-input').props.accessibilityValue.text.length > 0, true);
  });

  it('uses the hotel copy', () => {
    const r = render(MarkBoughtSheet, {
      request: { kind: 'hotel', initial: { label: 'The Grand', price: '976.50', date: today } },
      today,
      submitting: false,
      onSubmit: () => {},
      onCancel: () => {},
    });
    const t = texts(r);
    for (const want of ['Mark hotel as booked', 'Hotel', 'Mark booked']) assert.ok(t.includes(want), want);
  });

  it('submits the edited name and price', () => {
    const submitted = [];
    const r = render(MarkBoughtSheet, {
      request,
      today,
      submitting: false,
      onSubmit: (form) => submitted.push(form),
      onCancel: () => {},
    });
    TestRenderer.act(() => byTestId(r, 'rn-textinput', 'mark-bought-label-input')[0].props.onChangeText('Alaska'));
    TestRenderer.act(() => byTestId(r, 'rn-textinput', 'mark-bought-price-input')[0].props.onChangeText('$498.5x'));
    TestRenderer.act(() => pressable(r, 'mark-bought-submit').props.onPress());
    assert.deepEqual(submitted, [{ label: 'Alaska', price: '498.5', date: today }]);
  });

  it('does not submit an invalid form and says why', () => {
    const submitted = [];
    const r = render(MarkBoughtSheet, {
      request: { kind: 'flight', initial: { label: '', price: '', date: today } },
      today,
      submitting: false,
      onSubmit: (form) => submitted.push(form),
      onCancel: () => {},
    });
    TestRenderer.act(() => pressable(r, 'mark-bought-submit').props.onPress());
    assert.deepEqual(submitted, []);
    assert.equal(byTestId(r, 'rn-text', 'mark-bought-label-input-error').length, 1);
    assert.equal(byTestId(r, 'rn-text', 'mark-bought-price-input-error').length, 1);
  });

  it('shows an error only once its field is touched or submit is tried, tied to its input', () => {
    const r = render(MarkBoughtSheet, {
      request: { kind: 'flight', initial: { label: '', price: '', date: today } },
      today,
      submitting: false,
      onSubmit: () => {},
      onCancel: () => {},
    });
    const errorOf = (id) => byTestId(r, 'rn-text', `${id}-error`);
    const input = (id) => byTestId(r, 'rn-textinput', id)[0];
    assert.equal(errorOf('mark-bought-label-input').length, 0, 'untouched: no error yet');
    assert.equal(errorOf('mark-bought-price-input').length, 0);

    TestRenderer.act(() => input('mark-bought-price-input').props.onChangeText('0'));
    assert.equal(errorOf('mark-bought-price-input').length, 1, 'touched and invalid');
    assert.equal(errorOf('mark-bought-label-input').length, 0, 'the untouched field stays quiet');
    // The error announces itself once, as an alert, rather than as a hint on the input too.
    const [priceError] = errorOf('mark-bought-price-input');
    assert.equal(priceError.props.accessibilityRole, 'alert');
    assert.equal(priceError.props.accessibilityLiveRegion, 'polite');
    assert.equal(input('mark-bought-price-input').props.accessibilityHint, undefined);

    TestRenderer.act(() => input('mark-bought-price-input').props.onChangeText('12'));
    assert.equal(errorOf('mark-bought-price-input').length, 0, 'fixed');

    TestRenderer.act(() => pressable(r, 'mark-bought-submit').props.onPress());
    assert.equal(errorOf('mark-bought-label-input').length, 1, 'submit shows the rest');
    assert.equal([].concat(errorOf('mark-bought-label-input')[0].props.children).join(''), 'Name what you bought (up to 200 characters)');
  });

  it('locks Cancel and the backdrop while the mark is submitting', () => {
    let cancelled = 0;
    const r = render(MarkBoughtSheet, { request, today, submitting: true, onSubmit: () => {}, onCancel: () => cancelled++ });
    assert.equal(pressable(r, 'mark-bought-cancel').props.disabled, true);
    TestRenderer.act(() => pressable(r, 'mark-bought-backdrop').props.onPress());
    TestRenderer.act(() => r.root.findAllByType('rn-modal')[0].props.onRequestClose());
    assert.equal(cancelled, 0);
  });

  it('reports Cancel', () => {
    let cancelled = 0;
    const r = render(MarkBoughtSheet, { request, today, submitting: false, onSubmit: () => {}, onCancel: () => cancelled++ });
    TestRenderer.act(() => pressable(r, 'mark-bought-cancel').props.onPress());
    assert.equal(cancelled, 1);
  });
});

describe('TripCard purchases', () => {
  const base = {
    id: 't1',
    name: 'Maui',
    origin_airport: 'SFO',
    destination_code: 'OGG',
    depart_date: '2027-02-01',
    return_date: '2027-02-08',
    status: 'active',
    track_flights: true,
    track_hotels: true,
    total_price: '1500.00',
    last_refreshed: new Date().toISOString(),
    purchases: [],
  };
  const totalText = (r) => [].concat(byTestId(r, 'rn-text', 'trip-card-total')[0].props.children).join('');

  it('shows no chip and the total with nothing bought', () => {
    const r = render(TripCard, { trip: base, onPress: () => {} });
    assert.equal(texts(r).includes('Flights bought'), false);
    assert.equal(totalText(r), '$1,500');
  });

  it('chips a bought side and keeps the remaining total', () => {
    const r = render(TripCard, {
      trip: { ...base, track_flights: false, total_price: '976.00', purchases: [FLIGHT_PURCHASE] },
      onPress: () => {},
    });
    assert.ok(texts(r).includes('Flights bought'));
    assert.equal(totalText(r), '$976');
  });

  it('shows what was paid once everything is booked', () => {
    const r = render(TripCard, {
      trip: {
        ...base,
        track_flights: false,
        track_hotels: false,
        total_price: null,
        purchases: [HOTEL_PURCHASE, FLIGHT_PURCHASE],
      },
      onPress: () => {},
    });
    const t = texts(r);
    assert.ok(t.indexOf('Flights bought') < t.indexOf('Hotel booked'), 'flight chip first, as the API order is ignored');
    assert.ok(t.indexOf('Flights bought') >= 0);
    assert.equal(totalText(r), 'Booked · $1,488.50');
  });
});

describe('TripActionSheet on a fully booked trip', () => {
  const trip = {
    id: 't1',
    name: 'Maui',
    origin_airport: 'SFO',
    destination_code: 'OGG',
    depart_date: '2027-02-01',
    status: 'active',
    track_flights: false,
    track_hotels: false,
    purchases: [FLIGHT_PURCHASE],
  };
  const handlers = { onClose() {}, onRefresh() {}, onToggleStatus() {}, onEdit() {}, onDelete() {} };

  it('hides Refresh, which the API refuses with nothing left to track', () => {
    const r = render(TripActionSheet, { trip, ...handlers });
    assert.equal(byTestId(r, 'rn-pressable', 'trip-action-refresh').length, 0);
    assert.equal(byTestId(r, 'rn-pressable', 'trip-action-edit').length, 1);
  });

  it('keeps Refresh while a side is still tracked', () => {
    const r = render(TripActionSheet, { trip: { ...trip, track_hotels: true }, ...handlers });
    assert.equal(byTestId(r, 'rn-pressable', 'trip-action-refresh').length, 1);
  });
});

describe('PriceChart purchase marker', () => {
  const points = [
    { day: '2026-12-05', label: 'Dec 5', total: 900, hotel: 900, minFlight: 0, selectedHotel: 950 },
    { day: '2026-12-09', label: 'Dec 9', total: 880, hotel: 880, minFlight: 0, selectedHotel: 940 },
    { label: 'Now', total: 870, hotel: 870, minFlight: 0, selectedHotel: 930 },
  ];
  function renderChart(markers) {
    let r;
    TestRenderer.act(() => {
      r = TestRenderer.create(
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(PriceChart, { points, nowLabel: 'Now $930', view: 'total', markers }),
        ),
      );
    });
    const measured = r.root.findAll((n) => n.type === 'rn-view' && typeof n.props.onLayout === 'function');
    TestRenderer.act(() => {
      measured[0].props.onLayout({ nativeEvent: { layout: { width: 320 } } });
    });
    return r;
  }

  const xOf = (r) => byTestId(r, 'svg-line', 'chart-marker-flight')[0].props.x1;
  const dotXs = (r) => r.root.findAllByType('svg-circle').map((c) => c.props.cx);
  const markerLabel = (r) => byTestId(r, 'rn-text', 'chart-marker-label-flight')[0];

  it('draws a line on the purchase day with its label inside the plot', () => {
    const r = renderChart([{ kind: 'flight', day: '2026-12-09', label: 'Flights bought · $512' }]);
    const [line] = byTestId(r, 'svg-line', 'chart-marker-flight');
    assert.ok(line, 'marker line drawn');
    assert.equal(line.props.x1, line.props.x2);
    assert.ok(markerLabel(r), 'label drawn in the plot');
    assert.ok(texts(r).includes('Flights bought · $512'));
  });

  it('gives a purchase on a day with no check its own slot between the checks', () => {
    const between = renderChart([{ kind: 'flight', day: '2026-12-07', label: 'Flights bought · $512' }]);
    const plain = renderChart([]);
    // Dec 5, Dec 9 and Now still carry the hotel line's dots: the slot plots nothing.
    assert.equal(dotXs(between).length, dotXs(plain).length);
    assert.ok(texts(between).includes('Dec 7'), 'the slot is labelled with its date');
    const [first, second] = dotXs(between);
    assert.ok(xOf(between) > first && xOf(between) < second, 'marker sits between Dec 5 and Dec 9');
  });

  it('clamps a purchase before the chart to its first day', () => {
    const before = renderChart([{ kind: 'flight', day: '2026-11-01', label: 'Flights bought · $512' }]);
    const first = renderChart([{ kind: 'flight', day: '2026-12-05', label: 'Flights bought · $512' }]);
    assert.equal(xOf(before), xOf(first));
  });

  it('stacks the labels of two purchases on the same day so they do not overlap', () => {
    const r = renderChart([
      { kind: 'flight', day: '2026-12-09', label: 'Flights bought · $512' },
      { kind: 'hotel', day: '2026-12-09', label: 'Hotel booked · $1,488' },
    ]);
    const styleOf = (kind) =>
      Object.assign({}, ...[].concat(byTestId(r, 'rn-text', `chart-marker-label-${kind}`)[0].props.style).filter(Boolean));
    const flight = styleOf('flight');
    const hotel = styleOf('hotel');
    // Same line, same side: only the height tells them apart.
    assert.equal(xOf(r), byTestId(r, 'svg-line', 'chart-marker-hotel')[0].props.x1);
    assert.equal(flight.right, hotel.right);
    assert.ok(hotel.bottom - flight.bottom >= 14, 'the second label sits a line above the first');
  });

  it('keeps the label inside the plot at the right edge', () => {
    const r = renderChart([{ kind: 'flight', day: '2026-12-10', label: 'Flights bought · $512' }]);
    const style = Object.assign({}, ...[].concat(markerLabel(r).props.style).filter(Boolean));
    // Anchored by its right edge to the line, so it grows into the plot.
    assert.equal(style.left, undefined);
    assert.ok(style.right >= 0);
  });
});
