require('./_setup-rn-mocks.cjs');

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const RN = require('react-native');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { TripCard } = require('../aurora/trip-card.tsx');
const { TripActionSheet } = require('../aurora/trip-action-sheet.tsx');

const originalDims = RN.useWindowDimensions;
afterEach(() => {
  RN.useWindowDimensions = originalDims;
});
const setWidth = (width) => {
  RN.useWindowDimensions = () => ({ width, height: 800, scale: 2, fontScale: 1 });
};

const el = (Component, props) => React.createElement(ThemeProvider, null, React.createElement(Component, props));
function render(Component, props) {
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(el(Component, props));
  });
  return r;
}
const byTestId = (r, type, id) => r.root.findAll((n) => n.type === type && n.props.testID === id);
const texts = (r) => r.root.findAllByType('rn-text').map((n) => [].concat(n.props.children).join(''));
const flat = (style) => RN.StyleSheet.flatten([].concat(style).flat(Infinity));
const styleOf = (node) => flat(typeof node.props.style === 'function' ? node.props.style({ pressed: false }) : node.props.style);

const trip = {
  id: 't1',
  name: 'Hawaii Longer',
  origin_airport: 'SFO',
  destination_code: 'KOA',
  depart_date: '2026-12-20',
  return_date: '2026-12-26',
  status: 'active',
  track_flights: true,
  track_hotels: true,
  total_price: '4187.00',
  last_refreshed: new Date().toISOString(),
  purchases: [],
};

describe('TripCard', () => {
  it('has a labelled Actions button beside the trip-card pressable, which opens the sheet', () => {
    let actions = 0;
    let opened = 0;
    const r = render(TripCard, { trip, onPress: () => opened++, onActions: () => actions++ });
    const card = byTestId(r, 'rn-pressable', 'trip-card');
    assert.equal(card.length, 1);
    assert.equal(card[0].props.accessibilityLabel, 'Trip Hawaii Longer');
    const button = byTestId(r, 'rn-pressable', 'trip-card-actions');
    assert.equal(button.length, 1);
    assert.equal(button[0].props.accessibilityLabel, 'Actions for Hawaii Longer');
    assert.ok(texts(r).includes('Actions'));
    // A sibling of the card pressable, not nested inside it.
    assert.equal(card[0].findAll((n) => n.props.testID === 'trip-card-actions').length, 0);
    TestRenderer.act(() => button[0].props.onPress());
    assert.equal(actions, 1);
    assert.equal(opened, 0);
  });

  it('keeps the long press on the card', () => {
    let longPressed = 0;
    const r = render(TripCard, { trip, onPress: () => {}, onLongPress: () => longPressed++, onActions: () => {} });
    TestRenderer.act(() => byTestId(r, 'rn-pressable', 'trip-card')[0].props.onLongPress());
    assert.equal(longPressed, 1);
  });

  it('has no Actions button without onActions', () => {
    const r = render(TripCard, { trip, onPress: () => {} });
    assert.equal(byTestId(r, 'rn-pressable', 'trip-card-actions').length, 0);
  });

  it('stacks codes and total, then name, then dates when compact', () => {
    const r = render(TripCard, { trip, onPress: () => {}, onActions: () => {} });
    const t = texts(r);
    assert.ok(t.indexOf('SFO ↔ KOA') < t.indexOf('$4,187'));
    assert.ok(t.indexOf('$4,187') < t.indexOf('Hawaii Longer'));
    assert.ok(t.indexOf('Hawaii Longer') < t.indexOf('Dec 20 – Dec 26'));
    assert.equal(r.root.findAll((n) => n.type === 'rn-view' && n.props.importantForAccessibility === 'no-hide-descendants').length, 0);
  });

  it('draws one line with a pictogram tile from medium', () => {
    const r = render(TripCard, { trip, onPress: () => {}, onActions: () => {}, layout: 'line' });
    const t = texts(r);
    assert.ok(t.indexOf('SFO ↔ KOA') < t.indexOf('Hawaii Longer'));
    assert.ok(t.indexOf('Dec 20 – Dec 26') < t.indexOf('$4,187'), 'total after name and dates');
    assert.equal(r.root.findAll((n) => n.type === 'rn-view' && n.props.importantForAccessibility === 'no-hide-descendants').length, 1);
    assert.equal(styleOf(byTestId(r, 'rn-pressable', 'trip-card')[0]).flexDirection, 'row');
  });

  it('arrows a one-way trip and chips its status with words', () => {
    const r = render(TripCard, {
      trip: { ...trip, return_date: null, status: 'paused' },
      onPress: () => {},
    });
    const t = texts(r);
    // A no-break space ties the arrow to the code after it.
    assert.ok(t.includes('SFO →\u00a0KOA'));
    assert.ok(t.includes('Paused'));
  });

  it('gives a multi-city chain two lines that break between stops', () => {
    const legs = [
      { origin: 'SFO', destination: 'BER' },
      { origin: 'BER', destination: 'MUC' },
      { origin: 'MUC', destination: 'SFO' },
    ];
    const r = render(TripCard, { trip: { ...trip, legs }, onPress: () => {}, multiCity: true });
    const chain = 'SFO →\u00a0BER →\u00a0MUC →\u00a0SFO';
    assert.ok(texts(r).includes(chain));
    const node = r.root.findAll((n) => n.type === 'rn-text' && n.props.numberOfLines === 2 && [].concat(n.props.children).join('') === chain);
    assert.equal(node.length, 1);
  });

  it('shrinks a long chain in the line layout but keeps room for the name', () => {
    const r = render(TripCard, { trip, onPress: () => {}, layout: 'line' });
    const codes = r.root.findAll((n) => n.type === 'rn-text' && [].concat(n.props.children).join('') === 'SFO ↔ KOA');
    assert.equal(styleOf(codes[0]).flexShrink, 1);
    const name = r.root.findAll((n) => n.type === 'rn-text' && n.props.children === 'Hawaii Longer')[0];
    let column = name.parent;
    while (column && styleOf(column).flex !== 1) column = column.parent;
    assert.ok(column, 'name sits in a flex: 1 column');
    assert.ok(styleOf(column).minWidth >= 120, 'the name column has a floor');
  });
});

