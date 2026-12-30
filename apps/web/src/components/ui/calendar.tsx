"use client"

import type * as React from "react"
import { addMonths, startOfMonth } from "date-fns"
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react"
import { DayPicker, useDayPicker, type MonthCaptionProps } from "react-day-picker"

import { cn } from "../../lib/utils"
import { buttonVariants } from "./button"

export type CalendarProps = React.ComponentProps<typeof DayPicker>

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
]

/** Every month from `start` to `end`, inclusive, as first-of-month dates. */
export function monthsBetween(start: Date, end: Date): Date[] {
  const months: Date[] = []
  const last = end.getFullYear() * 12 + end.getMonth()
  for (let n = start.getFullYear() * 12 + start.getMonth(); n <= last; n += 1) {
    months.push(new Date(Math.floor(n / 12), n % 12, 1))
  }
  return months
}

/**
 * The months the calendar can show: the allowed range. An end the caller
 * leaves open (the hotel stay dates) falls back to a window around the shown
 * month, so the arrows stop somewhere and the month select stays short.
 */
export function monthBounds(
  fromDate: Date | undefined,
  toDate: Date | undefined,
  shown: Date | undefined,
): { startMonth: Date; endMonth: Date } {
  // The month, not the instant: the bounds stay the same from render to render.
  const anchor = startOfMonth(shown ?? new Date())
  return {
    startMonth: fromDate ?? addMonths(anchor, -12),
    endMonth: toDate ?? addMonths(anchor, 24),
  }
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}`
}

/**
 * The month name as a select of every month in range, so any month is one
 * pick away. Without both ends of the range, or with only one month in it,
 * it stays a plain label.
 */
function MonthCaption({
  calendarMonth,
  displayIndex: _displayIndex,
  children,
  ...props
}: MonthCaptionProps) {
  const { dayPickerProps, goToMonth } = useDayPicker()
  const { startMonth, endMonth } = dayPickerProps
  const months = startMonth && endMonth ? monthsBetween(startMonth, endMonth) : []
  if (months.length < 2) {
    return <div {...props}>{children}</div>
  }
  const shown = calendarMonth.date
  return (
    <div {...props}>
      <span className="relative inline-flex">
        <select
          aria-label="Month"
          value={monthKey(shown)}
          onChange={(event) => {
            const [year, month] = event.target.value.split("-").map(Number)
            goToMonth(new Date(year, month, 1))
          }}
          className="field-sizing-content h-11 cursor-pointer appearance-none rounded-[var(--wf-radius-control)] bg-transparent pl-3 pr-8 text-base font-medium sm:text-sm text-[var(--wf-ink)] hover:bg-[var(--wf-soft)] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--wf-blue)]"
        >
          {months.map((month) => (
            <option key={monthKey(month)} value={monthKey(month)}>
              {MONTH_NAMES[month.getMonth()]} {month.getFullYear()}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--wf-muted)]"
        />
      </span>
      {/* Announces the month when the arrows or PageUp/PageDown change it. */}
      <span role="status" aria-live="polite" className="sr-only">
        {MONTH_NAMES[shown.getMonth()]} {shown.getFullYear()}
      </span>
    </div>
  )
}

// The number sits in a button with its own ink color, so the fill sets the
// button's color too: ink on the fill can't be read in either theme.
const SELECTED_DAY =
  "bg-[var(--wf-primary)]! [&>button]:text-[var(--wf-on-primary)]! [&>button]:hover:bg-[var(--wf-primary)]!"

const NAV_BUTTON =
  "size-11 p-0 aria-disabled:cursor-default aria-disabled:opacity-35 aria-disabled:hover:bg-transparent"

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  fixedWeeks = true,
  ...props
}: CalendarProps) {
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      // Six rows in every month, so the popover keeps its size and the
      // buttons stay under the cursor while you click through months.
      fixedWeeks={fixedWeeks}
      // Previous, month, next in DOM order, so Tab follows what you see.
      navLayout="around"
      className={cn("p-3", className)}
      classNames={{
        months: "flex gap-4 flex-col sm:flex-row relative",
        // Previous, caption and next share the first row; the grid spans all three.
        month: "grid grid-cols-[auto_1fr_auto] items-center w-full gap-x-1 gap-y-4",
        month_caption: "flex items-center justify-center h-11 min-w-0",
        caption_label: "text-sm font-medium text-[var(--wf-ink)]",
        button_previous: cn(buttonVariants({ variant: "outline" }), NAV_BUTTON),
        button_next: cn(buttonVariants({ variant: "outline" }), NAV_BUTTON),
        month_grid: "col-span-3 w-full border-collapse",
        weekdays: "flex",
        weekday:
          "text-[var(--wf-muted)] flex-1 min-w-11 font-normal text-[0.8rem] text-center",
        // Days after the end of the range render empty; the row keeps its height.
        week: "flex w-full mt-2 min-h-11",
        day: "relative flex-1 min-w-11 p-0 text-center text-sm",
        day_button: cn(
          buttonVariants({ variant: "ghost" }),
          "size-11 p-0 font-normal w-full text-[var(--wf-ink)] hover:bg-[var(--wf-soft)] aria-selected:opacity-100"
        ),
        // A range fills its two ends and shades the days between; `selected` covers them all.
        range_start: cn("rounded-l-[var(--wf-radius-control)]", SELECTED_DAY),
        range_middle: "rounded-none! bg-[var(--wf-soft)]",
        range_end: cn("rounded-r-[var(--wf-radius-control)]", SELECTED_DAY),
        selected: props.mode === "range" ? "" : cn("rounded-[var(--wf-radius-control)]", SELECTED_DAY),
        // No today chip on a day you cannot pick: it read as a selectable day.
        today:
          "rounded-[var(--wf-radius-control)] bg-[var(--wf-soft)] data-[disabled=true]:bg-transparent",
        outside: "text-[var(--wf-muted)] aria-selected:text-[var(--wf-muted)]",
        disabled: "text-[var(--wf-muted)] opacity-50",
        hidden: "invisible",
        ...classNames,
      }}
      components={{
        MonthCaption,
        Chevron: ({ orientation, className, ...props }) => {
          const Icon = orientation === "left" ? ChevronLeft : ChevronRight;
          return <Icon className={cn("h-4 w-4", className)} {...props} />;
        },
      }}
      {...props}
    />
  )
}
Calendar.displayName = "Calendar"

export { Calendar }
