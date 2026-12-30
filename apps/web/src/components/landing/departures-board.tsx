"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Bell, Pause, Play } from "lucide-react";
import { useReducedMotion } from "../../hooks/use-reduced-motion";
import {
  BOARD_LABELS,
  BOARD_WIDTH,
  boardCells,
  holdMs,
  LAST_FRAME,
  spinTo,
} from "../../lib/departures-board";
import { cn } from "../../lib/utils";
import styles from "./departures-board.module.css";

/** One flip's length; must match the flap animations in the CSS. */
const FLIP_MS = 150;

type Tone = "plain" | "wait" | "buy";
type FlapFace = { from: string; to: string; tone: Tone; flips: number };

/** One split-flap cell. A new `char` spins it through a few others first. */
function Flap({ char, tone, seed, delay }: Readonly<{ char: string; tone: Tone; seed: number; delay: number }>) {
  const [face, setFace] = useState<FlapFace>({ from: char, to: char, tone, flips: 0 });
  const target = useRef(`${char}${tone}`);

  useEffect(() => {
    if (target.current === `${char}${tone}`) return;
    target.current = `${char}${tone}`;
    const steps = spinTo(char, seed);
    const timers = steps.map((next, i) =>
      setTimeout(() => {
        const last = i === steps.length - 1;
        setFace((f) => ({ from: f.to, to: next, tone: last ? tone : f.tone, flips: f.flips + 1 }));
      }, delay + i * FLIP_MS),
    );
    return () => timers.forEach(clearTimeout);
  }, [char, tone, seed, delay]);

  const { from, to, flips } = face;
  return (
    <span className={cn(styles.flap, styles[face.tone])} data-flap={face.tone}>
      <span className={cn(styles.half, styles.top)}>
        <i>{to}</i>
      </span>
      <span className={cn(styles.half, styles.bottom)}>
        <i>{from}</i>
      </span>
      {/* The two moving halves remount on each flip, which restarts their animation. */}
      {flips > 0 ? (
        <span key={flips} className={styles.moving}>
          <span className={cn(styles.half, styles.top, styles.fall)}>
            <i>{from}</i>
          </span>
          <span className={cn(styles.half, styles.bottom, styles.land)}>
            <i>{to}</i>
          </span>
        </span>
      ) : null}
    </span>
  );
}

function toneOf(label: string, frame: number): Tone {
  if (label !== "Verdict") return "plain";
  return frame === LAST_FRAME ? "buy" : "wait";
}

/**
 * An example trip on an airport board: the price falls over four mornings until
 * the verdict turns to "Buy now". It opens on that last day, which is also what
 * shows without scripts or with reduced motion.
 */
export function DeparturesBoard() {
  const still = useReducedMotion();
  const [paused, setPaused] = useState(false);
  const [{ frame, started }, setPlay] = useState({ frame: LAST_FRAME, started: false });

  useEffect(() => {
    if (still || paused) return;
    const timer = setTimeout(
      () => setPlay((p) => ({ frame: (p.frame + 1) % (LAST_FRAME + 1), started: true })),
      holdMs(frame, started),
    );
    return () => clearTimeout(timer);
  }, [still, paused, frame, started]);

  // Reduced motion can come on halfway: show the finished board, not the day it stopped on.
  const shown = still ? LAST_FRAME : frame;

  return (
    <div className={styles.wrap}>
      <div className={styles.board}>
        <div
          role="img"
          aria-label="Example trip on a departures board, San Francisco to Lisbon: over three weeks the total falls from $3,696 to $3,166 and the verdict changes from wait to buy now."
        >
          <div className={styles.head}>
            <span className={styles.route}>
              SFO <ArrowRight size={24} strokeWidth={3} /> LIS
            </span>
            <span className={styles.dates}>May 26 to Jun 5, 2 adults</span>
          </div>
          <div className={styles.rows} key={still ? "still" : "moving"}>
            {BOARD_LABELS.map((label, row) => (
              <div key={label} className={styles.row}>
                <span className={styles.label}>{label}</span>
                <span className={styles.cells}>
                  {boardCells(shown, label).map((char, i) => (
                    <Flap
                      key={i}
                      char={char}
                      tone={toneOf(label, shown)}
                      seed={row * BOARD_WIDTH + i * 3}
                      delay={row * 130 + i * 45}
                    />
                  ))}
                </span>
              </div>
            ))}
          </div>
          <div className={styles.alert}>
            <span className={styles.alertRule}>
              <Bell size={20} strokeWidth={2.5} />
              Alert me below $3,200
            </span>
            {shown === LAST_FRAME ? (
              <span className={cn(styles.sent, started && !still && styles.sentIn)}>Alert sent</span>
            ) : null}
          </div>
        </div>
      </div>
      <div className={styles.foot}>
        <span>Example trip and prices.</span>
        {still ? null : (
          <button
            type="button"
            className={styles.pause}
            aria-label={paused ? "Play the example board" : "Pause the example board"}
            onClick={() => setPaused((p) => !p)}
          >
            {paused ? <Play size={16} aria-hidden="true" /> : <Pause size={16} aria-hidden="true" />}
            {paused ? "Play" : "Pause"}
          </button>
        )}
      </div>
    </div>
  );
}
