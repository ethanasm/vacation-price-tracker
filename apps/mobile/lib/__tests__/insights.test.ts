import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, NetworkError } from '../api/errors';
import { configureTelemetry } from '../telemetry';
import {
  INSIGHTS_ERROR,
  INSIGHTS_FOOTNOTE,
  INSIGHTS_HEADING,
  INSIGHTS_RETRY,
  actionTone,
  hasInsightCards,
  insightCardLabel,
  insightDates,
  insightsByTrip,
  reportInsightsLoadFailed,
  sideLabel,
  sparklineGeometry,
  sparklinePath,
  summaryKicker,
} from '../insights';

const pts = (...prices: (number | string)[]) =>
  prices.map((price, i) => ({ day: `2026-12-0${i + 1}`, price: price as number }));

describe('sparklinePath', () => {
  it('scales the series across the box, high at the top', () => {
    assert.equal(sparklinePath(pts(100, 200, 150), 100, 20), 'M0 20 L50 0 L100 10');
  });

  it('insets by the padding on every side', () => {
    assert.equal(sparklinePath(pts(100, 200), 100, 20, 2), 'M2 18 L98 2');
  });

  it('draws a flat series through the middle', () => {
    assert.equal(sparklinePath(pts(90, 90, 90), 100, 20), 'M0 10 L50 10 L100 10');
  });

  it('parses Decimal strings and rounds to two places', () => {
    assert.equal(sparklinePath(pts('612.40', '600.00', '605.00'), 90, 30), 'M0 0 L45 30 L90 17.9');
    assert.equal(sparklinePath(pts(1, 2, 3, 2), 10, 10), 'M0 10 L3.33 5 L6.67 0 L10 5');
  });

  it('gives nothing for fewer than two usable points', () => {
    assert.equal(sparklinePath([], 100, 20), '');
    assert.equal(sparklinePath(pts(100), 100, 20), '');
    assert.equal(sparklinePath(pts('n/a', 120), 100, 20), '');
  });

  it('skips unparseable prices rather than drawing them as zero', () => {
    assert.equal(sparklinePath(pts(100, 'n/a', 200), 100, 20), 'M0 20 L100 0');
  });

  it('reports the last point for the dot', () => {
    assert.deepEqual(sparklineGeometry(pts(100, 200, 150), 100, 20)?.last, { x: 100, y: 10 });
    assert.equal(sparklineGeometry(pts(100), 100, 20), null);
  });
});

describe('actionTone', () => {
  it('maps each action to the shared tone', () => {
    assert.equal(actionTone('buy_now'), 'good');
    assert.equal(actionTone('good_price'), 'good');
    assert.equal(actionTone('wait'), 'warn');
    assert.equal(actionTone('above_low'), 'warn');
    assert.equal(actionTone('learning'), 'neutral');
    assert.equal(actionTone('booked'), 'neutral');
  });
});

describe('copy', () => {
  it('labels the sides and the summary source', () => {
    assert.equal(sideLabel('flight'), 'Cheapest flights');
    assert.equal(sideLabel('hotel'), 'Cheapest hotel');
    assert.equal(sideLabel('hotel', true), 'Your hotel');
    assert.equal(summaryKicker('ai'), 'AI summary');
    assert.equal(summaryKicker('fallback'), 'Summary');
  });

  it('keeps the chrome copy shared with web', () => {
    assert.equal(INSIGHTS_HEADING, 'Insights');
    assert.equal(
      INSIGHTS_FOOTNOTE,
      "Reads come from your own price history and Google's route fares. They describe the trend, not a forecast.",
    );
    assert.equal(INSIGHTS_ERROR, "Couldn't load insights.");
    assert.equal(INSIGHTS_RETRY, 'Try again');
  });

  it('formats the trip dates', () => {
    assert.equal(insightDates('2027-03-03', '2027-03-10'), 'Mar 3 – Mar 10');
    assert.equal(insightDates('2027-03-03', null), 'Mar 3');
    assert.equal(insightDates('not-a-date', null), 'not-a-date');
  });
});

describe('insightCardLabel', () => {
  const flights = {
    kind: 'flight',
    action: 'buy_now',
    chip: 'Buy now',
    line: 'Lowest in 21 days',
    detail: 'Falling since Tue · via Google',
    spark_label: 'Cheapest flights, last 3 days: low $512, high $600, now $512',
  };
  const hotel = {
    kind: 'hotel',
    action: 'booked',
    chip: null,
    line: 'Booked · $976.50',
    detail: null,
    spark_label: null,
  };
  const card = {
    name: 'Maui',
    depart_date: '2027-03-03',
    return_date: '2027-03-10',
    headline: 'Cheapest now $512',
    flights,
    hotels: hotel,
  };

  it('reads the whole card: header, then each side with its chip, line, detail and sparkline', () => {
    assert.equal(
      insightCardLabel(card as never),
      'Maui, Mar 3 – Mar 10. Cheapest now $512. ' +
        'Cheapest flights: Buy now. Lowest in 21 days. Falling since Tue · via Google. ' +
        'Cheapest flights, last 3 days: low $512, high $600, now $512. ' +
        'Cheapest hotel: Booked · $976.50.',
    );
  });

  it('reads a fully booked card as its header alone', () => {
    assert.equal(
      insightCardLabel({ ...card, return_date: null, headline: "Everything's booked · $1,512.50 paid", flights: null, hotels: null } as never),
      "Maui, Mar 3. Everything's booked · $1,512.50 paid.",
    );
  });
});

describe('hasInsightCards', () => {
  it('is true only once the cards have loaded with at least one trip', () => {
    assert.equal(hasInsightCards(undefined), false);
    assert.equal(hasInsightCards({ trips: [], generated_at: '2026-12-11T08:00:00Z' }), false);
    assert.equal(
      hasInsightCards({ trips: [{ trip_id: 't1' }] as never, generated_at: '2026-12-11T08:00:00Z' }),
      true,
    );
  });
});

describe('insightsByTrip', () => {
  it('keys each trip insight by its trip id, and is empty before the cards load', () => {
    assert.equal(insightsByTrip(undefined).size, 0);
    const trips = [{ trip_id: 't1', name: 'Maui' }, { trip_id: 't2', name: 'Tokyo' }] as never;
    const byTrip = insightsByTrip({ trips, generated_at: '2026-12-11T08:00:00Z' });
    assert.equal(byTrip.size, 2);
    assert.equal(byTrip.get('t2')?.name, 'Tokyo');
    assert.equal(byTrip.get('t3'), undefined);
  });
});

describe('reportInsightsLoadFailed', () => {
  const sent: Record<string, unknown>[] = [];
  beforeEach(() => {
    sent.length = 0;
    configureTelemetry({
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return new Response('{}');
      }) as typeof fetch,
    });
  });

  it('logs insights.load_failed with the HTTP status only', () => {
    reportInsightsLoadFailed(new ApiError(503, 'Service Unavailable', 'secret detail'));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].event, 'insights.load_failed');
    assert.equal(sent[0].message, "Couldn't load insights");
    assert.deepEqual(sent[0].context, { status: 503 });
    assert.ok(!JSON.stringify(sent[0]).includes('secret'));
  });

  it('sends no status when the request never got one', () => {
    reportInsightsLoadFailed(new NetworkError());
    assert.equal(sent.length, 1);
    assert.equal(sent[0].context, undefined);
  });
});
