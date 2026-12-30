/**
 * Pure helpers for the home page's insights column. The API writes every
 * piece of card copy (chips, lines, details, headlines, sparkline labels);
 * the client keeps only the static chrome copy and the sparkline geometry.
 */
import type { SideInsight, SparkPoint } from "@/lib/api";

/** Chrome copy, identical on web and mobile. */
export const INSIGHTS_COPY = {
  heading: "Insights",
  kickerAi: "AI summary",
  kickerFallback: "Summary",
  footnote:
    "Reads come from your own price history and Google's route fares. They describe the trend, not a forecast.",
  error: "Couldn't load insights.",
  retry: "Try again",
} as const;

export type InsightAction = SideInsight["action"];
export type InsightTone = "good" | "warn" | "neutral";

/** Chip tone for a side's action. A booked side has no chip; it reads neutral. */
export function actionTone(action: InsightAction): InsightTone {
  switch (action) {
    case "buy_now":
    case "good_price":
      return "good";
    case "wait":
    case "above_low":
      return "warn";
    case "learning":
    case "booked":
      return "neutral";
  }
}

/** Row label. "Cheapest" unless it is the hotel you picked. */
export function sideLabel(kind: SideInsight["kind"], picked = false): string {
  if (picked) return "Your hotel";
  return kind === "flight" ? "Cheapest flights" : "Cheapest hotel";
}

/** Inset from the box edge, so the end dot and the stroke aren't clipped. */
export const SPARK_PAD = 3;

export interface SparkGeometry {
  /** SVG path data for the line. */
  d: string;
  /** The newest point, where the dot sits. */
  end: { x: number; y: number };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Sparkline geometry for a side's priced days, oldest first. Points are spaced
 * evenly (one per priced day, so gaps are skipped rather than drawn as zero);
 * the low sits at the bottom and the high at the top. A flat series is a level
 * line through the middle. Fewer than two points give nothing.
 */
export function sparklinePath(
  points: readonly SparkPoint[],
  width: number,
  height: number
): SparkGeometry | null {
  const prices = points.map((p) => p.price).filter(Number.isFinite);
  if (prices.length < 2) return null;

  const min = Math.min(...prices);
  const span = Math.max(...prices) - min;
  const innerW = width - 2 * SPARK_PAD;
  const innerH = height - 2 * SPARK_PAD;
  const step = innerW / (prices.length - 1);

  const coords = prices.map((price, i) => ({
    x: round2(SPARK_PAD + i * step),
    y: round2(span === 0 ? height / 2 : SPARK_PAD + ((min + span - price) / span) * innerH),
  }));
  const d = coords.map(({ x, y }, i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join(" ");
  return { d, end: coords[coords.length - 1] };
}
