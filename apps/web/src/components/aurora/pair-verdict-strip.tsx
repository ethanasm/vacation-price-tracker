import type { RouteInsights } from "@/lib/api";
import { formatPrice, formatShortDate } from "@/lib/format";
import { type PairVerdict, routeLevelWord, type VerdictCopy, verdictCopy } from "@/lib/pair-verdict";
import styles from "./pair-verdict-strip.module.css";

const TONE_CLASS = {
  learning: "toneLearning",
  lowest: "toneGood",
  near_low: "toneGood",
  above: "toneWarn",
} as const;

function chipText(v: PairVerdict): string {
  switch (v.state) {
    case "learning":
      return "◌ Still learning";
    case "lowest":
      return `● Lowest in ${v.daysTracked} days`;
    case "near_low":
      return "● Near its low";
    case "above":
      return "▲ Above usual";
  }
}

function Headline({ verdict, copy }: { verdict: PairVerdict; copy: VerdictCopy }) {
  if (verdict.state === "learning") {
    const days = verdict.countedDays;
    return (
      <>
        <div className={styles.headline}>{days === 0 ? copy.waiting : copy.tracking(days)}</div>
        <div className={styles.sub}>A verdict needs about 5 days of prices.</div>
      </>
    );
  }
  if (verdict.state === "lowest") {
    return <div className={styles.headline}>{copy.goodTime}</div>;
  }
  return (
    <div className={styles.headline}>
      {formatPrice(verdict.aboveLow)} above its low of {formatPrice(verdict.low)}.
    </div>
  );
}

function Gauge({ verdict }: { verdict: PairVerdict }) {
  const { current, low, high, firstDay } = verdict;
  const span = (high ?? 0) - (low ?? 0);
  const pct = span > 0 && current !== null && low !== null ? ((current - low) / span) * 100 : 0;
  const clamped = Math.min(100, Math.max(0, pct));
  return (
    <div data-testid="verdict-gauge">
      <div className={styles.gauge}>
        <span className={styles.srOnly}>Now {formatPrice(current)}</span>
        <div className={styles.dot} style={{ left: `${clamped}%` }} />
      </div>
      <div className={styles.ends}>
        <span>Low {formatPrice(low)}</span>
        {firstDay && <span>since {formatShortDate(firstDay)}</span>}
        <span>High {formatPrice(high)}</span>
      </div>
    </div>
  );
}

function hasRouteContent(insights: RouteInsights): boolean {
  return routeLevelWord(insights) !== null || (insights.typical_low != null && insights.typical_high != null);
}

function RouteLine({ insights }: { insights: RouteInsights }) {
  const level = routeLevelWord(insights);
  const { typical_low: lo, typical_high: hi } = insights;
  const hasRange = lo != null && hi != null;
  return (
    <div className={styles.route} data-testid="route-line">
      <span aria-hidden="true">✈</span>
      <span>
        {level && (
          <>
            Route fares are <strong className={styles.level}>{level}</strong> right now
          </>
        )}
        {level && hasRange && " · "}
        {hasRange && `usually ${formatPrice(lo)}–${hi.toLocaleString("en-US")}`}
        {" · "}
        <span className={styles.src}>via Google</span>
      </span>
    </div>
  );
}

export function PairVerdictStrip({
  verdict,
  insights,
  flightLabel,
  hotelLabel,
}: Readonly<{
  verdict: PairVerdict;
  insights: RouteInsights | null;
  flightLabel: string | null;
  hotelLabel: string | null;
}>) {
  const names = [flightLabel, hotelLabel].filter(Boolean).join(" + ");
  // A null label is a side that isn't tracked (see pairLabels).
  const copy = verdictCopy({ trackFlights: flightLabel !== null, trackHotels: hotelLabel !== null });
  const showRoute = insights !== null && hasRouteContent(insights);
  const showGauge = verdict.state !== "learning" && verdict.low !== null && verdict.high !== null;
  return (
    <section className={styles.strip} aria-label={copy.label} data-testid="pair-verdict-strip">
      <div className={styles.verdictCol}>
        <div className={styles.kickerRow}>
          <span className={styles.kicker}>Your pick right now</span>
          <span className={`${styles.chip} ${styles[TONE_CLASS[verdict.state]]}`}>{chipText(verdict)}</span>
        </div>
        <Headline verdict={verdict} copy={copy} />
        {names && <div className={styles.src}>{names}</div>}
        {verdict.stale && verdict.lastCheckedAt && (
          <div className={styles.src}>Last checked {formatShortDate(verdict.lastCheckedAt)}</div>
        )}
      </div>
      {showGauge && (
        <div className={styles.gaugeCol}>
          <Gauge verdict={verdict} />
        </div>
      )}
      {insights && showRoute && (
        <div className={styles.routeCol}>
          <RouteLine insights={insights} />
        </div>
      )}
      <div className={`${styles.src} ${styles.footnote}`}>
        {showRoute ? `${copy.range} · route fares via Google Flights` : copy.range}
      </div>
    </section>
  );
}
