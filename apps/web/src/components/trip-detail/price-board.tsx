"use client";

import { Bell, Check, ChevronRight, Pencil } from "lucide-react";
import { type CSSProperties, useId, useState } from "react";
import type { BudgetLine } from "@/lib/bought";
import { formatPrice } from "@/lib/format";
import { formatMoney } from "@/lib/typed-price";
import {
  chartShape,
  flapEms,
  lowestOf,
  type PriceMove,
  type PricePoint,
  quote,
  type Tracking,
  TRACKING_WORD,
} from "@/lib/trip-board";
import styles from "./trip-detail.module.css";

/** The price on split flaps. After a change only the digits that differ turn over. */
export function Flaps({ text }: Readonly<{ text: string }>) {
  const [shown, setShown] = useState({ text, before: text });
  if (shown.text !== text) setShown({ text, before: shown.text });
  const characters = [...text];
  const before = [...shown.before];
  return characters.map((character, index) => {
    const place = characters.length - 1 - index;
    if (character === "," || character === ".") {
      return (
        <span key={`${character}-${place}`} className={styles.comma}>
          {character}
        </span>
      );
    }
    const old = before[before.length - 1 - place] ?? "";
    const turning = old !== character;
    return (
      <i
        key={`${place}-${character}`}
        className={`${styles.flap} ${turning ? styles.turning : ""}`}
        data-old={turning ? old : undefined}
        style={{ "--place": place } as CSSProperties}
      >
        {character}
      </i>
    );
  });
}

/** The fill under a price line, fading out toward its foot. */
export function Wash({ d }: Readonly<{ d: string }>) {
  const id = useId();
  return (
    <>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop className={styles.wash} />
          <stop className={styles.washEnd} offset="100%" />
        </linearGradient>
      </defs>
      <path d={d} fill={`url(#${id})`} />
    </>
  );
}

const SPARK = { width: 342, height: 123 };

function Spark({
  points,
  target,
}: Readonly<{ points: PricePoint[]; target: number | null }>) {
  const shape = chartShape(points, target, SPARK);
  const low = lowestOf(points);
  const lowDot = low ? shape.dots[points.indexOf(low)] : null;
  const now = shape.dots[shape.dots.length - 1];
  return (
    <svg
      className={styles.spark}
      viewBox={`0 0 ${SPARK.width} ${SPARK.height}`}
      aria-hidden="true"
    >
      <path
        className={styles.sparkGrid}
        d={`M7 0V${SPARK.height}M89 0V${SPARK.height}M171 0V${SPARK.height}M253 0V${SPARK.height}M335 0V${SPARK.height}`}
      />
      <Wash d={shape.area} />
      {shape.targetY !== null && (
        <>
          <line
            className={styles.sparkTarget}
            x1="7"
            x2="335"
            y1={shape.targetY}
            y2={shape.targetY}
          />
          <text
            className={styles.sparkLabel}
            x="7"
            y={shape.targetY < 24 ? shape.targetY + 17 : shape.targetY - 8}
          >
            Target {formatMoney(target ?? 0)}
          </text>
        </>
      )}
      <path className={styles.sparkLine} d={shape.line} />
      {lowDot && (
        <circle
          className={styles.sparkLow}
          cx={lowDot.x}
          cy={lowDot.y}
          r="4.5"
        />
      )}
      <circle className={styles.sparkNow} cx={now.x} cy={now.y} r="5.5" />
    </svg>
  );
}

export interface PriceBoardProps {
  /** "Flights + hotel". */
  covers: string;
  tracking: Tracking;
  total: number | null;
  /** Show the total to the cent: it nearly equals the alert. */
  cents: boolean;
  /** The price shown is the last pick's: the new one is being checked. */
  old: boolean;
  /** In place of a total, or under it: what is going on. */
  message: string | null;
  move: PriceMove | null;
  /** The day the change is counted from, "Jul 12". */
  since: string | null;
  points: PricePoint[];
  typical: number | null;
  target: number | null;
  alertText: string;
  /** What is paid already and the budget it counts toward, once a side is bought. */
  budget: BudgetLine[];
  onOpen: (sheet: "history" | "alert" | "bill", opener: string) => void;
}

