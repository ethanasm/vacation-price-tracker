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

const cards = { trips: [{ trip_id: 't1', verdict: null }], generated_at: '2026-12-11T08:00:00Z' };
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

async function render(api) {
  // retryDelay 0: the summary's own `retry: 1` runs without a real delay.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  let r;
  await TestRenderer.act(async () => {
    r = TestRenderer.create(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(ThemeProvider, null, React.createElement(InsightsSection, { api })),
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
  it('shows the summary with its kicker and nothing about one trip', async () => {
    const r = await render(makeApi());
    assert.equal(byTestId(r, 'insights').length, 1);
    assert.deepEqual(texts(r), ['AI summary', 'Maui flights are at their lowest.']);
  });

  it('labels a fallback summary "Summary"', async () => {
    const api = makeApi({ summary: () => Promise.resolve({ ...aiSummary, source: 'fallback', text: 'Fallback.' }) });
    assert.deepEqual(texts(await render(api)), ['Summary', 'Fallback.']);
  });

  it("holds the summary's place while the verdicts load, then while it does", async () => {
    const pendingCards = deferred();
    const pendingSummary = deferred();
    const api = makeApi({ insights: () => pendingCards.promise, summary: () => pendingSummary.promise });
    const r = await render(api);
    assert.equal(byTestId(r, 'insights-loading').length, 1);
    assert.equal(api.calls.summary, 0);
    await TestRenderer.act(async () => pendingCards.resolve(cards));
    await flush();
    assert.equal(byTestId(r, 'insights-loading').length, 1);
    await TestRenderer.act(async () => pendingSummary.resolve(aiSummary));
    await flush();
    assert.equal(byTestId(r, 'insights-loading').length, 0);
    assert.equal(byTestId(r, 'insights-summary').length, 1);
  });

  it('shows no error when a background refetch fails', async () => {
    const api = makeApi({
      insights: (n) => (n === 1 ? Promise.resolve(cards) : Promise.reject(new ApiError(503, 'Service Unavailable'))),
    });
    const r = await render(api);
    await TestRenderer.act(async () => {
      await r.client.invalidateQueries({ queryKey: ['insights'] });
    });
    await flush();
    assert.equal(api.calls.insights, 2);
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

  it('shows the inline error, logs it, and retries', async () => {
    const api = makeApi({
      insights: (n) => (n === 1 ? Promise.reject(new ApiError(503, 'Service Unavailable')) : Promise.resolve(cards)),
    });
    const r = await render(api);
    assert.ok(texts(r).includes("Couldn't load insights."));
    assert.equal(api.calls.summary, 0);
    const failed = sent.filter((e) => e.event === 'insights.load_failed');
    assert.equal(failed.length, 1);
    assert.deepEqual(failed[0].context, { status: 503 });
    await TestRenderer.act(async () => byTestId(r, 'insights-retry')[0].props.onPress());
    await flush();
    assert.equal(api.calls.insights, 2);
    assert.equal(byTestId(r, 'insights-summary').length, 1);
  });

  it('renders nothing when the summary fails', async () => {
    const api = makeApi({ summary: () => Promise.reject(new ApiError(500, 'boom')) });
    const r = await render(api);
    assert.equal(api.calls.summary, 2);
    assert.equal(byTestId(r, 'insights').length, 0);
    assert.equal(sent.filter((e) => e.event === 'insights.load_failed').length, 0);
  });

  it('renders nothing when there is no active trip', async () => {
    const api = makeApi({ insights: () => Promise.resolve({ trips: [], generated_at: cards.generated_at }) });
    const r = await render(api);
    assert.equal(byTestId(r, 'insights').length, 0);
    assert.equal(api.calls.summary, 0);
  });
});
