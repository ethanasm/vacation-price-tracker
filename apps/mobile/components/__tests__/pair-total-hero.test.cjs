require('./_setup-rn-mocks.cjs');

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const RN = require('react-native');
const TestRenderer = require('react-test-renderer');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { PairSide, PairTotalHero } = require('../aurora/pair-total-hero.tsx');

function render(props, Component = PairTotalHero) {
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(React.createElement(ThemeProvider, null, React.createElement(Component, props)));
  });
  return r;
}
function texts(r) {
  return r.root.findAllByType('rn-text').map((n) => [n.props.children].flat(Infinity).join(''));
}
const byTestId = (r, id) =>
  r.root.findAll((n) => n.props.testID === id && typeof n.type === 'string');

const base = { total: 749, label: 'Your pick, flights and hotel', trend: null };

describe('PairTotalHero', () => {
  it('leads with the pair total under a label naming the tracked sides', () => {
    const r = render(base);
    assert.ok(texts(r).includes('Your pick, flights and hotel'));
    const total = byTestId(r, 'trip-detail-total-stat');
    assert.equal(total.length, 1);
    assert.equal([total[0].props.children].flat().join(''), '$749');
    assert.equal(total[0].props.accessibilityLabel, 'Trip total $749');
  });

  it("says beside the label that a new pick is being checked, and shows no change for the last pick's price", () => {
    const trend = { percent: '-2.5%', down: true };
    const known = render({ ...base, trend, checking: true });
    assert.ok(texts(known).includes("Checking today's price"));
    assert.equal(byTestId(known, 'pair-total-trend').length, 1);
    const last = render({ ...base, trend, checking: true, lastPicksPrice: true });
    assert.equal(byTestId(last, 'pair-total-trend').length, 0);
    const side = render({ kind: 'flight', price: 512, label: 'UA1', checking: true }, PairSide);
    assert.ok(texts(side).includes('Checking') && !texts(side).includes('$512'));
  });

  it('shows the change since the previous check in words beside an arrow', () => {
    const r = render({ ...base, trend: { percent: '-2.5%', down: true } });
    assert.equal(byTestId(r, 'pair-total-trend').length, 1);
    assert.ok(texts(r).includes('2.5% since the last check'));
    assert.equal(r.root.findAll((n) => n.type === 'rn-icon' && n.props.name === 'ArrowDown').length, 1);
    const up = render({ ...base, trend: { percent: '+1.0%', down: false } });
    assert.equal(up.root.findAll((n) => n.type === 'rn-icon' && n.props.name === 'ArrowUp').length, 1);
  });

  it('puts a side price under its name, uncut, at the accessibility text sizes', () => {
    const column = () => {
      const r = render({ kind: 'flight', price: 512, label: 'UA1' }, PairSide);
      const name = r.root.find((n) => n.type === 'rn-text' && [n.props.children].flat().join('') === 'UA1');
      const stacks = r.root.findAll((n) => typeof n.type === 'string' && RN.StyleSheet.flatten(n.props.style)?.flexDirection === 'column');
      return [stacks.length, name.props.numberOfLines];
    };
    assert.deepEqual(column(), [0, 2]);
    const original = RN.useWindowDimensions;
    RN.useWindowDimensions = () => ({ width: 402, height: 874, scale: 3, fontScale: 2 });
    try {
      assert.deepEqual(column(), [2, undefined]);
    } finally {
      RN.useWindowDimensions = original;
    }
  });

  it('omits the change when there is no previous check', () => {
    assert.equal(byTestId(render(base), 'pair-total-trend').length, 0);
  });

  it('reads the change out in words', () => {
    const r = render({ ...base, trend: { percent: '-2.5%', down: true } });
    const [chip] = byTestId(r, 'pair-total-trend');
    assert.equal(chip.props.accessibilityLabel, 'Down 2.5% since the previous check');
    const up = render({ ...base, trend: { percent: '+1.0%', down: false } });
    assert.equal(byTestId(up, 'pair-total-trend')[0].props.accessibilityLabel, 'Up 1.0% since the previous check');
  });

  it('shows a dash and a waiting line before the first check, keeping the total testID', () => {
    const r = render({ ...base, total: 0, waiting: true, trend: { percent: '-2.5%', down: true } });
    const [total] = byTestId(r, 'trip-detail-total-stat');
    assert.equal(total.props.children, '$ —');
    assert.ok(texts(r).includes('Waiting for the first check.'));
    assert.equal(byTestId(r, 'pair-total-trend').length, 0);
  });
});

describe('PairTotalHero with no prices', () => {
  it('shows a dash, not $0, and no change line when the total is unknown', () => {
    const r = render({ ...base, total: null, trend: { percent: '-2.5%', down: true } });
    const [total] = byTestId(r, 'trip-detail-total-stat');
    assert.equal(total.props.children, '$ —');
    assert.equal(total.props.accessibilityLabel, 'Trip total not known yet');
    assert.ok(!texts(r).includes('Waiting for the first check.'));
    assert.equal(byTestId(r, 'pair-total-trend').length, 0);
  });
});

describe('PairSide', () => {
  it('shows a dash for a side with no offer yet', () => {
    const r = render({ kind: 'flight', price: null, label: 'Your flight' }, PairSide);
    const [stat] = byTestId(r, 'trip-detail-flight-stat');
    assert.equal(stat.props.children, '—');
    assert.equal(stat.props.accessibilityLabel, 'Flight price not known yet, Your flight');
  });

  it('names the side and the pick, with the price under the flight stat testID', () => {
    const r = render({ kind: 'flight', price: 317, label: 'UA523' }, PairSide);
    assert.ok(texts(r).includes('Flights'));
    assert.ok(texts(r).includes('UA523'));
    const [stat] = byTestId(r, 'trip-detail-flight-stat');
    assert.equal(stat.props.children, '$317');
    assert.equal(byTestId(r, 'trip-detail-hotel-stat').length, 0);
  });

  it('uses the hotel stat testID for the hotel side and renders its action', () => {
    const action = React.createElement('rn-text', null, 'Mark it');
    const r = render({ kind: 'hotel', price: 432, label: 'KAMA', action }, PairSide);
    assert.ok(texts(r).includes('Hotel'));
    assert.equal(byTestId(r, 'trip-detail-hotel-stat').length, 1);
    assert.ok(texts(r).includes('Mark it'));
  });

  it('speaks each pick name with its price, since a long name wraps or is cut on screen', () => {
    const f = render({ kind: 'flight', price: 317, label: 'UA523' }, PairSide);
    assert.equal(byTestId(f, 'trip-detail-flight-stat')[0].props.accessibilityLabel, 'Flight $317, UA523');
    const h = render({ kind: 'hotel', price: 432, label: 'The Very Long Riverside Hotel And Spa' }, PairSide);
    assert.equal(
      byTestId(h, 'trip-detail-hotel-stat')[0].props.accessibilityLabel,
      'Hotel $432, The Very Long Riverside Hotel And Spa',
    );
  });
});
