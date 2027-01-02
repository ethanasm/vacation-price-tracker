"use client";

import { Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { TripDetail } from "@/lib/api";
import {
  type ChartLine,
  choiceLabel,
  type ComparedSet,
  type CompareOptions,
  difference,
  FIRST_OPTIONS,
  legNames,
  LETTERS,
  linesShape,
  MAX_COMPARED,
  optionRows,
  priceOn,
  rowDetails,
  rowFacts,
  showAllLabel,
  spokenDay,
  unbroken,
} from "@/lib/compare-flights";
import { formatPrice } from "@/lib/format";
import { localDayKey } from "@/lib/local-day";
import { nearestDot, targetLabel } from "@/lib/trip-board";
import { formatMoney } from "@/lib/typed-price";
import styles from "./trip-detail.module.css";
import type { Reading } from "./use-reading";

/** `right` is kept for the letters at the lines' ends. */
const BOX = { width: 342, height: 168, right: 24 };
const LINE = ["lineTracked", "lineA", "lineB", "lineC"] as const;
const colorOf = (slot: number) => styles[LINE[slot + 1]];

export interface Compare {
  /** The tracked flights, then the compared ones. */
  lines: ChartLine[];
  sets: ComparedSet[];
  legs: NonNullable<TripDetail["legs"]>;
  /** Each check's hotel price, when the trip's total has one: what a set is listed with. */
  hotels: ReadonlyMap<string, number> | null;
  /** The viewer's day of the newest check. */
  checkedDay: string;
  /** Changes when the list of flights to add may have. */
  version: string;
  /** What is being saved: a set's id, or the keys of one being added. */
  saving: string | null;
  load: (chosen: Record<string, string>) => Promise<CompareOptions>;
  onAdd: (keys: string[]) => Promise<boolean>;
  onRemove: (id: string) => Promise<boolean>;
  onTrack: (id: string) => Promise<boolean>;
}

/** The last 30 days of every set of flights, on one scale. */
export function LinesChart({
  lines,
  target,
  reading,
  open,
}: Readonly<{ lines: ChartLine[]; target: number | null; reading: Reading; open: string | null }>) {
  const shape = linesShape(
    lines.map((line) => line.points),
    target,
    BOX,
  );
  const { days, targetY } = shape;
  if (days.length === 0) return null;
  const drawn = shape.lines.map((line) => line.dots.filter((dot) => dot !== null)).filter((dots) => dots.length > 0);
  const label = targetLabel({ dots: drawn[0], targetY }, { width: BOX.width - BOX.right + 7, height: BOX.height }, drawn.slice(1));
  const last = days.length - 1;
  const found = days.findIndex(({ day }) => day === reading.day);
  const index = found === -1 ? last : found;
  const day = days[index];
  const across = (day.x / BOX.width) * 100;
  const edge = BOX.width - 9;
  return (
    <div className={styles.trend} data-testid="price-history">
      <input
        type="range"
        className="sr-only"
        aria-label="Price history, last 30 days"
        aria-valuetext={spokenDay(lines, day)}
        min={0}
        max={last}
        value={index}
        onChange={(event) => reading.step(days[Number(event.target.value)].day)}
        onFocus={() => reading.focus(day.day)}
        onBlur={() => reading.focus(null)}
      />
      <div className={styles.plot}>
        {found !== -1 && (
          <div
            className={styles.reading}
            data-testid="reading"
            aria-hidden="true"
            style={{ left: `${across}%`, transform: `translateX(-${across}%)` }}
          >
            {day.label}
          </div>
        )}
        <svg
          className={styles.spark}
          viewBox={`0 0 ${BOX.width} ${BOX.height}`}
          aria-hidden="true"
          {...reading.pointer(BOX.width, (x) => days[nearestDot(days, x)].day)}
        >
          {/* Takes the pointer everywhere, not only on the lines. */}
          <rect width={BOX.width} height={BOX.height} fill="transparent" />
          <path
            className={styles.sparkGrid}
            d={[8, 83.5, 159, 234.5, 310].map((x) => `M${x} 0V${BOX.height}`).join("")}
          />
          {targetY !== null && (
            <line className={styles.sparkTarget} x1="8" x2={BOX.width - BOX.right - 8} y1={targetY} y2={targetY} />
          )}
          {found !== -1 && <line className={styles.sparkGuide} x1={day.x} x2={day.x} y1="0" y2={BOX.height} />}
          {/* The tracked line goes on top. */}
          {lines
            .map((line, i) => ({ line, drawn: shape.lines[i] }))
            .reverse()
            .map(({ line, drawn: { solid, gap, dots, start, end, badge } }) => {
              const dot = found === -1 ? null : dots[index];
              return (
                end && (
                  <g
                    key={line.slot}
                    className={`${colorOf(line.slot)} ${open !== null && open !== (line.id ?? "tracked") ? styles.faded : ""}`}
                    data-testid={`line-${line.slot < 0 ? "tracked" : LETTERS[line.slot]}`}
                  >
                    {gap && <path className={styles.lineGap} d={gap} />}
                    <path className={styles.lineDays} d={solid} />
                    {start && <circle className={styles.lineStart} cx={start.x} cy={start.y} r="4" />}
                    <circle className={styles.lineEnd} cx={end.x} cy={end.y} r="4" />
                    {dot && <circle className={styles.lineRead} cx={dot.x} cy={dot.y} r="5.5" />}
                    <circle className={styles.lineEnd} cx={edge} cy={badge} r="8.5" />
                    {line.slot >= 0 && (
                      <text className={styles.lineLetter} x={edge} y={badge + 4} textAnchor="middle">
                        {LETTERS[line.slot]}
                      </text>
                    )}
                  </g>
                )
              );
            })}
          {label && (
            <text className={`${styles.sparkLabel} ${styles.lineLabel}`} x={label.x} y={label.y} textAnchor={label.anchor}>
              Target {formatMoney(target ?? 0)}
            </text>
          )}
        </svg>
      </div>
      <div className={styles.axis} aria-hidden="true">
        <span>{days[0].label}</span>
        {last > 0 && <span>{days[last].label}</span>}
      </div>
    </div>
  );
}

interface RowsProps extends Compare {
  day: string | null;
  open: string | null;
  onOpen: (id: string | null) => void;
  /** Off while the tracked flights have no price of their own. */
  canAdd: boolean;
}

/** Under the chart: each line's price, and the flights that can be added. */
export function CompareBoard(props: Readonly<RowsProps>) {
  const { lines, sets, saving, canAdd } = props;
  const [adding, setAdding] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  // The button pressed is gone afterwards, so focus goes to what took its place.
  const [refocus, setRefocus] = useState(false);
  useEffect(() => {
    if (!refocus) return;
    (add.current ?? title.current)?.focus();
    setRefocus(false);
  }, [refocus]);
  const full = sets.length >= MAX_COMPARED;
  const remove = async (id: string) => {
    if (saving !== null) return;
    if (await props.onRemove(id)) {
      props.onOpen(null);
      setRefocus(true);
    }
  };
  return (
    <>
      {lines.length > 1 && <LineRows {...props} titleRef={title} onRemove={remove} />}
      {canAdd &&
        (adding ? (
          <AddFlights
            {...props}
            onDone={() => {
              setAdding(false);
              setRefocus(true);
            }}
          />
        ) : full ? (
          <p className={styles.addNote}>Remove one to add another.</p>
        ) : (
          <button ref={add} type="button" className={styles.addOpen} onClick={() => setAdding(true)}>
            <Plus size={22} aria-hidden="true" />
            {sets.length > 0 ? "Add more flights" : "Add flights to the chart"}
          </button>
        ))}
    </>
  );
}

function LineRows({
  lines,
  legs,
  day,
  open,
  saving,
  titleRef,
  onOpen,
  onRemove,
  onTrack,
}: Readonly<Omit<RowsProps, "onRemove"> & { titleRef: React.Ref<HTMLHeadingElement>; onRemove: (id: string) => void }>) {
  const id = useId();
  const { days } = linesShape(
    lines.map((line) => line.points),
    null,
    BOX,
  );
  const read = days.find((each) => each.day === day);
  const shown = read ?? days.at(-1);
  const today = !read && (!shown || shown.day === localDayKey(new Date().toISOString()));
  const tracked = priceOn(lines[0], days, read?.day ?? null);
  const names = legNames(legs);
  return (
    <div className={styles.lines} data-testid="compared-flights">
      <h2 ref={titleRef} tabIndex={-1} className={styles.linesTitle}>
        {today || !shown ? "Prices today" : `Prices on ${shown.label}`}
      </h2>
      <ul>
        {lines.map((line) => {
          const other = line.slot >= 0;
          const key = line.id ?? "tracked";
          const isOpen = open === key;
          const price = priceOn(line, days, read?.day ?? null);
          const gap = other ? difference(price, tracked) : null;
          return (
            <li key={key} className={isOpen ? styles.lineOpen : undefined} aria-busy={saving === line.id && other}>
              <div className={styles.lineRow}>
                <button
                  type="button"
                  className={styles.lineToggle}
                  aria-expanded={isOpen}
                  aria-controls={isOpen ? `${id}-${key}` : undefined}
                  onClick={() => onOpen(isOpen ? null : key)}
                >
                  <span className={`${styles.badge} ${colorOf(line.slot)}`} aria-hidden={!other}>
                    {other && LETTERS[line.slot]}
                  </span>
                  <span className={styles.lineName}>
                    <b>{unbroken(line.name)}</b>
                    <small>{rowFacts(line, days)}</small>
                  </span>
                  <span className={styles.linePrice}>
                    {price === null ? <em>No price</em> : <b>{formatPrice(price)}</b>}
                    {gap && <small className={styles[gap.direction]}>{gap.text}</small>}
                  </span>
                </button>
                {other && line.id && (
                  <button
                    type="button"
                    className={styles.lineRemove}
                    aria-label={`Remove ${line.name} from the chart`}
                    aria-disabled={saving !== null || undefined}
                    onClick={() => onRemove(line.id as string)}
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                )}
              </div>
              {isOpen && (
                <div id={`${id}-${key}`} className={styles.lineDetails}>
                  {rowDetails(line, names).map((detail, i) => (
                    <p key={`${i}-${detail}`}>{detail}</p>
                  ))}
                  {other && line.id && (
                    <button
                      type="button"
                      className={styles.boardLink}
                      aria-disabled={saving !== null || undefined}
                      onClick={async () => {
                        if (saving === null && (await onTrack(line.id as string))) onOpen(null);
                      }}
                    >
                      {saving === line.id ? "Saving…" : "Track these instead"}
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The flights that have a price, cheapest first. It opens in place, under the chart. */
function AddFlights({
  lines,
  sets,
  legs,
  hotels,
  checkedDay,
  version,
  saving,
  load,
  onAdd,
  onRemove,
  onDone,
}: Readonly<Compare & { onDone: () => void }>) {
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [found, setFound] = useState<CompareOptions | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [all, setAll] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  useEffect(() => {
    let here = true;
    setFailed(false);
    load(chosen).then(
      (next) => here && setFound(next),
      () => here && setFailed(true),
    );
    return () => {
      here = false;
    };
  }, [load, chosen, version, attempt]);

  const names = legNames(legs);
  const full = sets.length >= MAX_COMPARED;
  const firstDay =
    lines
      .flatMap((line) => line.points[0]?.day ?? [])
      .sort((a, b) => a.localeCompare(b))[0] ?? null;
  const rows = found ? optionRows(found, legs, sets, { hotels, firstDay, checkedDay }) : [];
  const shown = all ? rows : rows.slice(0, FIRST_OPTIONS);
  const filtered = Object.keys(chosen).length > 0;
  const choose = (leg: string, key: string) => {
    setAll(false);
    setChosen(({ [leg]: _, ...rest }) => (key ? { ...rest, [leg]: key } : rest));
  };
  return (
    <section className={styles.add} aria-label="Add flights" data-testid="add-flights">
      <div className={styles.addHead}>
        <h2 ref={title} tabIndex={-1}>
          Add flights
        </h2>
        <button type="button" className={styles.boardLink} onClick={onDone}>
          Done
        </button>
      </div>
      {found && (filtered || rows.length > 0) && (
        <div className={styles.addFilters}>
          {legs.map((leg, i) => (
            <select
              key={leg.id}
              aria-label={`${names[i]} flight`}
              value={chosen[leg.id] ?? ""}
              onChange={(event) => choose(leg.id, event.target.value)}
            >
              <option value="">{names[i]}: {names[i] === "Out" || names[i] === "Back" ? "any flight" : "any"}</option>
              {(found.legs.find((each) => each.leg_id === leg.id)?.flights ?? []).map((flight) => (
                <option key={flight.key} value={flight.key}>
                  {choiceLabel(flight)}
                </option>
              ))}
            </select>
          ))}
        </div>
      )}
      {full && <p className={styles.addFull}>Three at most. Remove one to add another.</p>}
      {failed ? (
        <p className={styles.addEmpty} role="alert">
          Couldn't load the flights.{" "}
          <button type="button" className={styles.boardLink} onClick={() => setAttempt((count) => count + 1)}>
            Try again
          </button>
        </p>
      ) : !found ? (
        <p className={styles.addEmpty} role="status">
          Loading flights…
        </p>
      ) : rows.length === 0 ? (
        <p className={styles.addEmpty}>
          {filtered ? (
            <>
              No price found for these together.{" "}
              <button type="button" className={styles.boardLink} onClick={() => setChosen({})}>
                Show all flights
              </button>
            </>
          ) : (
            "No other prices yet. The next morning check looks up more flights."
          )}
        </p>
      ) : (
        <ul>
          {shown.map((row) => {
            const on = row.on;
            const blocked = saving !== null || (!on && full);
            return (
              <li key={row.keys.join("|")}>
                <button
                  type="button"
                  className={`${styles.option} ${!on && full ? styles.optionFull : ""}`}
                  aria-pressed={on !== null}
                  aria-disabled={blocked || undefined}
                  onClick={() => {
                    if (!blocked) void (on ? onRemove(on.id) : onAdd(row.keys));
                  }}
                >
                  <span className={`${styles.badge} ${on ? colorOf(on.slot) : styles.badgeAdd}`} aria-hidden={!on}>
                    {on ? LETTERS[on.slot] : "+"}
                  </span>
                  <span className={styles.lineName}>
                    <b>{unbroken(row.name)}</b>
                    <small>{row.times}</small>
                  </span>
                  <span className={styles.linePrice}>
                    <b>{formatPrice(row.price)}</b>
                    {row.note && <small>{row.note}</small>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {found && !failed && rows.length > shown.length && (
        <button type="button" className={`${styles.boardLink} ${styles.addMore}`} onClick={() => setAll(true)}>
          {showAllLabel(found)}
        </button>
      )}
    </section>
  );
}
