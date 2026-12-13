"use client"

import { addMonths, format, startOfDay, startOfMonth } from "date-fns"
import { Calendar as CalendarIcon } from "lucide-react"
import { useEffect, useState } from "react"

import { cn } from "../../lib/utils"
import { Button } from "./button"
import { Calendar } from "./calendar"
import { Popover, PopoverContent, PopoverTrigger } from "./popover"

interface DatePickerProps {
  date: Date | undefined
  onSelect: (date: Date | undefined) => void
  placeholder?: string
  disabled?: boolean
  fromDate?: Date
  toDate?: Date
  defaultMonth?: Date
  /** date-fns format for the chosen date; default "PPP" (December 13th, 2026). */
  displayFormat?: string
  className?: string
}

export function DatePicker({
  date,
  onSelect,
  placeholder = "Pick a date",
  disabled = false,
  fromDate,
  toDate,
  defaultMonth,
  displayFormat = "PPP",
  className,
}: DatePickerProps) {
  const [isHydrated, setIsHydrated] = useState(false)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    setIsHydrated(true)
  }, [])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          disabled={disabled}
          className={cn(
            "relative min-h-12 w-full !justify-start whitespace-normal bg-[var(--wf-surface)] py-2 !pl-10 text-left font-normal",
            !date && "text-[var(--wf-muted)]",
            className
          )}
        >
          <CalendarIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-[18px] w-[18px]" style={{ color: "var(--wf-muted)" }} />
          {isHydrated && date ? format(date, displayFormat) : <span>{placeholder}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={date}
          // Open on the chosen date; without one, on the caller's month (the
          // departure month for the return date, the flight above for a leg).
          defaultMonth={date ?? defaultMonth}
          {...monthBounds(fromDate, toDate, date ?? defaultMonth)}
          onSelect={(nextDate) => {
            onSelect(nextDate)
            if (nextDate) {
              setOpen(false)
            }
          }}
          disabled={(date) => {
            // From the start of fromDate's day: callers pass "now" for today,
            // which would otherwise rule out today itself.
            if (fromDate && date < startOfDay(fromDate)) return true
            if (toDate && date > toDate) return true
            return false
          }}
          autoFocus
        />
      </PopoverContent>
    </Popover>
  )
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
