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

/** All text inside the route line, flattening nested <Text> runs. */
function routeText(r) {
  const flat = (c) =>
    [c].flat(Infinity).map((x) => (x && typeof x === 'object' ? flat(x.props.children) : String(x ?? '')));
  const line = byTestId(r, 'route-line')[0];
  return line
    .findAllByType('rn-text')
    .slice(0, 1)
    .map((n) => flat(n.props.children).flat(Infinity).join(''))
    .join('');
}

function verdict(overrides = {}) {
  return {
    state: 'lowest',
    countedDays: 9,
    current: 1371,
    low: 1371,
    high: 1540,
    firstDay: '2026-11-16',
    daysTracked: 23,
    aboveLow: 0,
    lastCheckedAt: '2026-12-09T08:00:00Z',
    stale: false,
    ...overrides,
  };
}
const typical = {
  price_level: 'typical',
  price_level_code: 3,
  typical_low: 90,
  typical_high: 210,
  history: [],
};
const base = { insights: null, flightLabel: 'Delta 9:00 nonstop', hotelLabel: 'Hotel Lumen' };

const { verdictLook } = require('../aurora/pair-verdict-card.tsx');
const { lightTokens, darkTokens } = require('../../lib/theme/index.tsx');

describe('verdictLook', () => {
  it('fills lowest with go and above with hold, both with on-status text', () => {
    for (const t of [lightTokens, darkTokens]) {
      assert.deepEqual(verdictLook(t.color, 'lowest'), { bg: t.color.go, fg: t.color.onStatus, ring: null });
      assert.deepEqual(verdictLook(t.color, 'above'), { bg: t.color.hold, fg: t.color.onStatus, ring: null });
    }
  });

  it('keeps ink text on soft (learning) and on the go-ringed surface (near its low)', () => {
    const c = lightTokens.color;
    assert.deepEqual(verdictLook(c, 'learning'), { bg: c.soft, fg: c.ink, ring: null });
    assert.deepEqual(verdictLook(c, 'near_low'), { bg: c.surface, fg: c.ink, ring: c.go });
  });
});

