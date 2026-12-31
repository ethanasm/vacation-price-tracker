import fs from "node:fs";
import path from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { addDays } from "date-fns";
import { DatePicker } from "../components/ui/date-picker";
import { monthBounds, monthsBetween } from "../components/ui/calendar";

// The trip form's range: today to 359 days out.
const FROM = new Date(2026, 11, 12);
const TO = addDays(FROM, 359); // 2027-12-06

// Pin only the clock: with no date the calendar opens on today's month, and
// these tests are written for today being December 12, 2026. Timers stay real
// for Radix.
beforeEach(() => {
  jest.useFakeTimers({
    now: new Date(2026, 11, 12, 15, 30),
    doNotFake: [
      "nextTick", "setImmediate", "clearImmediate", "setInterval", "clearInterval",
      "setTimeout", "clearTimeout", "queueMicrotask", "requestAnimationFrame",
      "cancelAnimationFrame", "requestIdleCallback", "cancelIdleCallback", "hrtime", "performance",
    ],
  });
});
afterEach(() => {
  jest.useRealTimers();
});

function open(props: Partial<Parameters<typeof DatePicker>[0]> = {}) {
  const onSelect = jest.fn();
  render(
    <DatePicker
      date={undefined}
      onSelect={onSelect}
      placeholder="Select date"
      fromDate={FROM}
      toDate={TO}
      {...props}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: /select date|2026|2027/i }));
  const dialog = screen.getByRole("dialog");
  const monthSelect = within(dialog).queryByRole("combobox", { name: "Month" }) as HTMLElement;
  return { dialog, onSelect, monthSelect };
}

function shownMonth(select: HTMLElement): string {
  const el = select as HTMLSelectElement;
  return el.options[el.selectedIndex].text;
}

