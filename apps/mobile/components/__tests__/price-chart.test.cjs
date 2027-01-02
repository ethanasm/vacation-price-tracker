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

  it("holds today's place without a price while it is checked", () => {
    const waiting = [points[0], { label: 'Now', nowDay: '2026-07-07', total: 900, hotel: 0, minFlight: 900, empty: true }];
    const r = render(React.createElement(PriceChart, { points: waiting, nowLabel: null, showHotel: false }));
    assert.ok(r.root.findAll((n) => n.props.testID === 'chart-checking').length > 0);
    assert.ok(texts(r).includes('Checking'));
    assert.equal(render(el).root.findAll((n) => n.props.testID === 'chart-checking').length, 0);
  });

  it('names the visible series in the legend, and skips hotel entries', () => {
    const labels = texts(render(el));
    assert.ok(labels.includes('Flight (min)'));
    assert.ok(labels.includes('UA670 / UA702'));
    assert.ok(!labels.includes('Total'));
    assert.ok(!labels.includes('Cheapest hotel'));
  });

  it('scales the y-axis to the data instead of the fixed $0–$1000 window', () => {
    const labels = texts(render(el));
    assert.ok(labels.includes('$200') && labels.includes('$250'));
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
  }));
  const el = React.createElement(PriceChart, {
    points: hotelPoints,
    nowLabel: 'Now $712',
    showHotel: true,
    selectedFlightLabel: 'UA670 / UA702',
    hotelLabel: 'Riverhouse',
  });

  it('draws the total only in the Total view (decided in the redesign)', () => {
    const stroked = paths(render(el));
    assert.equal(stroked.length, 1);
    assert.equal(stroked.filter((p) => p.props.strokeDasharray).length, 0);
  });

  it('legend names the Total alone', () => {
    const labels = texts(render(el));
    assert.ok(labels.includes('Total'));
    assert.ok(!labels.includes('Cheapest hotel'));
    assert.ok(!labels.includes('Riverhouse'));
    assert.ok(!labels.includes('UA670 / UA702'));
  });

  it('draws no gradient area under the line', () => {
    const r = render(el);
    assert.equal(r.root.findAll((n) => typeof n.type === 'string' && /gradient/i.test(n.type)).length, 0);
    assert.equal(paths(r).filter((p) => p.props.fill && p.props.fill !== 'none').length, 0);
  });

  it('scrub popup lists the total with its exact price', () => {
    const r = render(el);
    const chart = r.root.findAll(
      (node) => node.type === 'rn-view' && typeof node.props.onResponderGrant === 'function',
    )[0];
    TestRenderer.act(() => {
      chart.props.onResponderGrant({ nativeEvent: { locationX: 34 } }); // x(0) → Jul 6
    });
    const labels = texts(r);
    // Jul 6 hotel point: total 585; the leg and pick prices are not in the Total view.
    assert.ok(labels.includes('$585'));
    assert.ok(!labels.includes('$185'));
    assert.ok(!labels.includes('$450'));
  });
});

describe('PriceChart day dots and provider', () => {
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

  it('draws a plain dot per tracked day, with no provider shapes', () => {
    const r = render(el);
    assert.equal(r.root.findAllByType('svg-rect').length, 0);
    assert.equal(r.root.findAllByType('svg-polygon').length, 0);
    // Jul 6, 7, 8 get day dots; the Now point gets the larger "current" dot.
    assert.equal(r.root.findAllByType('svg-circle').filter((n) => n.props.r === 3).length, 3);
  });

  it('Flight view rides the day dots on the cheapest-flight line, not the selected one', () => {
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
      .find((n) => n.props.r === 3 && Math.abs(n.props.cx - Number(mx)) < 0.01);
    assert.ok(marker, 'a day dot sits at the first day');
    assert.ok(Math.abs(marker.props.cy - Number(my)) < 0.01);
  });

  it('draws no Source legend', () => {
    const labels = texts(render(el));
    assert.ok(!labels.includes('SOURCE'));
    assert.ok(!labels.includes('Kiwi'));
    assert.ok(!labels.includes('Fast Flights'));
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
    { day: '2026-12-01', label: 'Dec 1', total: 900, hotel: 505, minFlight: 400, selectedFlight: 410 },
    { day: '2026-12-02', label: 'Dec 2', total: 880, hotel: 500, minFlight: 390, selectedFlight: 400 },
    { label: 'Now', total: 880, hotel: 500, minFlight: 390, selectedFlight: 400 },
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
    assert.ok(!labels.includes('Cheapest hotel'));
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
    assert.ok(flight.includes('Flight (min)') && !flight.includes('Cheapest hotel') && !flight.includes('Total'));
    const hotel = scrub('hotel', 300);
    assert.ok(hotel.includes('Cheapest hotel') && !hotel.includes('Flight (min)'));
    const total = scrub('total', 300);
    assert.ok(total.includes('Total') && !total.includes('Flight (min)') && !total.includes('Cheapest hotel'));
  });

  it('total view ignores route insights and plots the total only', () => {
    const r = render(make('total'));
    assert.equal(r.root.findAllByType('svg-rect').length, 0);
    assert.equal(paths(r).filter((p) => p.props.strokeDasharray === '1 4').length, 0);
    const labels = texts(r);
    assert.ok(labels.includes('Total') && !labels.includes('Flight (min)') && !labels.includes('Cheapest hotel'));
  });

  it('hotel view plots only the hotel series', () => {
    const labels = texts(render(make('hotel')));
    assert.ok(labels.includes('Cheapest hotel'));
    assert.ok(!labels.includes('Flight (min)') && !labels.includes('Total'));
  });
});

