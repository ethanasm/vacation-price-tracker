"use client"

import type * as React from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { DayPicker } from "react-day-picker"

import { cn } from "../../lib/utils"
import { buttonVariants } from "./button"

export type CalendarProps = React.ComponentProps<typeof DayPicker>

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  ...props
}: CalendarProps) {
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cn("p-3", className)}
      classNames={{
        months: "flex gap-4 flex-col sm:flex-row relative",
        month: "flex flex-col w-full gap-4",
        month_caption: "flex items-center justify-center h-11 w-full relative",
        caption_label: "text-sm font-medium text-[var(--wf-ink)]",
        nav: "flex items-center gap-1 w-full absolute top-0 inset-x-0 z-10 justify-between",
        button_previous: cn(
          buttonVariants({ variant: "outline" }),
          "size-11 p-0"
        ),
        button_next: cn(
          buttonVariants({ variant: "outline" }),
          "size-11 p-0"
        ),
        month_grid: "w-full border-collapse",
        weekdays: "flex",
        weekday:
          "text-[var(--wf-muted)] flex-1 min-w-11 font-normal text-[0.8rem] text-center",
        week: "flex w-full mt-2",
        day: "relative flex-1 min-w-11 p-0 text-center text-sm",
        day_button: cn(
          buttonVariants({ variant: "ghost" }),
          "size-11 p-0 font-normal w-full text-[var(--wf-ink)] hover:bg-[var(--wf-soft)] aria-selected:opacity-100"
        ),
        range_start: "rounded-l-[var(--wf-radius-control)] bg-[var(--wf-soft)]",
        range_middle: "rounded-none",
        range_end: "rounded-r-[var(--wf-radius-control)] bg-[var(--wf-soft)]",
        selected:
          "rounded-[var(--wf-radius-control)] bg-[var(--wf-primary)] text-[var(--wf-on-primary)] hover:bg-[var(--wf-primary)] focus:bg-[var(--wf-primary)]",
        today: "rounded-[var(--wf-radius-control)] bg-[var(--wf-soft)]",
        outside: "text-[var(--wf-muted)] aria-selected:text-[var(--wf-muted)]",
        disabled: "text-[var(--wf-muted)] opacity-50",
        hidden: "invisible",
        ...classNames,
      }}
      components={{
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