describe("DatePicker month navigation", () => {
  it("lists every month in the allowed range, and only those, in the month select", () => {
    const { monthSelect } = open();
    const options = within(monthSelect).getAllByRole("option").map((o) => o.textContent);
    expect(options).toHaveLength(13);
    expect(options[0]).toBe("December 2026");
    expect(options[12]).toBe("December 2027");
  });

  it("jumps to a month in one pick", () => {
    const { dialog, monthSelect } = open();
    const option = within(monthSelect).getByRole("option", { name: "August 2027" }) as HTMLOptionElement;
    fireEvent.change(monthSelect, { target: { value: option.value } });
    expect(shownMonth(monthSelect)).toBe("August 2027");
    expect(within(dialog).getByRole("grid", { name: "August 2027" })).toBeInTheDocument();
  });

  it("picks a day after jumping and closes", () => {
    const { monthSelect, onSelect } = open();
    const option = within(monthSelect).getByRole("option", { name: "August 2027" }) as HTMLOptionElement;
    fireEvent.change(monthSelect, { target: { value: option.value } });
    fireEvent.click(screen.getByRole("button", { name: /August 14th, 2027/ }));
    expect(onSelect).toHaveBeenCalledWith(new Date(2027, 7, 14));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("disables previous at the first month and next at the last", () => {
    const { dialog, monthSelect } = open();
    expect(within(dialog).getByRole("button", { name: /previous month/i })).toHaveAttribute("aria-disabled", "true");
    expect(within(dialog).getByRole("button", { name: /next month/i })).not.toHaveAttribute("aria-disabled");

    const last = within(monthSelect).getByRole("option", { name: "December 2027" }) as HTMLOptionElement;
    fireEvent.change(monthSelect, { target: { value: last.value } });
    expect(within(dialog).getByRole("button", { name: /next month/i })).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(within(dialog).getByRole("button", { name: /next month/i }));
    expect(shownMonth(monthSelect)).toBe("December 2027");
  });

  it("shows six weeks in every month, so the popover never changes height", () => {
    const { dialog, monthSelect } = open();
    const next = within(dialog).getByRole("button", { name: /next month/i });
    for (let i = 0; i < 13; i += 1) {
      const grid = within(dialog).getByRole("grid");
      expect(within(grid).getAllByRole("row")).toHaveLength(6);
      fireEvent.click(next);
    }
    expect(shownMonth(monthSelect)).toBe("December 2027");
  });

  it("steps months with the arrows and keeps the select in step", () => {
    const { dialog, monthSelect } = open();
    fireEvent.click(within(dialog).getByRole("button", { name: /next month/i }));
    fireEvent.click(within(dialog).getByRole("button", { name: /next month/i }));
    expect(shownMonth(monthSelect)).toBe("February 2027");
    fireEvent.click(within(dialog).getByRole("button", { name: /previous month/i }));
    expect(shownMonth(monthSelect)).toBe("January 2027");
    expect(within(dialog).getByRole("status")).toHaveTextContent("January 2027");
  });

  it("moves a month with PageDown and PageUp from a focused day", () => {
    const { dialog, monthSelect } = open({ date: new Date(2027, 2, 10) });
    const day = within(dialog).getByRole("button", { name: /March 10th, 2027/ });
    day.focus();
    fireEvent.keyDown(day, { key: "PageDown" });
    expect(shownMonth(monthSelect)).toBe("April 2027");
    fireEvent.keyDown(document.activeElement as Element, { key: "PageUp" });
    fireEvent.keyDown(document.activeElement as Element, { key: "PageUp" });
    expect(shownMonth(monthSelect)).toBe("February 2027");
  });
});

describe("DatePicker range edges", () => {
  it("lets you pick today when the caller passes the current time as fromDate", () => {
    const { dialog, onSelect } = open({ fromDate: new Date(2026, 11, 12, 15, 30) });
    const todayButton = within(dialog).getByRole("button", { name: /December 12th, 2026/ });
    expect(todayButton).toBeEnabled();
    fireEvent.click(todayButton);
    expect(onSelect).toHaveBeenCalledWith(new Date(2026, 11, 12));
  });

  it("opens on the first allowed month when the saved date is before fromDate", () => {
    const { monthSelect } = open({ date: new Date(2026, 7, 1) });
    expect(shownMonth(monthSelect)).toBe("December 2026");
  });

  it("bounds a picker that only has fromDate (hotel check-out) by a window after it", () => {
    const checkIn = new Date(2027, 2, 14);
    const { dialog, monthSelect } = open({ fromDate: checkIn, toDate: undefined, defaultMonth: checkIn });
    const options = within(monthSelect).getAllByRole("option").map((o) => o.textContent);
    expect(options[0]).toBe("March 2027");
    expect(options.at(-1)).toBe("March 2029");
    expect(within(dialog).getByRole("button", { name: /March 13th, 2027/ })).toBeDisabled();
  });

  it("shows a plain month name when the range is a single month", () => {
    const { dialog, monthSelect } = open({ toDate: new Date(2026, 11, 28) });
    expect(monthSelect).toBeNull();
    expect(within(dialog).getByRole("status")).toHaveTextContent("December 2026");
  });

  it("orders previous, month, next in the DOM, so Tab follows the screen", () => {
    const { dialog } = open();
    const controls = within(dialog)
      .getAllByRole("button", { name: /month/i })
      .concat(within(dialog).getByRole("combobox", { name: "Month" }));
    const order = controls
      .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
      .map((el) => el.getAttribute("aria-label"));
    expect(order[0]).toMatch(/previous/i);
    expect(order[1]).toBe("Month");
    expect(order[2]).toMatch(/next/i);
  });

  it("renders a single custom caret and hides the native select indicator", () => {
    const { monthSelect } = open();
    const wrapper = monthSelect.parentElement as HTMLElement;
    expect(wrapper.querySelectorAll("svg")).toHaveLength(1);
    expect(wrapper.querySelector('[aria-hidden="true"]')).toHaveTextContent("December 2026");

    const css = fs.readFileSync(path.join(__dirname, "../components/ui/calendar.module.css"), "utf8");
    expect(css).toMatch(/\.monthSelect\s*\{[\s\S]*appearance:\s*none/);
    expect(css).toMatch(/\.monthSelect\s*\{[\s\S]*-webkit-appearance:\s*none/);
    expect(css).toMatch(/\.monthSelect\s*\{[\s\S]*opacity:\s*0/);
  });
});

describe("DatePicker opening month", () => {
  it("opens on the chosen date", () => {
    const { monthSelect } = open({ date: new Date(2027, 4, 20), defaultMonth: new Date(2027, 1, 1) });
    expect(shownMonth(monthSelect)).toBe("May 2027");
  });

  it("opens on the caller's month when nothing is chosen (the return date on the departure month)", () => {
    const { monthSelect } = open({ defaultMonth: new Date(2027, 6, 4) });
    expect(shownMonth(monthSelect)).toBe("July 2027");
  });

  it("opens on the first month in range with no date and no default", () => {
    const { monthSelect } = open();
    expect(shownMonth(monthSelect)).toBe("December 2026");
  });
});

describe("monthBounds", () => {
  it("uses the caller's range when it has both ends", () => {
    expect(monthBounds(FROM, TO, undefined)).toEqual({ startMonth: FROM, endMonth: TO });
  });

  it("falls back to a window around the shown month for an open end (hotel stay dates)", () => {
    const shown = new Date(2027, 5, 15);
    const { startMonth, endMonth } = monthBounds(undefined, undefined, shown);
    expect(startMonth).toEqual(new Date(2026, 5, 1));
    expect(endMonth).toEqual(new Date(2029, 5, 1));
    expect(monthBounds(shown, undefined, shown).startMonth).toBe(shown);
  });

  it("gives the same bounds on every render without a shown month", () => {
    const a = monthBounds(undefined, undefined, undefined);
    jest.setSystemTime(new Date(2026, 11, 12, 15, 31));
    const b = monthBounds(undefined, undefined, undefined);
    expect(b).toEqual(a);
  });
});

describe("monthsBetween", () => {
  it("lists each month from start to end inclusive, across a year boundary", () => {
    const months = monthsBetween(new Date(2026, 10, 20), new Date(2027, 1, 3));
    expect(months).toEqual([
      new Date(2026, 10, 1),
      new Date(2026, 11, 1),
      new Date(2027, 0, 1),
      new Date(2027, 1, 1),
    ]);
  });

  it("returns one month when start and end share it, and none when reversed", () => {
    expect(monthsBetween(new Date(2027, 3, 1), new Date(2027, 3, 30))).toHaveLength(1);
    expect(monthsBetween(new Date(2027, 4, 1), new Date(2027, 3, 1))).toEqual([]);
  });
});
