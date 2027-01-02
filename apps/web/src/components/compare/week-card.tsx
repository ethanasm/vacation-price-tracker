"use client";

import { BedDouble, Check, ChevronRight, Plane, Star } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Flaps } from "@/components/trip-detail/price-board";
import {
  bestDays,
  type ComparisonSearch,
  coversText,
  type DayView,
  dayNote,
  partyText,
  type Saving,
  stateText,
} from "@/lib/compare";
import { formatPrice, formatShortDate } from "@/lib/format";
import { daySpan } from "@/lib/trip-board";
import styles from "./compare.module.css";

/** The selected dates on the dark board: their price, what it holds, and what can be done with them. */
export function WeekCard({
  day,
  search,
  running,
  saving,
  savedTrip,
  tracking,
  action,
  onDetails,
  onTrack,
}: Readonly<{
  day: DayView;
  search: ComparisonSearch;
  running: boolean;
  saving: Saving | null;
  /** The trip these dates already are. */
  savedTrip: string | null;
  tracking: boolean;
  /** What to do from dates that can't be tracked. */
  action: ReactNode;
  onDetails: () => void;
  onTrack: () => void;
}>) {
  const { state, total, week } = day;
  const verified = state === "verified";
  const dates = daySpan(day.depart, day.back);
  const price = total === null ? null : formatPrice(total);
  return (
    <section
      className={styles.board}
      aria-label="Selected dates"
      data-testid="week-card"
    >
      <div className={styles.spread}>
        <strong>{dates}</strong>
        <span className={`${styles.state} ${verified ? styles.stateGood : ""}`}>
          {verified && <Check size={17} aria-hidden="true" />}
          {stateText(state)}
        </span>
      </div>
      {price === null ? (
        <h2 className={styles.noPrice}>
          {state === "waiting" ? "Checking…" : "Price unavailable"}
        </h2>
      ) : (
        <span
          className={`${styles.amount} ${price.length > 6 ? styles.long : ""}`}
        >
          <span className="sr-only">{price}</span>
          <span aria-hidden="true" className={styles.dollar}>
            $
          </span>
          <span aria-hidden="true" style={{ display: "contents" }}>
            <Flaps text={price.slice(1)} />
          </span>
        </span>
      )}
      <div className={styles.covers}>
        {coversText(search, state)} · {partyText(search.adults)} · USD
      </div>
      {saving && (
        <p className={`${styles.saving} ${styles[saving.tone]}`}>
          {saving.text}
        </p>
      )}
      {verified && week ? (
        <>
          <div className={styles.sums}>
            <div className={styles.sum}>
              <span>
                <Plane size={18} aria-hidden="true" /> Round trip
              </span>
              <b>{formatPrice(week.flights ?? null)}</b>
            </div>
            {week.hotel && (
              <div className={styles.sum}>
                <span>
                  <BedDouble size={18} aria-hidden="true" /> Check-in{" "}
                  {formatShortDate(week.hotel.check_in)} · {week.hotel.nights}{" "}
                  {week.hotel.nights === 1 ? "night" : "nights"}
                </span>
                <b>{formatPrice(week.hotel.total)}</b>
              </div>
            )}
          </div>
          <div className={styles.spread}>
            <button
              type="button"
              id="open-details"
              className={styles.details}
              onClick={onDetails}
            >
              Price details <ChevronRight size={17} aria-hidden="true" />
            </button>
            {savedTrip ? (
              <Link href={`/trips/${savedTrip}`} className={styles.yellow}>
                View saved trip <ChevronRight size={17} aria-hidden="true" />
              </Link>
            ) : (
              <button
                type="button"
                id="track-week"
                className={styles.yellow}
                // Not `disabled`, which would lose the focus.
                aria-disabled={tracking}
                onClick={onTrack}
              >
                {tracking ? "Saving…" : `Track ${dates}`}
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <p className={styles.note}>{dayNote(day, running)}</p>
          {action}
        </>
      )}
    </section>
  );
}

/** The few dates looked at closely, cheapest first. */
export function TopOptions({
  days,
  running,
  outcome,
  selected,
  onPick,
}: Readonly<{
  days: DayView[];
  running: boolean;
  /** Why there are none, or fewer than usual. */
  outcome: string | null;
  selected: string;
  onPick: (depart: string) => void;
}>) {
  const best = bestDays(days, running);
  return (
    <section className={styles.options} data-testid="top-options">
      <div className={styles.head}>
        <h2>
          <span className={styles.tile}>
            <Star size={18} aria-hidden="true" />
          </span>
          {running ? "Checking options" : "Top options"}
        </h2>
        <span className={styles.hint}>
          {running ? "Estimates" : `${best.length} verified`}
        </span>
      </div>
      {best.map((day, index) => (
        <button
          key={day.depart}
          type="button"
          className={styles.option}
          aria-pressed={day.depart === selected}
          onClick={() => onPick(day.depart)}
        >
          <span className={styles.radio} aria-hidden="true" />
          <span className={styles.grow}>{daySpan(day.depart, day.back)}</span>
          {index === 0 && !running && (
            <span className={styles.badge}>Lowest</span>
          )}
          <b>{formatPrice(day.total)}</b>
        </button>
      ))}
      {running && best.length === 0 && (
        <p className={styles.hint}>
          Looking up prices for every departure. You can leave this page; it
          goes on.
        </p>
      )}
      {outcome && <p className={styles.hint}>{outcome}</p>}
    </section>
  );
}