describe('TripCard with its insight (compact)', () => {
  const side = {
    kind: 'flight',
    action: 'above_low',
    chip: 'Above its low',
    line: '$601 above the Dec 10 low of $3,820',
    detail: 'Steady since Fri · Route fares typical · usually $3,050–$5,500 · via Google',
    points: [
      { day: '2026-12-09', price: 4200 },
      { day: '2026-12-10', price: 3820 },
      { day: '2026-12-11', price: 4421 },
    ],
    spark_label: 'Cheapest flights, last 3 days: low $3,820, high $4,421, now $4,421',
  };
  const insight = {
    trip_id: 't1',
    name: 'Hawaii Longer',
    depart_date: '2026-12-20',
    return_date: '2026-12-26',
    headline: 'Cheapest now $4,421',
    flights: side,
    hotels: null,
  };

  it('puts the trip\'s reads under the row, in the same card, without repeating the header', () => {
    const r = render(TripCard, { trip, insight, onPress: () => {}, onActions: () => {} });
    const t = texts(r);
    assert.ok(t.indexOf('Dec 20 – Dec 26') < t.indexOf('Cheapest flights'), 'reads come after the row');
    assert.ok(t.includes('Above its low'));
    assert.ok(t.includes('$601 above the Dec 10 low of $3,820'));
    assert.ok(t.includes('Steady since Fri · Route fares typical · usually $3,050–$5,500 · via Google'));
    assert.equal(byTestId(r, 'rn-view', 'insight-side-flight-t1').length, 1);
    // The row already shows the name, dates and total: no second name, no headline.
    assert.equal(t.filter((x) => x === 'Hawaii Longer').length, 1);
    assert.ok(!t.includes('Cheapest now $4,421'));
    // The trip-card pressable is unchanged, and the Actions button still sits outside it.
    const card = byTestId(r, 'rn-pressable', 'trip-card');
    assert.equal(card.length, 1);
    assert.equal(card[0].props.accessibilityLabel, 'Trip Hawaii Longer');
    assert.equal(card[0].findAll((n) => n.props.testID === 'insight-card-t1').length, 0);
  });

  it('opens the trip from the reads and speaks them as one element', () => {
    let opened = 0;
    const r = render(TripCard, { trip, insight, onPress: () => opened++, onActions: () => {} });
    const [rows] = byTestId(r, 'rn-pressable', 'insight-card-t1');
    assert.match(rows.props.accessibilityLabel, /^Hawaii Longer, Dec 20 – Dec 26\. Cheapest now \$4,421\. Cheapest flights: Above its low\./);
    TestRenderer.act(() => rows.props.onPress());
    assert.equal(opened, 1);
  });

  it('adds nothing for a trip with no side to read, or without an insight', () => {
    const booked = render(TripCard, { trip, insight: { ...insight, flights: null }, onPress: () => {} });
    assert.equal(byTestId(booked, 'rn-pressable', 'insight-card-t1').length, 0);
    const none = render(TripCard, { trip, onPress: () => {} });
    assert.equal(byTestId(none, 'rn-pressable', 'insight-card-t1').length, 0);
  });

  it('keeps the reads out of the one-line row used from medium', () => {
    const r = render(TripCard, { trip, insight, onPress: () => {}, onActions: () => {}, layout: 'line' });
    assert.equal(byTestId(r, 'rn-pressable', 'insight-card-t1').length, 0);
    assert.equal(byTestId(r, 'rn-pressable', 'trip-card-actions').length, 1);
  });
});

describe('TripActionSheet layout', () => {
  const handlers = { onClose() {}, onRefresh() {}, onToggleStatus() {}, onEdit() {}, onDelete() {} };
  const sheetStyle = (r) => flat(byTestId(r, 'rn-view', 'trip-action-sheet')[0].props.style);

  it('is a bottom sheet when compact and allows every orientation', () => {
    setWidth(390);
    const r = render(TripActionSheet, { trip, ...handlers });
    const modal = r.root.findByType('rn-modal');
    assert.equal(modal.props.visible, true);
    assert.equal(modal.props.animationType, 'slide');
    assert.ok(modal.props.supportedOrientations.includes('landscape-left'));
    assert.ok(modal.props.supportedOrientations.includes('landscape-right'));
    assert.ok(modal.props.supportedOrientations.includes('portrait'));
    assert.equal(sheetStyle(r).borderBottomWidth, 0);
  });

  it('stays open and re-lays out centred when a rotation widens the window', () => {
    setWidth(744);
    const r = render(TripActionSheet, { trip, ...handlers });
    setWidth(1133);
    TestRenderer.act(() => r.update(el(TripActionSheet, { trip, ...handlers })));
    const modal = r.root.findByType('rn-modal');
    assert.equal(modal.props.visible, true);
    assert.equal(modal.props.animationType, 'fade');
    assert.equal(sheetStyle(r).maxWidth, 520);
    assert.equal(byTestId(r, 'rn-pressable', 'trip-action-edit').length, 1);
  });

  it('closes from Cancel', () => {
    let closed = 0;
    const r = render(TripActionSheet, { trip, ...handlers, onClose: () => closed++ });
    TestRenderer.act(() => byTestId(r, 'rn-pressable', 'trip-action-cancel')[0].props.onPress());
    assert.equal(closed, 1);
  });
});
