require('./_setup-rn-mocks.cjs');

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { PriceChart } = require('../aurora/price-chart.tsx');

function render(node) {
  let r;
  TestRenderer.act(() => {
    r = TestRenderer.create(React.createElement(ThemeProvider, null, node));
  });
  // The SVG renders only once the container reports a width.
  const measured = r.root.findAll((n) => n.type === 'rn-view' && typeof n.props.onLayout === 'function');
  TestRenderer.act(() => {
    measured[0].props.onLayout({ nativeEvent: { layout: { width: 320 } } });
  });
  return r;
}
function texts(r) {
  return r.root
    .findAllByType('rn-text')
    .map((n) => n.props.children)
    .flat()
    .map(String);
}
function paths(r) {
  return r.root.findAllByType('svg-path').filter((p) => p.props.stroke);
}

// Two days + Now; selected pairing quoted both days.
const points = [
  { label: 'Jul 6', total: 185, hotel: 0, minFlight: 185, selectedFlight: 263 },
  { label: 'Jul 7', total: 262, hotel: 0, minFlight: 262, selectedFlight: 262 },
  { label: 'Now', total: 262, hotel: 0, minFlight: 262, selectedFlight: 262 },
];

describe('PriceChart (flights-only)', () => {
  const el = React.createElement(PriceChart, {
    points,
    nowLabel: 'Now $262',
    showHotel: false,
    selectedFlightLabel: 'UA670 / UA702',
  });

  it('draws the flight-min and selected-flight lines but no total/hotel series', () => {
    const r = render(el);
    // dashed flight-min + solid selected flight = exactly 2 stroked paths
    const stroked = paths(r);
    assert.equal(stroked.length, 2);
    assert.equal(stroked.filter((p) => p.props.strokeDasharray).length, 1);
  });

  it('names the visible series in the legend, and skips hotel entries', () => {
    const labels = texts(render(el));
    assert.ok(labels.includes('Flight (min)'));
    assert.ok(labels.includes('UA670 / UA702'));
    assert.ok(!labels.includes('Total'));
    assert.ok(!labels.includes('Hotel (min)'));
  });

  it('scales the y-axis to the data instead of the fixed $0–$1000 window', () => {
    const labels = texts(render(el));
    assert.ok(labels.includes('$300'));
    assert.ok(!labels.includes('$1,000'));
  });

  it('labels the x extent and shows the Now badge', () => {
    const labels = texts(render(el));
    assert.ok(labels.includes('Jul 6'));
    assert.ok(labels.includes('Now'));
    assert.ok(labels.includes('Now $262'));
  });

  it('labels every data point along the x-axis when they fit', () => {
    const labels = texts(render(el));
    assert.ok(labels.includes('Jul 6'));
    assert.ok(labels.includes('Jul 7'));
    assert.ok(labels.includes('Now'));
  });

  it('scrubbing snaps to the nearest point and pops up its exact prices', () => {
    const r = render(el);
    const chart = r.root.findAll(
      (node) => node.type === 'rn-view' && typeof node.props.onResponderGrant === 'function',
    )[0];
    // w=320, pad.l=34, innerW=278 → x(1) = 34 + 278/2 = 173 (the Jul 7 point).
    TestRenderer.act(() => {
      chart.props.onResponderGrant({ nativeEvent: { locationX: 173 } });
    });
    let labels = texts(r);
    assert.ok(labels.includes('$262')); // exact price rows in the popup
    assert.ok(!labels.includes('Now $262')); // badge yields to the popup

    // Moving snaps to another point: x(0)=34 → Jul 6, minFlight $185.
    TestRenderer.act(() => {
      chart.props.onResponderMove({ nativeEvent: { locationX: 20 } });
    });
    labels = texts(r);
    assert.ok(labels.includes('$185'));

    TestRenderer.act(() => {
      chart.props.onResponderRelease();
    });
    labels = texts(r);
    assert.ok(!labels.includes('$185'));
    assert.ok(labels.includes('Now $262')); // badge returns on release
  });

  it('yields to the ScrollView on a vertical swipe but not a horizontal scrub', () => {
    const r = render(el);
    const chart = r.root.findAll(
      (node) => node.type === 'rn-view' && typeof node.props.onResponderGrant === 'function',
    )[0];
    // Horizontal drag: keep the responder (termination refused).
    TestRenderer.act(() => {
      chart.props.onResponderGrant({ nativeEvent: { locationX: 100, pageX: 100, pageY: 300 } });
      chart.props.onResponderMove({ nativeEvent: { locationX: 140, pageX: 140, pageY: 304 } });
    });
    assert.equal(chart.props.onResponderTerminationRequest(), false);

    // Vertical swipe: grant termination, and terminate clears the popup.
    TestRenderer.act(() => {
      chart.props.onResponderGrant({ nativeEvent: { locationX: 100, pageX: 100, pageY: 300 } });
      chart.props.onResponderMove({ nativeEvent: { locationX: 104, pageX: 104, pageY: 360 } });
    });
    assert.equal(chart.props.onResponderTerminationRequest(), true);
    TestRenderer.act(() => {
      chart.props.onResponderTerminate();
    });
    const labels = texts(r);
    assert.ok(labels.includes('Now $262')); // popup gone, badge back
  });
});

