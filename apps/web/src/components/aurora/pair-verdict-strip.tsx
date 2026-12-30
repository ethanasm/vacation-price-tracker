import { ArrowDown, ArrowUp, Clock, Loader2, type LucideIcon, Minus } from "lucide-react";
import type { SideInsight } from "@/lib/api";
import { formatPrice, formatLocalShortDate } from "@/lib/format";
import { parsePrice } from "@/lib/price-history";
import type { ReactNode } from "react";
import styles from "./pair-verdict-strip.module.css";

/** The panel's look per verdict. The words come from the API; colour only repeats them. */
const LOOK: Record<SideInsight["action"], { className: string; icon: LucideIcon }> = {
  buy_now: { className: styles.lowest, icon: ArrowDown },
  good_price: { className: styles.near, icon: ArrowDown },
  wait: { className: styles.above, icon: ArrowUp },
  above_low: { className: styles.above, icon: ArrowUp },
  typical: { className: styles.learning, icon: Minus },
  learning: { className: styles.learning, icon: Clock },
  booked: { className: styles.learning, icon: Clock },
};

function Gauge({ verdict }: Readonly<{ verdict: SideInsight }>) {
  const current = parsePrice(verdict.current);
  const low = parsePrice(verdict.low);
  const high = parsePrice(verdict.high);
  if (current === null || low === null || high === null || high <= low) return null;
  const share = Math.min(1, Math.max(0, (current - low) / (high - low)));
  return (
    <div data-testid="verdict-gauge" className={styles.gaugeBlock}>
      <div className={styles.gauge}>
        <span className={styles.srOnly}>Now {formatPrice(current)}</span>
        <div className={styles.marker} style={{ left: `calc(${share} * (100% - 10px))` }} />
      </div>
      <div className={styles.ends}>
        <span>Low {formatPrice(low)}</span>
        {verdict.since && <span>since {formatLocalShortDate(verdict.since)}</span>}
        <span>High {formatPrice(high)}</span>
      </div>
    </div>
  );
}

/**
 * The trip's verdict: the same words the trips list shows, from the API
 * (`trip.verdict`), then what it is about and where today's price sits
 * between the lowest and highest tracked. `updating` is a new pick whose
 * price is still on its way.
 */
export function PairVerdictStrip({
  verdict,
  flightLabel,
  hotelLabel,
  updating = false,
  children,
}: Readonly<{
  verdict: SideInsight | null;
  flightLabel: string | null;
  hotelLabel: string | null;
  updating?: boolean;
  /** What to do about it, under the numbers. */
  children?: ReactNode;
}>) {
  const names = [flightLabel, hotelLabel].filter(Boolean).join(" + ");
  const shown = updating ? null : verdict;
  const look = LOOK[shown?.action ?? "learning"] ?? LOOK.learning;
  const Icon = look.icon;
  return (
    <section className={`${styles.verdict} ${look.className}`} aria-label="Price verdict" data-testid="pair-verdict-strip">
      {/* The same lines a verdict has, so the panel keeps its height when one lands. */}
      {updating && (
        <div className={styles.kind}>
          <span className={styles.square}>
            <Loader2 className={`${styles.squareIcon} animate-spin motion-reduce:animate-none`} aria-hidden="true" strokeWidth={3} />
          </span>
          <span>Updating</span>
        </div>
      )}
      {shown?.chip && (
        <div className={styles.kind}>
          <span className={styles.square}>
            <Icon className={styles.squareIcon} aria-hidden="true" strokeWidth={3} />
          </span>
          <span data-testid="verdict-chip">{shown.chip}</span>
        </div>
      )}
      <h3 className={styles.headline}>{shown?.line ?? (updating ? "Checking your new pick's price" : "Waiting for the next check")}</h3>
      {names && <p className={styles.note}>{names}</p>}
      {shown && <Gauge verdict={shown} />}
      {shown?.detail && <p className={styles.footnote}>{shown.detail}</p>}
      {updating && <p className={styles.footnote}>This usually takes under 30 seconds.</p>}
      {children && <div className={styles.asks}>{children}</div>}
    </section>
  );
}
