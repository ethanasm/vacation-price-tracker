import Link from "next/link";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Chip } from "@/components/ui/chip";
import type { SideInsight, TripInsight } from "@/lib/api";
import { formatShortDate } from "@/lib/format";
import { actionTone, sideLabel } from "@/lib/insights";
import { Sparkline } from "./sparkline";
import styles from "./insights.module.css";

const TONE_CLASS = { good: styles.toneGood, warn: styles.toneWarn, neutral: styles.toneNeutral } as const;
// Words and an icon, never colour alone: low reads down, above reads up.
const TONE_CHIP = {
  good: { kind: "low", icon: ArrowDown },
  warn: { kind: "above", icon: ArrowUp },
  neutral: { kind: "learn", icon: undefined },
} as const;

/** One side's read. Every string comes from the API and is rendered as text. */
function SideRow({ side, tripId }: Readonly<{ side: SideInsight; tripId: string }>) {
  const tone = actionTone(side.action);
  return (
    <div className={styles.side} data-testid={`insight-side-${side.kind}-${tripId}`}>
      <div className={styles.sideHead}>
        <span className={styles.sideLabel}>{sideLabel(side.kind, side.picked)}</span>
        {side.chip && (
          <Chip kind={TONE_CHIP[tone].kind} icon={TONE_CHIP[tone].icon} className={TONE_CLASS[tone]}>
            {side.chip}
          </Chip>
        )}
      </div>
      <div className={styles.sideBody}>
        <div className={styles.sideText}>
          <p className={styles.line}>{side.line}</p>
          {side.detail && <p className={styles.detail}>{side.detail}</p>}
        </div>
        {side.spark_label && (
          <Sparkline
            points={side.points}
            label={side.spark_label}
            testId={`insight-sparkline-${side.kind}-${tripId}`}
            className={TONE_CLASS[tone]}
          />
        )}
      </div>
    </div>
  );
}

/** A trip's card: header, then a row per side it tracks or bought. The whole card opens the trip. */
export function TripInsightCard({ trip }: Readonly<{ trip: TripInsight }>) {
  const dates = trip.return_date
    ? `${formatShortDate(trip.depart_date)} – ${formatShortDate(trip.return_date)}`
    : formatShortDate(trip.depart_date);
  return (
    <article className={styles.card} data-testid={`insight-card-${trip.trip_id}`}>
      <div className={styles.cardHead}>
        <h3 className={styles.cardName}>
          <Link href={`/trips/${trip.trip_id}`} className={styles.cardLink}>
            {trip.name}
          </Link>
        </h3>
        <span className={styles.cardDates}>{dates}</span>
      </div>
      <p className={styles.headline}>{trip.headline}</p>
      {trip.flights && <SideRow side={trip.flights} tripId={trip.trip_id} />}
      {trip.hotels && <SideRow side={trip.hotels} tripId={trip.trip_id} />}
    </article>
  );
}