describe('PriceChart (x-axis thinning)', () => {
  // 30 daily points: far more than fit under a 320px-wide chart.
  const many = Array.from({ length: 30 }, (_, i) => ({
    label: i === 29 ? 'Now' : `Jun ${i + 1}`,
    total: 200 + i,
    hotel: 0,
    minFlight: 200 + i,
  }));
  const el = React.createElement(PriceChart, {
    points: many,
    nowLabel: 'Now $229',
    showHotel: false,
  });

  it('caps the day labels to what the width fits, keeping both ends', () => {
    const labels = texts(render(el));
    const dayLabels = labels.filter((t) => t === 'Now' || /^Jun \d+$/.test(t));
    assert.ok(dayLabels.length <= 8, `expected ≤8 x labels, got ${dayLabels.length}`);
    assert.ok(dayLabels.length >= 4, `expected a spread of x labels, got ${dayLabels.length}`);
    assert.ok(dayLabels.includes('Jun 1'));
    assert.ok(dayLabels.includes('Now'));
  });
});

describe('PriceChart (flights-only, no selection)', () => {
  const bare = points.map(({ selectedFlight, ...p }) => p);
  const el = React.createElement(PriceChart, {
    points: bare,
    nowLabel: 'Now $262',
    showHotel: false,
  });

  it('draws the flight minimum once (solid hero), not doubled with a dashed twin', () => {
    const stroked = paths(render(el));
    assert.equal(stroked.length, 1);
    assert.equal(stroked.filter((p) => p.props.strokeDasharray).length, 0);
  });
});

describe('PriceChart (hotel-tracking)', () => {
  const hotelPoints = points.map((p) => ({
    ...p,
    hotel: 400,
    total: p.minFlight + 400,
    selectedHotel: 450,
  }));
  const el = React.createElement(PriceChart, {
    points: hotelPoints,
    nowLabel: 'Now $712',
    showHotel: true,
    selectedFlightLabel: 'UA670 / UA702',
    selectedHotelLabel: 'Riverhouse',
  });

  it('draws total, flight pair, and hotel pair series', () => {
    const stroked = paths(render(el));
    // total + minFlight + selectedFlight + minHotel + selectedHotel
    assert.equal(stroked.length, 5);
    assert.equal(stroked.filter((p) => p.props.strokeDasharray).length, 2);
  });

  it('legend includes Total and both hotel entries', () => {
    const labels = texts(render(el));
    assert.ok(labels.includes('Total'));
    assert.ok(labels.includes('Hotel (min)'));
    assert.ok(labels.includes('Riverhouse'));
  });

  it('scrub popup lists every visible series with its exact price', () => {
    const r = render(el);
    const chart = r.root.findAll(
      (node) => node.type === 'rn-view' && typeof node.props.onResponderGrant === 'function',
    )[0];
    TestRenderer.act(() => {
      chart.props.onResponderGrant({ nativeEvent: { locationX: 34 } }); // x(0) → Jul 6
    });
    const labels = texts(r);
    // Jul 6 hotel point: total 585, minFlight 185, selectedFlight 263, hotel 400, selectedHotel 450.
    assert.ok(labels.includes('$585'));
    assert.ok(labels.includes('$185'));
    assert.ok(labels.includes('$263'));
    assert.ok(labels.includes('$400'));
    assert.ok(labels.includes('$450'));
  });
});

