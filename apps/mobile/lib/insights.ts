/**
 * Pure helpers for the home insights section (web twin: apps/web/src/lib/insights.ts).
 *
 * The API writes every string of a verdict (chip, line, detail, spark label);
 * the clients keep only the static chrome copy below, the chip tones and the
 * sparkline geometry.
 */
import type { components } from '@/lib/api/types';
import { ApiError } from '@/lib/api/errors';
import { logClientEvent } from '@/lib/telemetry';

export type SideInsight = components['schemas']['SideInsight'];
export type SideAction = SideInsight['action'];
export type InsightsResponse = components['schemas']['InsightsResponse'];
export type TripInsight = components['schemas']['TripInsight'];
export type InsightsSource = components['schemas']['InsightsSummary']['source'];

/** A sparkline point. The API sends `price` as a number; a string is parsed too. */
export interface SparkInput {
  price: number | string;
}

export type InsightTone = 'good' | 'warn' | 'neutral';

export const INSIGHTS_FOOTNOTE =
  "Reads come from your own price history and Google's route fares. They describe the trend, not a forecast.";
export const INSIGHTS_ERROR = "Couldn't load insights.";
export const INSIGHTS_RETRY = 'Try again';

/** Chip tone per action: buy now and good price are good, wait and above its low warn. */
export function actionTone(action: SideAction): InsightTone {
  switch (action) {
    case 'buy_now':
    case 'good_price':
      return 'good';
    case 'wait':
    case 'above_low':
      return 'warn';
    default:
      return 'neutral';
  }
}

export function summaryKicker(source: InsightsSource): string {
  return source === 'ai' ? 'AI summary' : 'Summary';
}

const round = (n: number): number => Math.round(n * 100) / 100;

export interface SparklineGeometry {
  path: string;
  last: { x: number; y: number };
}

/**
 * Line geometry for a sparkline in a `width` x `height` box, inset by `pad`.
 * Points are spaced evenly (gaps in the days were already skipped by the API),
 * the highest price at the top. Unparseable prices are skipped, never drawn
 * as zero. Null when fewer than two points remain.
 */
export function sparklineGeometry(
  points: readonly SparkInput[],
  width: number,
  height: number,
  pad = 0,
): SparklineGeometry | null {
  const prices = points.map((p) => Number(p.price)).filter((n) => Number.isFinite(n));
  if (prices.length < 2) return null;
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const innerW = width - 2 * pad;
  const innerH = height - 2 * pad;
  const coords = prices.map((price, i) => ({
    x: round(pad + (i / (prices.length - 1)) * innerW),
    y: round(max === min ? height / 2 : pad + ((max - price) / (max - min)) * innerH),
  }));
  const path = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x} ${c.y}`).join(' ');
  return { path, last: coords[coords.length - 1] };
}

/** The SVG path string for a sparkline, or `''` when there is nothing to draw. */
export function sparklinePath(points: readonly SparkInput[], width: number, height: number, pad = 0): string {
  return sparklineGeometry(points, width, height, pad)?.path ?? '';
}

/** A verdict as one screen-reader label: its card reads as one element, sparkline included. */
export function verdictSpoken(
  verdict: Pick<SideInsight, 'chip' | 'line' | 'detail' | 'spark_label'>,
): string {
  const parts = [verdict.chip, verdict.line, verdict.detail, verdict.spark_label];
  return `${parts.flatMap((part) => (part ? [part.replace(/[.\s]+$/, '')] : [])).join('. ')}.`;
}

/**
 * Whether the section shows at all. With none (every trip paused or past)
 * there is no heading, no summary request and no summary: a summary of
 * nothing would only say "Nothing is at a good price right now."
 */
export function hasInsightCards(data: InsightsResponse | undefined): boolean {
  return (data?.trips.length ?? 0) > 0;
}

/** Each trip's verdict by trip id, for its card. A trip with nothing left to track has none. */
export function verdictsByTrip(data: InsightsResponse | undefined): Map<string, SideInsight> {
  return new Map((data?.trips ?? []).flatMap((trip) => (trip.verdict ? [[trip.trip_id, trip.verdict] as const] : [])));
}

/** Reports a failed cards load: the event, a fixed message and the HTTP status, nothing else. */
export function reportInsightsLoadFailed(error: unknown): void {
  const status = error instanceof ApiError ? error.status : undefined;
  logClientEvent('insights.load_failed', {
    message: "Couldn't load insights",
    context: status === undefined ? undefined : { status },
  });
}
