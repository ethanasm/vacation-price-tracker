import { act, render, screen } from "@testing-library/react";
import { boardCells, LAST_FRAME, spinTo } from "../../lib/departures-board";
import { DeparturesBoard } from "./departures-board";

jest.mock("./departures-board.module.css", () => ({}));

let reduce = false;
let listeners: (() => void)[] = [];

/** What the board reads once its flaps settle, one string a row. */
function rows(container: HTMLElement) {
  const text = [...container.querySelectorAll("[data-flap]")].map((f) => f.firstElementChild?.textContent).join("");
  return text.match(/.{7}/g);
}

/** In steps, because each day starts the next one's timer only after React has rendered it. */
function advance(ms: number) {
  for (let left = ms; left > 0; left -= 100) {
    act(() => {
      jest.advanceTimersByTime(Math.min(left, 100));
    });
  }
}

/** The verdict row's colours, without repeats. */
function verdictTones(container: HTMLElement) {
  const flaps = [...container.querySelectorAll<HTMLElement>("[data-flap]")].slice(-7);
  return [...new Set(flaps.map((flap) => flap.dataset.flap))];
}

const LAST_DAY = [" DEC 29", " $1,324", " $1,842", " $3,166", "BUY NOW"];

describe("DeparturesBoard", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    reduce = false;
    listeners = [];
    globalThis.matchMedia = jest.fn(() => ({
      get matches() {
        return reduce;
      },
      addEventListener: (_: string, f: () => void) => listeners.push(f),
      removeEventListener: (_: string, f: () => void) => {
        listeners = listeners.filter((l) => l !== f);
      },
    })) as unknown as typeof globalThis.matchMedia;
  });

  afterEach(() => {
    jest.useRealTimers();
    // jsdom has no matchMedia, so other tests must not see one
    delete (globalThis as { matchMedia?: unknown }).matchMedia;
  });

  it("opens on the drop, then plays the days that led to it", () => {
    const { container } = render(<DeparturesBoard />);
    expect(rows(container)).toEqual(LAST_DAY);
    expect(verdictTones(container)).toEqual(["buy"]);
    expect(screen.getByText("Alert sent")).toBeInTheDocument();

    advance(1800);
    expect(screen.queryByText("Alert sent")).not.toBeInTheDocument();
    advance(2000);
    expect(rows(container)).toEqual([" DEC  8", " $1,720", " $1,976", " $3,696", "WAIT   "]);
    expect(verdictTones(container)).toEqual(["wait"]);

    advance(1200 + 3200 * 2 + 2000);
    expect(rows(container)).toEqual(LAST_DAY);
    expect(verdictTones(container)).toEqual(["buy"]);
    expect(screen.getByText("Alert sent")).toBeInTheDocument();
  });

  it("stops while paused and carries on after", () => {
    const { container } = render(<DeparturesBoard />);
    act(() => screen.getByRole("button", { name: "Pause the example board" }).click());
    advance(20_000);
    expect(rows(container)).toEqual(LAST_DAY);

    act(() => screen.getByRole("button", { name: "Play the example board" }).click());
    advance(1800);
    advance(2000);
    expect(rows(container)?.[4]).toBe("WAIT   ");
  });

  it("finishes the change it is in when paused halfway through it", () => {
    const { container } = render(<DeparturesBoard />);
    advance(2100);
    expect(rows(container)).not.toEqual([" DEC  8", " $1,720", " $1,976", " $3,696", "WAIT   "]);
    act(() => screen.getByRole("button", { name: "Pause the example board" }).click());
    advance(20_000);
    expect(rows(container)).toEqual([" DEC  8", " $1,720", " $1,976", " $3,696", "WAIT   "]);
    expect(verdictTones(container)).toEqual(["wait"]);
  });

  it("stays on the finished board with reduced motion, also when it comes on halfway", () => {
    const { container } = render(<DeparturesBoard />);
    advance(1800);
    advance(2000);
    expect(rows(container)?.[4]).toBe("WAIT   ");

    reduce = true;
    act(() => {
      for (const listener of listeners) listener();
    });
    advance(20_000);
    expect(rows(container)).toEqual(LAST_DAY);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("keeps every example total equal to its flights plus hotel", () => {
    const amount = (frame: number, label: "Flights" | "Hotel" | "Total") =>
      Number(boardCells(frame, label).join("").replace(/[^\d]/g, ""));
    for (let frame = 0; frame <= LAST_FRAME; frame++) {
      expect(amount(frame, "Flights") + amount(frame, "Hotel")).toBe(amount(frame, "Total"));
    }
  });

  it("always lands a flap on its own character", () => {
    for (let seed = 0; seed < 60; seed++) expect(spinTo("Q", seed).at(-1)).toBe("Q");
  });
});