describe('PriceChart provider markers', () => {
  const providerPoints = [
    { label: 'Jul 6', total: 185, hotel: 0, minFlight: 185, provider: 'skiplagged' },
    { label: 'Jul 7', total: 262, hotel: 0, minFlight: 262, provider: 'fast_flights' },
    { label: 'Jul 8', total: 240, hotel: 0, minFlight: 240, provider: 'kiwi' },
    { label: 'Now', total: 240, hotel: 0, minFlight: 240 },
  ];
  const el = React.createElement(PriceChart, {
    points: providerPoints,
    nowLabel: 'Now $240',
    showHotel: false,
  });

  it('draws one marker per provider-stamped point, shaped by provider', () => {
    const r = render(el);
    // Kiwi day → square, Fast Flights day → triangle (legend adds one of each
    // shape too, so require at least one plot marker + one legend glyph).
    assert.ok(r.root.findAllByType('svg-rect').length >= 2);
    assert.ok(r.root.findAllByType('svg-polygon').length >= 2);
    // The synthetic Now point carries no provider — no marker for it beyond
    // the hero "current" dot; circles = skiplagged marker + legend + hero dot.
    assert.ok(r.root.findAllByType('svg-circle').length >= 3);
  });

  it('Flight view rides the provider markers on the cheapest-flight line, not the selected one', () => {
    const pts = [
      { label: 'Jul 6', total: 185, hotel: 0, minFlight: 185, selectedFlight: 400, provider: 'skiplagged' },
      { label: 'Jul 7', total: 262, hotel: 0, minFlight: 262, selectedFlight: 420, provider: 'skiplagged' },
      { label: 'Now', total: 262, hotel: 0, minFlight: 262, selectedFlight: 420 },
    ];
    const r = render(
      React.createElement(PriceChart, { points: pts, nowLabel: 'Now $262', showHotel: false, view: 'flight' }),
    );
    const minLine = r.root
      .findAllByType('svg-path')
      .find((n) => n.props.strokeDasharray === '5 4');
    assert.ok(minLine, 'dashed cheapest-flight line is drawn');
    const [, mx, my] = minLine.props.d.match(/^M ([\d.]+) ([\d.]+)/);
    const marker = r.root
      .findAllByType('svg-circle')
      .find((n) => n.props.r === 3.5 && Math.abs(n.props.cx - Number(mx)) < 0.01);
    assert.ok(marker, 'a provider marker sits at the first day');
    assert.ok(Math.abs(marker.props.cy - Number(my)) < 0.01);
  });

  it('renders a Source legend naming every provider present', () => {
    const labels = texts(render(el));
    assert.ok(labels.includes('SOURCE'));
    assert.ok(labels.includes('Skiplagged'));
    assert.ok(labels.includes('Kiwi'));
    assert.ok(labels.includes('Fast Flights'));
  });

  it('omits the Source legend when no point carries a provider', () => {
    const bare = providerPoints.map((p) => ({ ...p, provider: undefined }));
    const r = render(
      React.createElement(PriceChart, { points: bare, nowLabel: 'Now $240', showHotel: false }),
    );
    const labels = texts(r);
    assert.ok(!labels.includes('SOURCE'));
    assert.equal(r.root.findAllByType('svg-polygon').length, 0);
  });

  it('scrub popup names the provider the day was fetched from', () => {
    const r = render(el);
    const chart = r.root.findAll(
      (node) => node.type === 'rn-view' && typeof node.props.onResponderGrant === 'function',
    )[0];
    TestRenderer.act(() => {
      chart.props.onResponderGrant({ nativeEvent: { locationX: 34 } }); // x(0) → Jul 6
    });
    const labels = texts(r);
    assert.ok(labels.some((t) => t.includes('via Skiplagged')));
  });
});