/** The trip's one tracked price, how it moved, and where it sits. */
export function PriceBoard(props: Readonly<PriceBoardProps>) {
  const {
    covers,
    tracking,
    total,
    cents,
    old,
    message,
    move,
    since,
    points,
    typical,
    target,
    alertText,
    budget,
    onOpen,
  } = props;
  const text = total === null ? null : quote(total, cents);
  const low = lowestOf(points);
  const showsHistory = points.length > 1 && total !== null && !old;
  return (
    <section
      className={styles.board}
      aria-label="Trip price"
      data-testid="price-board"
    >
      <div className={styles.face}>
        <div>
          <span className={styles.kicker}>
            {TRACKING_WORD[tracking]} · {covers}
          </span>
          {text === null ? (
            <span
              className={`${styles.amount} ${styles.pending}`}
              data-testid="trip-total"
            >
              {old ? "Checking…" : "No total"}
            </span>
          ) : (
            <span
              className={`${styles.amount} ${old ? styles.old : ""} ${text.includes(".") ? styles.fitted : ""}`}
              style={{ "--ems": flapEms(text) } as CSSProperties}
              data-testid="trip-total"
            >
              <span className="sr-only">{text}</span>
              <span aria-hidden="true" className={styles.dollar}>
                $
              </span>
              <span aria-hidden="true" style={{ display: "contents" }}>
                <Flaps text={text.slice(1)} />
              </span>
            </span>
          )}
          {move && showsHistory && (
            <span className={`${styles.move} ${styles[move.direction]}`}>
              <span aria-hidden="true">{move.text}</span>
              <span className="sr-only">{move.spoken}</span> since {since}
            </span>
          )}
        </div>
        {showsHistory && (
          <button
            type="button"
            id="open-history"
            className={styles.trend}
            onClick={() => onOpen("history", "open-history")}
            aria-label={`Price history, last 30 days${low ? `, lowest ${formatPrice(low.value)}` : ""}`}
          >
            <Spark points={points} target={target} />
            <span className={styles.axis}>
              <span className={styles.period}>Last 30 days</span>
              <span>
                Price history <ChevronRight size={15} aria-hidden="true" />
              </span>
            </span>
          </button>
        )}
      </div>
      {showsHistory && low && (
        <div className={styles.bench}>
          <div>
            30-day low <b>{formatPrice(low.value)}</b>
          </div>
          {typical !== null && (
            <div>
              Typical <b>{formatPrice(typical)}</b>
            </div>
          )}
        </div>
      )}
      {message && (
        <p className={styles.learning} role="status">
          {message}
        </p>
      )}
      {budget.length > 0 && (
        <div className={styles.budget} data-testid="budget">
          {budget.map(({ label, amount }) => (
            <div key={label} className={styles.pair}>
              <span>{label}</span>
              <b>{amount}</b>
            </div>
          ))}
        </div>
      )}
      <div className={styles.tools}>
        <button
          type="button"
          id="open-alert"
          className={styles.alert}
          onClick={() => onOpen("alert", "open-alert")}
        >
          <Bell size={18} aria-hidden="true" />
          <span>{alertText}</span>
          <Pencil size={13} className={styles.pencil} aria-hidden="true" />
          <span className="sr-only">, edit price alert</span>
        </button>
        <button
          type="button"
          id="open-bill"
          className={styles.bill}
          onClick={() => onOpen("bill", "open-bill")}
        >
          Breakdown <ChevronRight size={17} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

/** The board once everything is bought: what it came to, and that nothing is checked any more. */
export function PaidBoard({
  paid,
  people,
  onOpen,
}: Readonly<{
  /** "$3,670.50" */
  paid: string;
  /** "2 adults" */
  people: string;
  onOpen: (sheet: "bill", opener: string) => void;
}>) {
  return (
    <section
      className={styles.board}
      aria-label="Trip price"
      data-testid="paid-board"
    >
      <div className={styles.face}>
        <div>
          <span className={styles.kicker}>Paid · {people}</span>
          <span
            className={`${styles.amount} ${paid.includes(".") ? styles.cents : ""}`}
            data-testid="trip-total"
          >
            <span className="sr-only">{paid}</span>
            <span aria-hidden="true" className={styles.dollar}>
              $
            </span>
            <span aria-hidden="true" style={{ display: "contents" }}>
              <Flaps text={paid.slice(1)} />
            </span>
          </span>
          <span className={styles.move}>Trip slot released</span>
        </div>
      </div>
      <div className={styles.tools}>
        <span className={styles.done}>
          <Check size={18} aria-hidden="true" />
          All bought · Price checks stopped
        </span>
        <button
          type="button"
          id="open-bill"
          className={styles.bill}
          onClick={() => onOpen("bill", "open-bill")}
        >
          Breakdown <ChevronRight size={17} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
