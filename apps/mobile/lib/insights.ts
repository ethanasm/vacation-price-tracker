/**
 * Pure helpers for the home insights section (web twin: apps/web/src/lib/insights.ts).
 *
 * The API writes every card string (chip, line, detail, headline, spark
 * label); the clients keep only the static chrome copy below, the side
 * labels, the chip tones and the sparkline geometry.
 */
import type { components } from '@/lib/api/types';
import { ApiError } from '@/lib/api/errors';
import { logClientEvent } from '@/lib/telemetry';

export type SideInsight = components['schemas']['SideInsight'];
export type SideAction = SideInsight['action'];
export type SideKind = SideInsight['kind'];
export type InsightsResponse = components['schemas']['InsightsResponse'];
export type TripInsight = components['schemas']['TripInsight'];
export type InsightsSource = components['schemas']['InsightsSummary']['source'];

/** A sparkline point. The API sends `price` as a number; a string is parsed too. */
export interface SparkInput {
  price: number | string;
}

export type InsightTone = 'good' | 'warn' | 'neutral';

export const INSIGHTS_HEADING = 'Insights';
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

/** Row label. "Cheapest" unless it is the hotel you picked. */
export function sideLabel(kind: SideKind, picked = false): string {
  if (picked) return 'Your hotel';
  return kind === 'flight' ? 'Cheapest flights' : 'Cheapest hotel';
}

export function summaryKicker(source: InsightsSource): string {
  return source === 'ai' ? 'AI summary' : 'Summary';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function shortDate(iso: string): string {
  const [, mo, dom] = iso.split('-');
  const month = MONTHS[Number.parseInt(mo, 10) - 1];
  return month && dom ? `${month} ${Number.parseInt(dom, 10)}` : iso;
}

/** `Mar 3 – Mar 10`, or `Mar 3` for a one-way trip. */
export function insightDates(depart: string, ret: string | null | undefined): string {
  return ret ? `${shortDate(depart)} – ${shortDate(ret)}` : shortDate(depart);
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

type LabelSide = Pick<SideInsight, 'kind' | 'picked' | 'chip' | 'line' | 'detail' | 'spark_label'>;
type LabelCard = Pick<TripInsight, 'name' | 'depart_date' | 'return_date' | 'headline'> & {
  flights: LabelSide | null;
  hotels: LabelSide | null;
};

const sentence = (s: string): string => s.replace(/[.\s]+$/, '');

/**
 * The whole card as one screen-reader label. The card is a single pressable,
 * which reads as one element (and hides the sparkline's own label on iOS), so
 * the label carries everything: name, dates, headline, then per side its row
 * label and chip, line, detail and the sparkline description.
 */
export function insightCardLabel(card: LabelCard): string {
  const parts = [`${card.name}, ${insightDates(card.depart_date, card.return_date)}`, card.headline];
  for (const side of [card.flights, card.hotels]) {
    if (!side) continue;
    const label = sideLabel(side.kind, side.picked);
    if (side.chip) parts.push(`${label}: ${side.chip}`, side.line);
    else parts.push(`${label}: ${side.line}`);
    if (side.detail) parts.push(side.detail);
    if (side.spark_label) parts.push(side.spark_label);
  }
  return `${parts.map(sentence).join('. ')}.`;
}

/**
 * Whether the section shows at all. With no cards (every trip paused or past)
 * there is no heading, no summary request and no summary: a summary of
 * nothing would only say "Nothing is at a good price right now."
 */
export function hasInsightCards(data: InsightsResponse | undefined): boolean {
  return (data?.trips.length ?? 0) > 0;
}

/** Each trip's insight by trip id, for the phone's trip rows. */
export function insightsByTrip(data: InsightsResponse | undefined): Map<string, TripInsight> {
  return new Map((data?.trips ?? []).map((trip) => [trip.trip_id, trip]));
}

/** Reports a failed cards load: the event, a fixed message and the HTTP status, nothing else. */
export function reportInsightsLoadFailed(error: unknown): void {
  const status = error instanceof ApiError ? error.status : undefined;
  logClientEvent('insights.load_failed', {
    message: "Couldn't load insights",
    context: status === undefined ? undefined : { status },
  });
}
