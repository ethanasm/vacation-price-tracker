"use client";

import { Bell, Check, Pencil } from "lucide-react";
import {
  type CSSProperties,
  type PointerEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { BudgetLine } from "@/lib/bought";
import { formatPrice } from "@/lib/format";
import { formatMoney } from "@/lib/typed-price";
import {
  chartShape,
  flapEms,
  lowestOf,
  nearestDot,
  type PriceMove,
  type PricePoint,
  quote,
  targetLabel,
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
/** How long a touched day's price stays once the finger lifts, so a tap can be read. */
const LINGER_MS = 2500;

/** The last 30 days. Point, drag or use the arrow keys for a day's own price. */
function Trend({
  points,
  target,
}: Readonly<{ points: PricePoint[]; target: number | null }>) {
  // By day, so a check that lands meanwhile doesn't move the reading. The pointer's day goes before the keyboard's.
  const [pointed, setPointed] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const day = pointed ?? focused;
  const linger = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(linger.current), []);
  const show = (next: string | null) => {
    clearTimeout(linger.current);
    setPointed(next);
  };
  const shape = chartShape(points, target, SPARK);
  const label = targetLabel(shape, SPARK);
  const low = lowestOf(points);
  const lowDot = low ? shape.dots[points.indexOf(low)] : null;
  const last = points.length - 1;
  const found = points.findIndex((point) => point.day === day);
  const index = found === -1 ? last : found;
  const now = shape.dots[last];
  const point = points[index];
  const dot = shape.dots[index];
  const across = (dot.x / SPARK.width) * 100;
  const read = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) * SPARK.width) / box.width;
    show(points[nearestDot(shape.dots, x)].day);
  };
  return (
    <div className={styles.trend} data-testid="price-history">
      <input
        type="range"
        className="sr-only"
        aria-label="Price history, last 30 days"
        aria-valuetext={`${point.label}, ${formatPrice(point.value)}`}
        min={0}
        max={last}
        value={index}
        onChange={(event) => {
          show(null);
          setFocused(points[Number(event.target.value)].day);
        }}
        onFocus={() => setFocused(point.day)}
        onBlur={() => setFocused(null)}
      />
      <div className={styles.plot}>
        {found !== -1 && (
          <div
            className={styles.reading}
            data-testid="reading"
            aria-hidden="true"
            style={{ left: `${across}%`, transform: `translateX(-${across}%)` }}
          >
            {point.label} <b>{formatPrice(point.value)}</b>
          </div>
        )}
        <svg
          className={styles.spark}
          viewBox={`0 0 ${SPARK.width} ${SPARK.height}`}
          aria-hidden="true"
          onPointerDown={read}
          onPointerMove={read}
          onPointerCancel={() => show(null)}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") show(null);
            else linger.current = setTimeout(() => setPointed(null), LINGER_MS);
          }}
        >
          {/* Takes the pointer everywhere, not only on the line. */}
          <rect width={SPARK.width} height={SPARK.height} fill="transparent" />
          <path
            className={styles.sparkGrid}
            d={`M7 0V${SPARK.height}M89 0V${SPARK.height}M171 0V${SPARK.height}M253 0V${SPARK.height}M335 0V${SPARK.height}`}
          />
          <Wash d={shape.area} />
          {shape.targetY !== null && (
            <line
              className={styles.sparkTarget}
              x1="7"
              x2="335"
              y1={shape.targetY}
              y2={shape.targetY}
            />
          )}
          {found !== -1 && (
            <line
              className={styles.sparkGuide}
              x1={dot.x}
              x2={dot.x}
              y1="0"
              y2={SPARK.height}
            />
          )}
          <path className={styles.sparkLine} d={shape.line} />
          {label && (
            <text
              className={styles.sparkLabel}
              x={label.x}
              y={label.y}
              textAnchor={label.anchor}
            >
              Target {formatMoney(target ?? 0)}
            </text>
          )}
          {lowDot && (
            <circle
              className={styles.sparkLow}
              cx={lowDot.x}
              cy={lowDot.y}
              r="4.5"
            />
          )}
          <circle className={styles.sparkNow} cx={now.x} cy={now.y} r="5.5" />
          {found !== -1 && (
            <circle className={styles.sparkRead} cx={dot.x} cy={dot.y} r="6" />
          )}
        </svg>
      </div>
      <div className={styles.axis} aria-hidden="true">
        <span>{points[0].label}</span>
        <span>{points[last].label}</span>
      </div>
    </div>
  );
}

/** What is paid or added besides the tracked price, and what it all comes to. */
function Costs({ lines, note }: Readonly<{ lines: BudgetLine[]; note: string | null }>) {
  if (lines.length === 0) return null;
  return (
    <div className={styles.budget} data-testid="budget">
      {lines.map(({ label, amount }, index) => (
        // Two added costs can have the same name.
        <div key={`${index}-${label}`} className={styles.pair}>
          <span>{label}</span>
          <b>{amount}</b>
        </div>
      ))}
      {note && <small>{note}</small>}
    </div>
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
  /** What is paid or added besides, and what it all comes to. Empty for most trips. */
  costs: BudgetLine[];
  /** Said under them when the traveler added some. */
  costsNote: string | null;
  onEditAlert: () => void;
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
    costs,
    costsNote,
    onEditAlert,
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
        {showsHistory && <Trend points={points} target={target} />}
      </div>
      {showsHistory && low && (
        <div className={styles.bench}>
          <div>
            30-day low <b>{formatPrice(low.value)}</b> {low.label}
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
      <Costs lines={costs} note={costsNote} />
      <div className={styles.tools}>
        <button
          type="button"
          id="open-alert"
          className={styles.alert}
          onClick={onEditAlert}
        >
          <Bell size={18} aria-hidden="true" />
          <span>{alertText}</span>
          <Pencil size={13} className={styles.pencil} aria-hidden="true" />
          <span className="sr-only">, edit price alert</span>
        </button>
      </div>
    </section>
  );
}

/** The board once everything is bought: what it came to, and that nothing is checked any more. */
export function PaidBoard({
  paid,
  people,
  costs,
}: Readonly<{
  /** "$3,670.50" */
  paid: string;
  /** "2 adults" */
  people: string;
  /** What the traveler added, and the total with it. */
  costs: BudgetLine[];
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
      <Costs lines={costs} note={null} />
      <div className={styles.tools}>
        <span className={styles.done}>
          <Check size={18} aria-hidden="true" />
          All bought · Price checks stopped
        </span>
      </div>
    </section>
  );
}