describe('PriceChart (scale, gaps, lowest and alert price)', () => {
  const pts = [
    { day: '2026-12-02', label: 'Dec 2', total: 15400, hotel: 2000, minFlight: 13400 },
    { day: '2026-12-03', label: 'Dec 3', total: 14758, hotel: 2000, minFlight: 12758 },
    { day: '2026-12-13', label: 'Dec 13', total: 15242, hotel: 2000, minFlight: 13242 },
    { label: 'Now', nowDay: '2026-12-14', total: 15242, hotel: 2000, minFlight: 13242 },
  ];
  const make = (props) => React.createElement(PriceChart, { points: pts, nowLabel: 'Now $15,242', ...props });

  it('fits the total, with round numbers and no $0', () => {
    const labels = texts(render(make({})));
    assert.ok(labels.includes('$14,750') && labels.includes('$15,000'));
    assert.ok(!labels.includes('$5,000'));
  });

  it('breaks the line over days with no check and links them with dots', () => {
    const r = render(make({}));
    const solid = paths(r).find((p) => !p.props.strokeDasharray);
    assert.equal(solid.props.d.match(/M/g).length, 2);
    const link = r.root.findByProps({ testID: 'chart-gaps' });
    assert.equal(link.props.d.match(/M/g).length, 1);
    // Ten of the twelve days lie in the gap.
    const xs = link.props.d.match(/[ML] ([\d.]+)/g).map((v) => Number(v.slice(2)));
    assert.ok(Math.abs((xs[1] - xs[0]) / (320 - 44 - 8 - 8) - 10 / 12) < 0.01);
  });

  it('starts the first day clear of the price labels', () => {
    const cheapestFirst = [{ ...pts[0], total: 14000 }, ...pts.slice(1)];
    const r = render(make({ points: cheapestFirst }));
    const lowest = r.root.findAll((n) => n.type === 'svg-circle' && n.props.testID === 'chart-lowest')[0].props;
    // The labels end at 44; the circle's outline reaches r + half its stroke.
    assert.ok(lowest.cx - lowest.r - lowest.strokeWidth / 2 >= 44);
  });

  it('marks and names the lowest price', () => {
    const r = render(make({}));
    assert.equal(r.root.findAll((n) => n.type === 'svg-circle' && n.props.testID === 'chart-lowest').length, 1);
    assert.ok(texts(r).includes('Lowest $14,758, Dec 3'));
  });

  it('draws a near alert price and only names a far one', () => {
    const near = render(make({ alert: 15000 }));
    assert.equal(near.root.findAllByProps({ testID: 'chart-alert-line' }).length > 0, true);
    assert.ok(texts(near).includes('Alert below $15,000'));
    const far = render(make({ alert: 5000.5 }));
    assert.equal(far.root.findAllByProps({ testID: 'chart-alert-line' }).length, 0);
    assert.ok(texts(far).includes('Alert below $5,000.50'));
  });

  it('a day without a total, and a Now without one, plot nothing', () => {
    const holes = [
      pts[0],
      { day: '2026-12-03', label: 'Dec 3', hotel: 2000 },
      { ...pts[1], day: '2026-12-04', label: 'Dec 4' },
      { label: 'Now', nowDay: '2026-12-05', hotel: 2000 },
    ];
    const r = render(make({ points: holes, nowLabel: null }));
    const link = r.root.findByProps({ testID: 'chart-gaps' });
    assert.equal(link.props.d.match(/M/g).length, 1);
    assert.equal(r.root.findAll((n) => n.type === 'svg-circle' && n.props.r === 3).length, 2);
    assert.ok(texts(r).includes('Lowest $14,758, Dec 4'));
  });

  it("Google's history stops at a first check made today", () => {
    const r = render(
      make({
        points: [{ ...pts[3] }],
        view: 'flight',
        routeInsights: { history: [['2026-12-12', 13000], ['2026-12-13', 13100], ['2026-12-14', 9000]] },
      }),
    );
    const dotted = paths(r).find((p) => p.props.strokeDasharray === '1 4');
    assert.equal(dotted.props.d.match(/[ML]/g).length, 2);
  });
});
