import { ArrowDown, ArrowUp } from "lucide-react";
import { Sparkline } from "@/components/insights/sparkline";
import { Chip } from "@/components/ui/chip";
import type { SideInsight } from "@/lib/api";
import { actionTone } from "@/lib/insights";
import styles from "./trip-row.module.css";

// Words and an icon, never colour alone: low reads down, above reads up.
const TONE = {
  good: { kind: "low", icon: ArrowDown, className: styles.toneGood },
  warn: { kind: "above", icon: ArrowUp, className: styles.toneWarn },
  neutral: { kind: "learn", icon: undefined, className: styles.toneNeutral },
} as const;

/** A trip's verdict on its row: the words the trip page shows, and the total's recent path. */
export function VerdictLine({ verdict, tripId }: Readonly<{ verdict: SideInsight; tripId: string }>) {
  const tone = TONE[actionTone(verdict.action)];
  return (
    <div className={styles.verdict} data-testid={`trip-verdict-${tripId}`}>
      {verdict.chip && (
        <Chip kind={tone.kind} icon={tone.icon}>
          {verdict.chip}
        </Chip>
      )}
      <span className={styles.verdictText}>
        <span className={styles.verdictLine}>{verdict.line}</span>
        {verdict.detail && <small className={styles.verdictDetail}>{verdict.detail}</small>}
      </span>
      {verdict.spark_label && (
        <Sparkline
          points={verdict.points}
          label={verdict.spark_label}
          testId={`trip-sparkline-${tripId}`}
          className={`${styles.verdictSpark} ${tone.className}`}
        />
      )}
    </div>
  );
}
