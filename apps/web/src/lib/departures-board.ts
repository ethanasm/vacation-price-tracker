/** The example trip the landing page's board plays: four mornings of one falling price. */
export const BOARD_WIDTH = 7;
export const BOARD_LABELS = ["Checked", "Flights", "Hotel", "Total", "Verdict"] as const;

type BoardLabel = (typeof BOARD_LABELS)[number];
type BoardFrame = Record<BoardLabel, string>;

const FRAMES: BoardFrame[] = [
  { Checked: "DEC  8", Flights: "$1,720", Hotel: "$1,976", Total: "$3,696", Verdict: "WAIT" },
  { Checked: "DEC 17", Flights: "$1,570", Hotel: "$1,920", Total: "$3,490", Verdict: "WAIT" },
  { Checked: "DEC 24", Flights: "$1,496", Hotel: "$1,884", Total: "$3,380", Verdict: "WAIT" },
  { Checked: "DEC 29", Flights: "$1,324", Hotel: "$1,842", Total: "$3,166", Verdict: "BUY NOW" },
];

export const LAST_FRAME = FRAMES.length - 1;

/** A row's characters: figures sit right, the verdict sits left. */
export function boardCells(frame: number, label: BoardLabel): string[] {
  const text = FRAMES[frame][label];
  const padded = label === "Verdict" ? text.padEnd(BOARD_WIDTH) : text.padStart(BOARD_WIDTH);
  return [...padded];
}

/** How long a day stays up. The first wait is short; the drop is held so it can be read. */
export function holdMs(frame: number, started: boolean): number {
  if (!started) return 1800;
  return frame === LAST_FRAME ? 8000 : 3200;
}

const SPIN = "7A3$D90E5T1N8,U2W6BY4O";

/** The characters a flap passes on its way to `to`: a few others, then the real one. */
export function spinTo(to: string, seed: number): string[] {
  const count = 1 + (seed % 4);
  const passing = Array.from({ length: count }, (_, i) => SPIN[(seed * 5 + i * 7) % SPIN.length]);
  return [...passing, to];
}
