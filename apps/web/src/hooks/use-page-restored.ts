"use client";

import { useEffect, useRef } from "react";

/**
 * Runs when Back brings this page out of the browser's cache, with its state as
 * it was left: a button that opened another site is still waiting for it.
 */
export function usePageRestored(onRestored: () => void): void {
  const latest = useRef(onRestored);
  useEffect(() => {
    latest.current = onRestored;
  });
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) latest.current();
    };
    globalThis.addEventListener("pageshow", restored);
    return () => globalThis.removeEventListener("pageshow", restored);
  }, []);
}
