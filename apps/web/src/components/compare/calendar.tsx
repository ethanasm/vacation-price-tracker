"use client";

import {
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { useState } from "react";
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
            <span className={styles.arrows}>
              <button
                type="button"
                aria-label="Previous month"
                disabled={at === 0}
                onClick={() => turn(-1)}
              >
                <ChevronLeft size={19} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Next month"
                disabled={at === months.length - 1}
                onClick={() => turn(1)}
              >
                <ChevronRight size={19} aria-hidden="true" />
              </button>
            </span>
          )}
        </div>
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
