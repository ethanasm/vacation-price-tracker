import React from 'react';
import type { GestureResponderEvent } from 'react-native';

/** How long a touched day's price stays once the finger lifts, so a tap can be read. */
const LINGER_MS = 2500;
/** Longer after a screen reader's step: its next one starts from here. */
const STEP_LINGER_MS = 30_000;

/** The day read off a chart, by finger or a screen reader. By day, so a check that lands meanwhile doesn't move it. */
export function useReading() {
  const [day, setDay] = React.useState<string | null>(null);
  const [width, setWidth] = React.useState(0);
  const start = React.useRef({ x: 0, y: 0 });
  const linger = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  React.useEffect(() => () => clearTimeout(linger.current), []);
  const show = (next: string | null) => {
    clearTimeout(linger.current);
    setDay(next);
  };
  const clearAfter = (ms: number) => {
    linger.current = setTimeout(() => setDay(null), ms);
  };
  const upright = ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) =>
    Math.abs(pageY - start.current.y) > Math.max(8, Math.abs(pageX - start.current.x));
  return {
    day,
    /** For the box a chart `units` wide fills. `dayAt` names the day at a place on it; `days` are its days in order. */
    touch: (units: number, days: readonly { day: string }[], index: number, dayAt: (x: number) => string) => {
      const read = (event: GestureResponderEvent) => {
        if (width > 0) show(dayAt((event.nativeEvent.locationX * units) / width));
      };
      return {
        accessibilityActions: [{ name: 'increment' }, { name: 'decrement' }],
        onAccessibilityAction: ({ nativeEvent }: { nativeEvent: { actionName: string } }) => {
          const next = index + (nativeEvent.actionName === 'increment' ? 1 : -1);
          show(days[Math.max(0, Math.min(next, days.length - 1))].day);
          clearAfter(STEP_LINGER_MS);
        },
        onLayout: (event: { nativeEvent: { layout: { width: number } } }) => setWidth(event.nativeEvent.layout.width),
        onStartShouldSetResponder: () => true,
        onMoveShouldSetResponder: () => true,
        // An up or down swipe scrolls the page.
        onResponderTerminationRequest: upright,
        onResponderGrant: (event: GestureResponderEvent) => {
          start.current = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
          read(event);
        },
        onResponderMove: read,
        onResponderRelease: () => clearAfter(LINGER_MS),
        onResponderTerminate: () => show(null),
      };
    },
  };
}

export type Reading = ReturnType<typeof useReading>;
