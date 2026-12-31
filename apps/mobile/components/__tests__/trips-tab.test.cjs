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
const setWidth = (width, fontScale = 1) => {
  RN.useWindowDimensions = () => ({ width, height: 800, scale: 2, fontScale });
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

  it('puts Actions under the dates at accessibility text sizes, not over them', () => {
    const wrapper = (r) => {
      let node = byTestId(r, 'rn-pressable', 'trip-card-actions')[0].parent;
      while (node.type !== 'rn-view') node = node.parent;
      return styleOf(node);
    };
    assert.equal(wrapper(render(TripCard, { trip, onPress: () => {}, onActions: () => {} })).position, 'absolute');
    setWidth(402, 2.143);
    assert.notEqual(wrapper(render(TripCard, { trip, onPress: () => {}, onActions: () => {} })).position, 'absolute');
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

describe('TripCard with its verdict', () => {
  const verdict = {
    kind: 'trip',
    action: 'above_low',
    chip: 'Above its low',
    line: '$601 above the Dec 10 low of $3,820',
    detail: 'Steady since Fri',
    points: [
      { day: '2026-12-09', price: 4200 },
      { day: '2026-12-10', price: 3820 },
      { day: '2026-12-11', price: 4421 },
    ],
    spark_label: 'Trip total, last 3 days: low $3,820, high $4,421, now $4,421',
  };

  for (const layout of ['stacked', 'line']) {
    it(`puts the verdict under a ${layout} row, in the same card`, () => {
      const r = render(TripCard, { trip, verdict, layout, onPress: () => {}, onActions: () => {} });
      const t = texts(r);
      assert.ok(t.indexOf('Dec 20 – Dec 26') < t.indexOf(verdict.line), 'the verdict comes after the row');
      for (const words of [verdict.chip, verdict.line, verdict.detail]) assert.ok(t.includes(words));
      assert.equal(byTestId(r, 'rn-view', 'trip-sparkline-t1').length, 1);
      // Outside the trip-card pressable and the Actions button, each its own control.
      const card = byTestId(r, 'rn-pressable', 'trip-card');
      assert.equal(card.length, 1);
      assert.equal(card[0].findAll((n) => n.props.testID === 'trip-verdict-t1').length, 0);
      assert.equal(byTestId(r, 'rn-pressable', 'trip-card-actions').length, 1);
    });
  }

  it('opens the trip and reads as one element', () => {
    let opened = 0;
    const r = render(TripCard, { trip, verdict, onPress: () => opened++, onActions: () => {} });
    const [line] = byTestId(r, 'rn-pressable', 'trip-verdict-t1');
    assert.equal(
      line.props.accessibilityLabel,
      `Above its low. ${verdict.line}. Steady since Fri. ${verdict.spark_label}.`,
    );
    TestRenderer.act(() => line.props.onPress());
    assert.equal(opened, 1);
  });

  it('shows a verdict without a chip or sparkline as its words alone', () => {
    const waiting = { ...verdict, action: 'learning', chip: null, detail: null, points: [], spark_label: null };
    const r = render(TripCard, { trip, verdict: waiting, onPress: () => {} });
    assert.ok(texts(r).includes(waiting.line));
    assert.equal(byTestId(r, 'rn-view', 'trip-sparkline-t1').length, 0);
  });

  it('adds nothing without a verdict', () => {
    const r = render(TripCard, { trip, onPress: () => {} });
    assert.equal(byTestId(r, 'rn-pressable', 'trip-verdict-t1').length, 0);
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
    // The card slides, not the Modal: a sliding Modal drags its scrim along.
    assert.equal(modal.props.animationType, 'fade');
    assert.ok(flat(r.root.findByType('rn-animated-view').props.style).transform);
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