describe('PairVerdictCard', () => {
  it('renders the learning state without a gauge', () => {
    const r = render({
      ...base,
      verdict: verdict({ state: 'learning', countedDays: 3, daysTracked: 9, low: 1400, high: 1450 }),
    });
    const t = texts(r);
    assert.ok(t.includes('Still learning'));
    assert.ok(t.includes('Tracking this pair for 3 days.'));
    assert.ok(t.includes('A verdict needs about 5 days of prices.'));
    assert.equal(byTestId(r, 'verdict-gauge').length, 0);
    // Words and a glyph, never colour alone.
    assert.equal(r.root.findAll((n) => n.type === 'rn-icon' && n.props.name === 'Clock').length, 1);
  });

  it('pluralizes counted days and waits at zero', () => {
    const one = texts(render({ ...base, verdict: verdict({ state: 'learning', countedDays: 1 }) }));
    assert.ok(one.includes('Tracking this pair for 1 day.'));
    const zero = texts(
      render({
        ...base,
        verdict: verdict({
          state: 'learning',
          countedDays: 0,
          daysTracked: 0,
          current: null,
          low: null,
          high: null,
          firstDay: null,
        }),
      }),
    );
    assert.ok(zero.includes('Waiting for the first full check of this pair.'));
    assert.ok(zero.includes('A verdict needs about 5 days of prices.'));
  });

  it('renders the lowest state with the gauge, range and names', () => {
    const r = render({ ...base, verdict: verdict() });
    const t = texts(r);
    assert.ok(t.includes('Lowest in 23 days'));
    assert.ok(t.includes('A good time to book this pair.'));
    assert.equal(byTestId(r, 'verdict-gauge').length, 1);
    assert.ok(t.includes('Low $1,371'));
    assert.ok(t.includes('High $1,540'));
    assert.ok(t.includes('since Nov 16'));
    assert.ok(t.includes('Delta 9:00 nonstop + Hotel Lumen'));
  });

  it('renders the near-low and above states', () => {
    const near = texts(
      render({ ...base, verdict: verdict({ state: 'near_low', current: 1390, aboveLow: 19 }) }),
    );
    assert.ok(near.includes('Near its low'));
    assert.ok(near.includes('$19 above its low of $1,371.'));
    const above = texts(
      render({ ...base, verdict: verdict({ state: 'above', current: 1490, aboveLow: 119 }) }),
    );
    assert.ok(above.includes('Above usual'));
    assert.ok(above.includes('$119 above its low of $1,371.'));
  });

  it('shows words and a glyph for every kind', () => {
    for (const [state, words, icon] of [
      ['lowest', 'Lowest in 23 days', 'ArrowDown'],
      ['near_low', 'Near its low', 'ArrowDown'],
      ['above', 'Above usual', 'ArrowUp'],
      ['learning', 'Still learning', 'Clock'],
    ]) {
      const r = render({ ...base, verdict: verdict({ state, aboveLow: 19 }) });
      assert.ok(texts(r).includes(words), state);
      assert.equal(r.root.findAll((n) => n.type === 'rn-icon' && n.props.name === icon).length, 1, state);
    }
  });

  it("exposes today's pair price via the gauge label", () => {
    const r = render({ ...base, verdict: verdict({ state: 'above', current: 1490, aboveLow: 119 }) });
    const gauge = byTestId(r, 'verdict-gauge')[0];
    assert.ok(gauge.findAll((n) => n.props.accessibilityLabel === 'Now $1,490').length > 0);
  });

  it('shows the last-checked line only when stale', () => {
    assert.ok(
      !texts(render({ ...base, verdict: verdict() })).some((x) => x.startsWith('Last checked')),
    );
    const stale = texts(
      render({ ...base, verdict: verdict({ stale: true, lastCheckedAt: '2026-12-05T08:00:00Z' }) }),
    );
    assert.ok(stale.includes('Last checked Dec 5'));
  });

  it('names only the tracked side', () => {
    const hotel = texts(
      render({ ...base, flightLabel: null, hotelLabel: 'Your hotel', verdict: verdict() }),
    );
    assert.ok(hotel.includes('Your hotel'));
    assert.ok(!hotel.some((x) => /your flight/i.test(x)));
    const flight = texts(
      render({ ...base, flightLabel: 'Your flight', hotelLabel: null, verdict: verdict() }),
    );
    assert.ok(flight.includes('Your flight'));
    assert.ok(!flight.some((x) => x.includes(' + ')));
  });

  it('names the one side left instead of the pair', () => {
    const hotelOnly = { ...base, flightLabel: null, hotelLabel: 'Hotel Lumen' };
    const hotel = render({ ...hotelOnly, verdict: verdict() });
    assert.equal(byTestId(hotel, 'pair-verdict-card')[0].props.accessibilityLabel, 'Hotel price verdict');
    const ht = texts(hotel);
    assert.ok(ht.includes('A good time to book this hotel.'));
    assert.ok(ht.includes('Hotel range from your tracking'));
    assert.ok(!ht.some((x) => /pair/i.test(x)));
    assert.ok(
      texts(render({ ...hotelOnly, verdict: verdict({ state: 'learning', countedDays: 2 }) })).includes(
        'Tracking this hotel for 2 days.',
      ),
    );
    const flightOnly = { ...base, flightLabel: 'Delta 9:00 nonstop', hotelLabel: null };
    const flight = render({ ...flightOnly, verdict: verdict(), insights: typical });
    assert.equal(byTestId(flight, 'pair-verdict-card')[0].props.accessibilityLabel, 'Flight price verdict');
    const ft = texts(flight);
    assert.ok(ft.includes('A good time to book these flights.'));
    assert.ok(ft.includes('Flight range from your tracking · route fares via Google Flights'));
    assert.ok(
      texts(render({ ...flightOnly, verdict: verdict({ state: 'learning', countedDays: 0 }) })).includes(
        'Waiting for the first full check of these flights.',
      ),
    );
  });

  it('hides the route line when insights are null or empty', () => {
    assert.equal(byTestId(render({ ...base, verdict: verdict() }), 'route-line').length, 0);
    const empty = render({
      ...base,
      verdict: verdict(),
      insights: { price_level: 'high', price_level_code: 2, history: [] },
    });
    assert.equal(byTestId(empty, 'route-line').length, 0);
  });

  it('shows the level word and range for a typical route', () => {
    const r = render({ ...base, verdict: verdict(), insights: typical });
    assert.equal(byTestId(r, 'route-line').length, 1);
    assert.equal(
      routeText(r),
      'Route fares are typical right now · usually $90–210 · via Google',
    );
  });

  it('shows the range alone for other level codes', () => {
    const r = render({
      ...base,
      verdict: verdict(),
      insights: { ...typical, price_level: 'high', price_level_code: 2 },
    });
    assert.equal(routeText(r), 'usually $90–210 · via Google');
  });

  it('credits Google Flights in the footnote only when the route line renders', () => {
    const without = texts(render({ ...base, verdict: verdict() }));
    assert.ok(without.includes('Pair range from your tracking'));
    assert.ok(!without.some((x) => x.includes('Google Flights')));
    const withRoute = texts(render({ ...base, verdict: verdict(), insights: typical }));
    assert.ok(withRoute.includes('Pair range from your tracking · route fares via Google Flights'));
  });
});