describe('PriceChart (views)', () => {
  const rows = [
    { day: '2026-12-01', label: 'Dec 1', total: 900, hotel: 500, minFlight: 400, selectedFlight: 410, selectedHotel: 505 },
    { day: '2026-12-02', label: 'Dec 2', total: 880, hotel: 490, minFlight: 390, selectedFlight: 400, selectedHotel: 500 },
    { label: 'Now', total: 880, hotel: 490, minFlight: 390, selectedFlight: 400, selectedHotel: 500 },
  ];
  const insights = {
    typical_low: 350,
    typical_high: 450,
    history: [['2026-11-29', 420], ['2026-11-30', 430], ['2026-12-05', 999]],
  };
  const make = (view) =>
    React.createElement(PriceChart, { points: rows, nowLabel: 'Now', showHotel: true, view, routeInsights: insights });

  it('flight view draws the route band, dotted history, and their legend entries', () => {
    const r = render(make('flight'));
    assert.equal(r.root.findAllByType('svg-rect').length, 1);
    assert.equal(paths(r).filter((p) => p.props.strokeDasharray === '1 4').length, 1);
    const labels = texts(r);
    assert.ok(labels.includes('Route history (Google)'));
    assert.ok(labels.includes('Route typical range'));
    assert.ok(!labels.includes('Total'));
    assert.ok(!labels.includes('Hotel (min)'));
  });

  it('keeps Google route history separate: the dotted path has no vertex at the first tracked row', () => {
    const r = render(make('flight'));
    const dotted = paths(r).find((p) => p.props.strokeDasharray === '1 4');
    // Two Google days precede tracking (the Dec 5 row is after it and cut).
    assert.equal(dotted.props.d.match(/[ML]/g).length, 2);
  });

  const scrub = (view, locationX) => {
    const r = render(make(view));
    const chart = r.root.findAll(
      (node) => node.type === 'rn-view' && typeof node.props.onResponderGrant === 'function',
    )[0];
    TestRenderer.act(() => {
      chart.props.onResponderGrant({ nativeEvent: { locationX } });
    });
    return texts(r);
  };

  it('scrub popup lists only the active view series', () => {
    // Points (flight view): 2 Google rows, Dec 1, Dec 2, Now; locationX 300 snaps to a tracked row.
    const flight = scrub('flight', 300);
    assert.ok(flight.includes('Flight (min)') && !flight.includes('Hotel (min)') && !flight.includes('Total'));
    const hotel = scrub('hotel', 300);
    assert.ok(hotel.includes('Hotel (min)') && !hotel.includes('Flight (min)'));
    const total = scrub('total', 300);
    assert.ok(total.includes('Total') && total.includes('Flight (min)') && total.includes('Hotel (min)'));
  });

  it('total view ignores route insights and plots every series', () => {
    const r = render(make('total'));
    assert.equal(r.root.findAllByType('svg-rect').length, 0);
    assert.equal(paths(r).filter((p) => p.props.strokeDasharray === '1 4').length, 0);
    const labels = texts(r);
    assert.ok(labels.includes('Total') && labels.includes('Flight (min)') && labels.includes('Hotel (min)'));
  });

  it('hotel view plots only the hotel series', () => {
    const labels = texts(render(make('hotel')));
    assert.ok(labels.includes('Hotel (min)'));
    assert.ok(!labels.includes('Flight (min)') && !labels.includes('Total'));
  });
});
