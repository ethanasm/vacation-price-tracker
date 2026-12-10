require('./_setup-rn-mocks.cjs');

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { PairTotalHero } = require('../aurora/pair-total-hero.tsx');

function render(props) {
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(
      React.createElement(ThemeProvider, null, React.createElement(PairTotalHero, props)),
    );
  });
  return r;
}
function texts(r) {
  return r.root.findAllByType('rn-text').map((n) => [n.props.children].flat(Infinity).join(''));
}
const byTestId = (r, id) =>
  r.root.findAll((n) => n.props.testID === id && typeof n.type === 'string');

const base = {
  flight: 317,
  hotel: 432,
  total: 749,
  flightLabel: 'UA523',
  hotelLabel: 'KAMA',
  trend: null,
};

describe('PairTotalHero', () => {
  it('leads with the pair total under a Your pick label', () => {
    const r = render(base);
    const t = texts(r);
    assert.ok(t.includes('YOUR PICK'));
    const total = byTestId(r, 'trip-detail-total-stat');
    assert.equal(total.length, 1);
    assert.equal([total[0].props.children].flat().join(''), '$749');
  });

  it('breaks the total into the picked flight and hotel', () => {
    const r = render(base);
    const t = texts(r);
    assert.ok(t.includes('UA523'));
    assert.ok(t.includes('KAMA'));
    assert.equal(byTestId(r, 'trip-detail-flight-stat').length, 1);
    assert.equal(byTestId(r, 'trip-detail-hotel-stat').length, 1);
  });

  it('leaves the hotel out when it is not tracked', () => {
    const r = render({ ...base, hotelLabel: null, total: 317 });
    assert.equal(byTestId(r, 'trip-detail-hotel-stat').length, 0);
    assert.ok(!texts(r).includes('+'));
  });

  it('shows the change since the previous check beside the total', () => {
    const r = render({ ...base, trend: { percent: '-2.5%', down: true } });
    const chip = byTestId(r, 'pair-total-trend');
    assert.equal(chip.length, 1);
    assert.ok(texts(r).some((s) => s.includes('-2.5%')));
  });

  it('omits the change chip when there is no previous check', () => {
    assert.equal(byTestId(render(base), 'pair-total-trend').length, 0);
  });

  it('reads the change chip out in words', () => {
    const r = render({ ...base, trend: { percent: '-2.5%', down: true } });
    const [chip] = byTestId(r, 'pair-total-trend');
    assert.equal(chip.props.accessibilityLabel, 'Down 2.5% since the previous check');
    const up = render({ ...base, trend: { percent: '+1.0%', down: false } });
    assert.equal(byTestId(up, 'pair-total-trend')[0].props.accessibilityLabel, 'Up 1.0% since the previous check');
  });

  it('leaves the flight out of a hotel-only trip', () => {
    const r = render({ ...base, flightLabel: null, total: 432 });
    assert.equal(byTestId(r, 'trip-detail-flight-stat').length, 0);
    assert.equal(byTestId(r, 'trip-detail-hotel-stat').length, 1);
    assert.ok(!texts(r).includes('+'));
  });

  it('speaks each pick name with its price, since a long name is cut off on screen', () => {
    const r = render({ ...base, hotelLabel: 'The Very Long Riverside Hotel And Spa' });
    assert.equal(byTestId(r, 'trip-detail-flight-stat')[0].props.accessibilityLabel, 'Flight $317, UA523');
    assert.equal(
      byTestId(r, 'trip-detail-hotel-stat')[0].props.accessibilityLabel,
      'Hotel $432, The Very Long Riverside Hotel And Spa',
    );
  });
});
