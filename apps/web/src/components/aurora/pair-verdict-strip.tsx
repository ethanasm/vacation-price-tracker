import { ArrowDown, ArrowUp, Clock, Plane, type LucideIcon } from "lucide-react";
import type { RouteInsights } from "@/lib/api";
import { formatLocalShortDate, formatPrice, formatShortDate } from "@/lib/format";
import { type PairVerdict, routeLevelWord, type VerdictCopy, verdictCopy } from "@/lib/pair-verdict";
import styles from "./pair-verdict-strip.module.css";

const STATE_CLASS = {
  learning: "learning",
  lowest: "lowest",
  near_low: "near",
  above: "above",
} as const;

const STATE_ICON: Record<PairVerdict["state"], LucideIcon> = {
  learning: Clock,
  lowest: ArrowDown,
  near_low: ArrowDown,
  above: ArrowUp,
};

/** The verdict in words; the icon beside it repeats it, never replaces it. */
function kindText(v: PairVerdict): string {
  switch (v.state) {
    case "learning":
      return "Still learning";
    case "lowest":
      return `Lowest in ${v.daysTracked} days`;
    case "near_low":
      return "Near its low";
    case "above":
      return "Above usual";
  }
}

function Headline({ verdict, copy }: { verdict: PairVerdict; copy: VerdictCopy }) {
  if (verdict.state === "learning") {
    const days = verdict.countedDays;
    return (
      <>
        <h3 className={styles.headline}>{days === 0 ? copy.waiting : copy.tracking(days)}</h3>
        <p className={styles.sub}>A verdict needs about 5 days of prices.</p>
      </>
    );
  }
  if (verdict.state === "lowest") {
    return <h3 className={styles.headline}>{copy.goodTime}</h3>;
  }
  return (
    <h3 className={styles.headline}>
      {formatPrice(verdict.aboveLow)} above its low of {formatPrice(verdict.low)}.
    </h3>
  );
}

function Gauge({ verdict }: { verdict: PairVerdict }) {
  const { current, low, high, firstDay } = verdict;
  const span = (high ?? 0) - (low ?? 0);
  const pct = span > 0 && current !== null && low !== null ? ((current - low) / span) * 100 : 0;
  const clamped = Math.min(100, Math.max(0, pct));
  return (
    <div data-testid="verdict-gauge" className={styles.gaugeBlock}>
      <div className={styles.gauge}>
        <span className={styles.srOnly}>Now {formatPrice(current)}</span>
        <div className={styles.marker} style={{ left: `calc(${clamped / 100} * (100% - 10px))` }} />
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
      <Plane className={styles.routeIcon} aria-hidden="true" />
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
  const Icon = STATE_ICON[verdict.state];
  return (
    <section
      className={`${styles.verdict} ${styles[STATE_CLASS[verdict.state]]}`}
      aria-label={copy.label}
      data-testid="pair-verdict-strip"
    >
      <div className={styles.kind}>
        <span className={styles.square}>
          <Icon className={styles.squareIcon} aria-hidden="true" strokeWidth={3} />
        </span>
        <span>{kindText(verdict)}</span>
      </div>
      <Headline verdict={verdict} copy={copy} />
      {names && <p className={styles.note}>{names}</p>}
      {verdict.stale && verdict.lastCheckedAt && (
        <p className={styles.note}>Last checked {formatLocalShortDate(verdict.lastCheckedAt)}</p>
      )}
      {showGauge && <Gauge verdict={verdict} />}
      {insights && showRoute && (
        <div className={styles.routeCol}>
          <RouteLine insights={insights} />
        </div>
      )}
      <p className={styles.footnote}>
        {showRoute ? `${copy.range} · route fares via Google Flights` : copy.range}
      </p>
    </section>
  );
}
