require('./_setup-rn-mocks.cjs');

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { PairVerdictCard } = require('../aurora/pair-verdict-card.tsx');

function render(props) {
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(
      React.createElement(ThemeProvider, null, React.createElement(PairVerdictCard, props)),
    );
  });
  return r;
}
function texts(r) {
  return r.root.findAllByType('rn-text').map((n) => [n.props.children].flat(Infinity).join(''));
}
const byTestId = (r, id) =>
  r.root.findAll((n) => n.props.testID === id && typeof n.type === 'string');

function verdict(overrides = {}) {
  return {
    kind: 'trip',
    action: 'buy_now',
    chip: 'Buy now',
    line: 'Lowest in 23 days',
    detail: 'Flights are below the usual $1,480 to $1,900',
    current: '1371.00',
    low: '1371.00',
    high: '1540.00',
    since: '2026-11-16T20:00:00Z',
    ...overrides,
  };
}
const base = { flightLabel: 'Delta 9:00 nonstop', hotelLabel: 'Hotel Lumen' };

const { verdictLook } = require('../aurora/pair-verdict-card.tsx');
const { lightTokens, darkTokens } = require('../../lib/theme/index.tsx');

describe('verdictLook', () => {
  it('fills buy now with go and a high price with hold, all with on-status text', () => {
    for (const t of [lightTokens, darkTokens]) {
      assert.deepEqual(verdictLook(t.color, 'buy_now'), { bg: t.color.go, fg: t.color.onStatus, ring: null });
      for (const action of ['wait', 'above_low']) {
        assert.deepEqual(verdictLook(t.color, action), { bg: t.color.hold, fg: t.color.onStatus, ring: null });
      }
    }
  });

  it('keeps ink text on soft and on the go-ringed surface', () => {
    const c = lightTokens.color;
    for (const action of ['learning', 'typical']) {
      assert.deepEqual(verdictLook(c, action), { bg: c.soft, fg: c.ink, ring: null });
    }
    assert.deepEqual(verdictLook(c, 'good_price'), { bg: c.surface, fg: c.ink, ring: c.go });
  });
});

describe('PairVerdictCard', () => {
  it("shows the API's words, what they are about, and the gauge", () => {
    const r = render({ ...base, verdict: verdict() });
    assert.deepEqual(texts(r), [
      'Buy now',
      'Lowest in 23 days',
      'Delta 9:00 nonstop + Hotel Lumen',
      'Low $1,371',
      'since Nov 16',
      'High $1,540',
      'Flights are below the usual $1,480 to $1,900',
    ]);
  });

  it('gives every kind words and a glyph, never colour alone', () => {
    for (const [action, icon] of [
      ['buy_now', 'ArrowDown'],
      ['good_price', 'ArrowDown'],
      ['wait', 'ArrowUp'],
      ['above_low', 'ArrowUp'],
      ['typical', 'Minus'],
      ['learning', 'Clock'],
    ]) {
      const r = render({ ...base, verdict: verdict({ action, chip: `chip ${action}` }) });
      assert.ok(texts(r).includes(`chip ${action}`));
      assert.equal(r.root.findAll((n) => n.type === 'rn-icon' && n.props.name === icon).length, 1, action);
    }
  });

  it("exposes today's price through the gauge label", () => {
    const r = render({ ...base, verdict: verdict({ current: '1490.00' }) });
    const gauge = byTestId(r, 'verdict-gauge')[0];
    assert.ok(gauge.findAll((n) => n.props.accessibilityLabel === 'Now $1,490').length > 0);
  });

  it('leaves the gauge out until the low and high differ', () => {
    assert.equal(byTestId(render({ ...base, verdict: verdict({ high: '1371.00' }) }), 'verdict-gauge').length, 0);
    const waiting = verdict({ chip: null, line: 'Waiting for the first check', detail: null, current: null, low: null, high: null });
    const r = render({ ...base, hotelLabel: null, verdict: waiting });
    assert.deepEqual(texts(r), ['Waiting for the first check', 'Delta 9:00 nonstop']);
  });

  it("does not show the last pick's verdict while a new pick is being priced", () => {
    const r = render({ ...base, verdict: verdict(), updating: true });
    assert.deepEqual(texts(r), [
      'Updating',
      "Checking your new pick's price",
      'Delta 9:00 nonstop + Hotel Lumen',
      'This usually takes under 30 seconds.',
    ]);
  });

  it('asks the assistant from the card', () => {
    let asked = 0;
    const r = render({ ...base, verdict: verdict(), asks: [{ label: 'Should I book now?', onPress: () => asked++ }] });
    const [button] = r.root.findAll((n) => n.type === 'rn-pressable' && n.props.accessibilityLabel === 'Should I book now?');
    TestRenderer.act(() => button.props.onPress());
    assert.equal(asked, 1);
  });
});
