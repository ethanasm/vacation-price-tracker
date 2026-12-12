require('./_setup-rn-mocks.cjs');

const { beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');

const { ThemeProvider } = require('../../lib/theme/index.tsx');
const { ApiError } = require('../../lib/api/errors.ts');
const { configureTelemetry } = require('../../lib/telemetry.ts');
const { InsightsSection } = require('../aurora/insights-section.tsx');

const flights = {
  kind: 'flight',
  action: 'buy_now',
  chip: 'Buy now',
  line: 'Lowest in 21 days',
  detail: 'Falling since Tue · Route fares low · usually $480–620 · via Google',
  current: '512.00',
  low: '512.00',
  high: '640.00',
  paid: null,
  low_on: '2026-12-11',
  counted_days: 21,
  days_tracked: 21,
  trend: 'down',
  trend_since: '2026-12-08',
  stale: false,
  last_priced_at: '2026-12-11T06:00:00Z',
  points: [
    { day: '2026-12-09', price: 600 },
    { day: '2026-12-10', price: 540 },
    { day: '2026-12-11', price: 512 },
  ],
  spark_label: 'Cheapest flights, last 3 days: low $512, high $600, now $512',
  route: { price_level: 'low', typical_low: 480, typical_high: 620 },
};
const bookedHotel = {
  ...flights,
  kind: 'hotel',
  action: 'booked',
  chip: null,
  line: 'Booked · $976.50',
  detail: null,
  current: null,
  paid: '976.50',
  points: [],
  spark_label: null,
  route: null,
};
const card = (overrides = {}) => ({
  trip_id: 't1',
  name: 'Maui',
  origin_airport: 'SFO',
  destination_code: 'OGG',
  depart_date: '2027-03-03',
  return_date: '2027-03-10',
  all_booked: false,
  cheapest_now: '512.00',
  paid_total: '976.50',
  headline: 'Cheapest now $512',
  flights,
  hotels: bookedHotel,
  ...overrides,
});
const allBooked = card({
  trip_id: 't2',
  name: 'Tokyo',
  all_booked: true,
  cheapest_now: null,
  paid_total: '1512.50',
  headline: "Everything's booked · $1,512.50 paid",
  flights: null,
  hotels: null,
});
const flightsOnly = card({ trip_id: 't3', name: 'Denver', hotels: null, paid_total: null });
const cards = { trips: [card(), allBooked, flightsOnly], generated_at: '2026-12-11T08:00:00Z' };
const aiSummary = { text: 'Maui flights are at their lowest.', source: 'ai', generated_at: '2026-12-11T08:00:00Z' };

/** A promise the test settles by hand, to hold a query in flight. */
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeApi({ insights = () => Promise.resolve(cards), summary = () => Promise.resolve(aiSummary) } = {}) {
  const calls = { insights: 0, summary: 0 };
  return {
    calls,
    getInsights: () => {
      calls.insights += 1;
      return insights(calls.insights);
    },
    getInsightsSummary: () => {
      calls.summary += 1;
      return summary(calls.summary);
    },
  };
}

async function flush() {
  for (let i = 0; i < 5; i++) {
    await TestRenderer.act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function render(api, onOpenTrip = () => {}, props = {}) {
  // retryDelay 0: the summary's own `retry: 1` runs without a real delay.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  let r;
  await TestRenderer.act(async () => {
    r = TestRenderer.create(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(ThemeProvider, null, React.createElement(InsightsSection, { api, onOpenTrip, ...props })),
      ),
    );
  });
  await flush();
  r.client = client;
  return r;
}

const texts = (r) => r.root.findAllByType('rn-text').map((n) => [n.props.children].flat(Infinity).join(''));
const byTestId = (r, id) => r.root.findAll((n) => n.props.testID === id && typeof n.type === 'string');

const sent = [];
beforeEach(() => {
  sent.length = 0;
  configureTelemetry({
    fetchImpl: async (_url, init) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response('{}');
    },
  });
});

describe('InsightsSection', () => {
  it('renders the heading, the AI summary kicker, one card per trip and the footnote', async () => {
    const r = await render(makeApi());
    const t = texts(r);
    assert.equal(byTestId(r, 'insights').length, 1);
    assert.ok(t.includes('Insights'));
    assert.equal(byTestId(r, 'insights-summary').length, 1);
    assert.ok(t.includes('AI summary'));
    assert.ok(t.includes('Maui flights are at their lowest.'));
    for (const id of ['t1', 't2', 't3']) assert.equal(byTestId(r, `insight-card-${id}`).length, 1);
    assert.ok(
      t.includes(
        "Reads come from your own price history and Google's route fares. They describe the trend, not a forecast.",
      ),
    );
  });

  it('labels a fallback summary "Summary"', async () => {
    const api = makeApi({ summary: () => Promise.resolve({ ...aiSummary, source: 'fallback', text: 'Fallback.' }) });
    const t = texts(await render(api));
    assert.ok(t.includes('Summary'));
    assert.ok(!t.includes('AI summary'));
    assert.ok(t.includes('Fallback.'));
  });

  it('shows the cards before the summary arrives', async () => {
    const pending = deferred();
    const r = await render(makeApi({ summary: () => pending.promise }));
    assert.equal(byTestId(r, 'insight-card-t1').length, 1);
    assert.equal(byTestId(r, 'insights-summary').length, 0);
    assert.equal(byTestId(r, 'insights-summary-loading').length, 1);
    await TestRenderer.act(async () => pending.resolve(aiSummary));
    await flush();
    assert.equal(byTestId(r, 'insights-summary').length, 1);
    assert.equal(byTestId(r, 'insights-summary-loading').length, 0);
  });

  it('renders the card header and an unbooked side verbatim, with its chip and sparkline', async () => {
    const r = await render(makeApi());
    const t = texts(r);
    assert.ok(t.includes('Maui'));
    assert.ok(t.includes('Mar 3 – Mar 10'));
    assert.ok(t.includes('Cheapest now $512'));
    assert.equal(byTestId(r, 'insight-side-flight-t1').length, 1);
    assert.ok(t.includes('Cheapest flights'));
    assert.ok(t.includes('Buy now'));
    assert.ok(t.includes('Lowest in 21 days'));
    assert.ok(t.includes('Falling since Tue · Route fares low · usually $480–620 · via Google'));
    const spark = byTestId(r, 'insight-sparkline-flight-t1');
    assert.equal(spark.length, 1);
    assert.equal(spark[0].props.accessibilityLabel, flights.spark_label);
    const path = spark[0].findAllByType('svg-path');
    assert.equal(path.length, 1);
    assert.match(path[0].props.d, /^M[\d.]+ [\d.]+ L/);
    assert.equal(spark[0].findAllByType('svg-rect').length, 1);
  });

  it('shows a booked side as its paid line with no chip and no sparkline', async () => {
    const r = await render(makeApi());
    const side = byTestId(r, 'insight-side-hotel-t1');
    assert.equal(side.length, 1);
    const sideTexts = side[0].findAllByType('rn-text').map((n) => [n.props.children].flat(Infinity).join(''));
    assert.deepEqual(sideTexts, ['Cheapest hotel', 'Booked · $976.50']);
    assert.equal(byTestId(r, 'insight-sparkline-hotel-t1').length, 0);
  });

  it('gives a fully booked trip its headline and no side rows', async () => {
    const r = await render(makeApi());
    assert.ok(texts(r).includes("Everything's booked · $1,512.50 paid"));
    assert.equal(byTestId(r, 'insight-side-flight-t2').length, 0);
    assert.equal(byTestId(r, 'insight-side-hotel-t2').length, 0);
  });

  it('leaves out a side the trip never tracked', async () => {
    const r = await render(makeApi());
    assert.equal(byTestId(r, 'insight-side-flight-t3').length, 1);
    assert.equal(byTestId(r, 'insight-side-hotel-t3').length, 0);
  });

  it('reads the whole card to a screen reader from the card itself', async () => {
    const r = await render(makeApi());
    const label = byTestId(r, 'insight-card-t1')[0].props.accessibilityLabel;
    assert.equal(
      label,
      'Maui, Mar 3 – Mar 10. Cheapest now $512. Cheapest flights: Buy now. Lowest in 21 days. ' +
        'Falling since Tue · Route fares low · usually $480–620 · via Google. ' +
        'Cheapest flights, last 3 days: low $512, high $600, now $512. Cheapest hotel: Booked · $976.50.',
    );
  });

  it('keeps the cards when a background refetch fails', async () => {
    const api = makeApi({
      insights: (n) => (n === 1 ? Promise.resolve(cards) : Promise.reject(new ApiError(503, 'Service Unavailable'))),
    });
    const r = await render(api);
    await TestRenderer.act(async () => {
      await r.client.invalidateQueries({ queryKey: ['insights'] });
    });
    await flush();
    assert.equal(api.calls.insights, 2);
    assert.equal(byTestId(r, 'insight-card-t1').length, 1);
    assert.ok(!texts(r).includes("Couldn't load insights."));
    assert.equal(byTestId(r, 'insights-retry').length, 0);
  });

  it('retries a failed summary once', async () => {
    const api = makeApi({
      summary: (n) => (n === 1 ? Promise.reject(new ApiError(500, 'boom')) : Promise.resolve(aiSummary)),
    });
    const r = await render(api);
    assert.equal(api.calls.summary, 2);
    assert.equal(byTestId(r, 'insights-summary').length, 1);
  });

  it('opens the trip when its card is pressed', async () => {
    const opened = [];
    const r = await render(makeApi(), (id) => opened.push(id));
    const pressable = byTestId(r, 'insight-card-t3')[0];
    assert.equal(pressable.type, 'rn-pressable');
    await TestRenderer.act(async () => pressable.props.onPress());
    assert.deepEqual(opened, ['t3']);
  });

  it('shows the inline error, logs it, and retries', async () => {
    const api = makeApi({
      insights: (n) => (n === 1 ? Promise.reject(new ApiError(503, 'Service Unavailable')) : Promise.resolve(cards)),
    });
    const r = await render(api);
    assert.ok(texts(r).includes("Couldn't load insights."));
    assert.equal(byTestId(r, 'insight-card-t1').length, 0);
    assert.equal(api.calls.summary, 0);
    const failed = sent.filter((e) => e.event === 'insights.load_failed');
    assert.equal(failed.length, 1);
    assert.equal(failed[0].message, "Couldn't load insights");
    assert.deepEqual(failed[0].context, { status: 503 });

    const retry = byTestId(r, 'insights-retry')[0];
    assert.ok(texts(r).includes('Try again'));
    await TestRenderer.act(async () => retry.props.onPress());
    await flush();
    assert.equal(api.calls.insights, 2);
    assert.equal(byTestId(r, 'insight-card-t1').length, 1);
    assert.ok(!texts(r).includes("Couldn't load insights."));
  });

  it('hides only the summary when the summary fails', async () => {
    const api = makeApi({ summary: () => Promise.reject(new ApiError(500, 'boom')) });
    const r = await render(api);
    assert.equal(api.calls.summary, 2);
    assert.equal(byTestId(r, 'insights-summary').length, 0);
    assert.equal(byTestId(r, 'insights-summary-loading').length, 0);
    assert.equal(byTestId(r, 'insight-card-t1').length, 1);
    assert.equal(sent.filter((e) => e.event === 'insights.load_failed').length, 0);
  });

  it('shows a skeleton while the cards load', async () => {
    const pending = deferred();
    const r = await render(makeApi({ insights: () => pending.promise }));
    assert.equal(byTestId(r, 'insights-loading').length, 1);
    assert.equal(byTestId(r, 'insight-card-t1').length, 0);
  });

  describe('summary only (a phone, where the trip rows carry the reads)', () => {
    const summaryOnly = (api) => render(api, () => {}, { cards: false });

    it('renders the summary with no heading, cards or footnote', async () => {
      const r = await summaryOnly(makeApi());
      const t = texts(r);
      assert.equal(byTestId(r, 'insights-summary').length, 1);
      assert.ok(t.includes('AI summary'));
      assert.ok(t.includes('Maui flights are at their lowest.'));
      assert.ok(!t.includes('Insights'));
      assert.equal(byTestId(r, 'insight-card-t1').length, 0);
      assert.ok(!t.some((x) => x.startsWith('Reads come from')));
    });

    it('holds the summary\'s place while the cards load, then while the summary does', async () => {
      const pendingCards = deferred();
      const pendingSummary = deferred();
      const r = await summaryOnly(makeApi({ insights: () => pendingCards.promise, summary: () => pendingSummary.promise }));
      assert.equal(byTestId(r, 'insights-loading').length, 1);
      await TestRenderer.act(async () => pendingCards.resolve(cards));
      await flush();
      assert.equal(byTestId(r, 'insights-loading').length, 0);
      assert.equal(byTestId(r, 'insights-summary-loading').length, 1);
    });

    it('renders nothing when the summary fails', async () => {
      const r = await summaryOnly(makeApi({ summary: () => Promise.reject(new ApiError(500, 'boom')) }));
      assert.equal(byTestId(r, 'insights').length, 0);
    });

    it('still shows the inline error with Try again when the cards fail', async () => {
      const r = await summaryOnly(makeApi({ insights: () => Promise.reject(new ApiError(503, 'Service Unavailable')) }));
      assert.ok(texts(r).includes("Couldn't load insights."));
      assert.equal(byTestId(r, 'insights-retry').length, 1);
    });
  });

  it('renders nothing when no trip has a card', async () => {
    const api = makeApi({ insights: () => Promise.resolve({ trips: [], generated_at: cards.generated_at }) });
    const r = await render(api);
    assert.equal(byTestId(r, 'insights').length, 0);
    assert.equal(api.calls.summary, 0);
  });
});
