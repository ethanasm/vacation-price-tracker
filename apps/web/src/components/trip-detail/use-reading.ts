import { type PointerEvent, useEffect, useRef, useState } from "react";

/** How long a touched day's price stays once the finger lifts, so a tap can be read. */
const LINGER_MS = 2500;

/** The day read off a chart, by pointer, finger or arrow keys. By day, so a check that lands meanwhile doesn't move it. */
export function useReading() {
  // The pointer's day goes before the keyboard's.
  const [pointed, setPointed] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const linger = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(linger.current), []);
  const show = (next: string | null) => {
    clearTimeout(linger.current);
    setPointed(next);
  };
  return {
    day: pointed ?? focused,
    focus: setFocused,
    step: (day: string) => {
      show(null);
      setFocused(day);
    },
    /** For a chart `width` units wide; `dayAt` names the day at a place on it. */
    pointer: (width: number, dayAt: (x: number) => string) => {
      const read = (event: PointerEvent<SVGSVGElement>) => {
        const box = event.currentTarget.getBoundingClientRect();
        show(dayAt(((event.clientX - box.left) * width) / box.width));
      };
      return {
        onPointerDown: read,
        onPointerMove: read,
        onPointerCancel: () => show(null),
        onPointerLeave: (event: PointerEvent<SVGSVGElement>) => {
          if (event.pointerType === "mouse") show(null);
          else linger.current = setTimeout(() => setPointed(null), LINGER_MS);
        },
      };
    },
  };
}

export type Reading = ReturnType<typeof useReading>;
