"use client";

import {
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import {
  calendarMonths,
  calendarNote,
  type Cell,
  type ComparisonSearch,
  type DayView,
} from "@/lib/compare";
import { formatPrice } from "@/lib/format";
import styles from "./compare.module.css";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Room for the ring around a day, which is drawn outside it. */
const RING = 6;

/** Scrolls a day's own row of seven until the whole day shows. The page stays where it is. */
function reveal(day: Element, scroller: Element) {
  const shown = scroller.getBoundingClientRect();
  const { left, right } = day.getBoundingClientRect();
  if (right + RING > shown.right)
    scroller.scrollLeft += right + RING - shown.right;
  else if (left - RING < shown.left)
    scroller.scrollLeft -= shown.left - left + RING;
}

/** A held key turns one month, or it would flip back and forth between the last two. */
const once = (event: KeyboardEvent) => {
  if (event.repeat && event.key === "Enter") event.preventDefault();
};

function Day({
  cell,
  selected,
  onPick,
}: Readonly<{
  cell: Cell;
  selected: boolean;
  onPick: (depart: string) => void;
}>) {
  const mark =
    cell.tone === "verified" ? " ✓" : cell.tone === "peak" ? " ↑" : "";
  return (
    <button
      type="button"
      className={`${styles.cell} ${cell.tone ? styles[cell.tone] : ""}`}
      aria-label={cell.spoken}
      aria-pressed={selected}
      onClick={() => onPick(cell.depart)}
    >
      <span>
        {cell.day}
        {mark}
      </span>
      <b>{cell.state === "waiting" ? "…" : formatPrice(cell.total)}</b>
    </button>
  );
}

/** Every departure of the window with its price, a month at a time. Folded away on a phone. */
export function DepartureCalendar({
  days,
  search,
  selected,
  onPick,
}: Readonly<{
  days: DayView[];
  search: ComparisonSearch;
  selected: string;
  onPick: (depart: string) => void;
}>) {
  const [open, setOpen] = useState(false);
  const months = calendarMonths(days);
  const [turned, setTurned] = useState({ selected, key: selected.slice(0, 7) });
  // Picking a day elsewhere on the page turns to its month.
  if (turned.selected !== selected)
    setTurned({ selected, key: selected.slice(0, 7) });
  const at = Math.max(
    0,
    months.findIndex(({ key }) => key === turned.key),
  );
  const month = months[at];
  const arrows = useRef<HTMLSpanElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // The last month turns its arrow off, and the focus would fall off the page with it. The month can
  // also turn by itself, when new prices move the pick. The browser still names the arrow here.
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (arrows.current?.contains(at) && at?.matches(":disabled"))
      arrows.current
        .querySelector<HTMLButtonElement>("button:not(:disabled)")
        ?.focus();
  });
  // The picked day shows whole when the calendar opens, turns or the pick moves.
  useLayoutEffect(() => {
    const day = scroller.current?.querySelector('[aria-pressed="true"]');
    if (day && scroller.current) reveal(day, scroller.current);
  }, [month?.key, selected, open]);
  if (!month) return null;
  const turn = (step: number) =>
    setTurned({ selected, key: months[at + step].key });
  return (
    <section
      className={`${styles.calendar} ${open ? styles.open : ""}`}
      aria-label="Departure calendar"
    >
      <button
        type="button"
        className={styles.unfold}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <CalendarDays size={18} aria-hidden="true" />
        Departure calendar
        <ChevronDown size={17} aria-hidden="true" />
      </button>
      <div className={styles.calendarBody}>
        <div className={styles.head}>
          <h2>
            <span className={styles.tile}>
              <CalendarDays size={18} aria-hidden="true" />
            </span>
            <span aria-live="polite">{month.title}</span>
          </h2>
          {months.length > 1 && (
            <span className={styles.arrows} ref={arrows}>
              <button
                type="button"
                aria-label="Previous month"
                disabled={at === 0}
                onKeyDown={once}
                onClick={() => turn(-1)}
              >
                <ChevronLeft size={19} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Next month"
                disabled={at === months.length - 1}
                onKeyDown={once}
                onClick={() => turn(1)}
              >
                <ChevronRight size={19} aria-hidden="true" />
              </button>
            </span>
          )}
        </div>
        <div
          className={styles.scroller}
          ref={scroller}
          onFocus={({ target, currentTarget }) => {
            // Not for a press, which would move the day from under the finger.
            if (target.matches(":focus-visible")) reveal(target, currentTarget);
          }}
        >
          <div className={styles.grid}>
            {WEEKDAYS.map((name) => (
              <span key={name} className={styles.out} aria-hidden="true">
                {name}
              </span>
            ))}
            {month.cells.map((cell, index) => {
              const column =
                index === 0 ? { gridColumnStart: month.blanks + 1 } : undefined;
              return typeof cell === "number" ? (
                <span
                  key={cell}
                  className={styles.out}
                  style={column}
                  aria-hidden="true"
                >
                  {cell}
                </span>
              ) : (
                <span key={cell.day} className={styles.place} style={column}>
                  <Day
                    cell={cell}
                    selected={cell.depart === selected}
                    onPick={onPick}
                  />
                </span>
              );
            })}
          </div>
        </div>
        <div className={styles.legend} aria-hidden="true">
          <span className={styles.good}>✓ Verified</span>
          <span>
            <i /> Lower estimate
          </span>
          <span className={styles.warm}>↑ Peak</span>
          <span>— No quote</span>
        </div>
        <p className={styles.hint}>{calendarNote(search)}</p>
      </div>
    </section>
  );
}
