"use client"

import { format, startOfDay } from "date-fns"
import { Calendar as CalendarIcon } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"

import { type DateStep, nightsBetween, pickTripDate } from "../../lib/trip-suggestions"
import { cn } from "../../lib/utils"
import { Button } from "./button"
import { Calendar, monthBounds } from "./calendar"
import { Popover, PopoverAnchor, PopoverContent } from "./popover"

interface DateRangePickerProps {
  depart: Date | undefined
  returns: Date | undefined
  onDepartChange: (date: Date | undefined) => void
  onReturnChange: (date: Date | undefined) => void
  fromDate: Date
  toDate: Date
  /** Shown under each field: its error, or a note. */
  departNote?: ReactNode
  returnNote?: ReactNode
  className?: string
  fieldClassName?: string
  labelClassName?: string
  hintClassName?: string
}

const STEPS = {
  depart: { label: "Departure Date", placeholder: "Select departure", prompt: "Pick your departure" },
  return: { label: "Return Date", placeholder: "Select return", prompt: "Pick your return" },
} as const

/**
 * A round trip's two dates on one calendar. Either field opens it: pick the
 * departure, it asks for the return, and it closes when both are in.
 */
export function DateRangePicker({
  depart,
  returns,
  onDepartChange,
  onReturnChange,
  fromDate,
  toDate,
  departNote,
  returnNote,
  className,
  fieldClassName,
  labelClassName,
  hintClassName,
}: Readonly<DateRangePickerProps>) {
  // Dates are drawn after hydration: the server's clock may be in another day.
  const [isHydrated, setIsHydrated] = useState(false)
  const [step, setStep] = useState<DateStep | null>(null)
  const anchorRef = useRef<HTMLDivElement>(null)
  // The field that opened the calendar takes focus back when it closes.
  const openerRef = useRef<HTMLButtonElement | null>(null)

  // Set when a click elsewhere closed it: that click's target keeps the focus.
  const closedOutside = useRef(false)

  useEffect(() => {
    setIsHydrated(true)
  }, [])

  const pick = (day: Date) => {
    if (!step) return
    const picked = pickTripDate(step, day, { depart, returns }, toDate)
    if (picked.depart?.getTime() !== depart?.getTime()) onDepartChange(picked.depart)
    if (picked.returns?.getTime() !== returns?.getTime()) onReturnChange(picked.returns)
    setStep(picked.next)
  }

  const nights = nightsBetween(depart, returns)
  const nightsText = nights ? `${nights} ${nights === 1 ? "night" : "nights"}` : null

  const field = (which: DateStep, date: Date | undefined, note: ReactNode) => (
    <div className={fieldClassName}>
      <span className={labelClassName}>{STEPS[which].label}</span>
      <Button
        type="button"
        variant="outline"
        aria-haspopup="dialog"
        aria-expanded={step === which}
        aria-label={
          isHydrated && date ? `${STEPS[which].label}, ${format(date, "PPP")}` : STEPS[which].placeholder
        }
        onClick={(event) => {
          openerRef.current = event.currentTarget
          closedOutside.current = false
          // The return needs a departure to count from, so that comes first.
          const next = depart ? which : "depart"
          setStep(step === which ? null : next)
        }}
        className={cn(
          "relative min-h-12 w-full !justify-start whitespace-normal bg-[var(--wf-surface)] py-2 !pl-10 text-left font-normal",
          !date && "text-[var(--wf-muted)]",
          step === which && "outline-3 outline-offset-2 outline-[color:var(--wf-blue)]"
        )}
      >
        <CalendarIcon
          aria-hidden="true"
          className="absolute left-3 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-[var(--wf-muted)]"
        />
        {isHydrated && date ? format(date, "PPP") : STEPS[which].placeholder}
      </Button>
      {note}
    </div>
  )

  return (
    <Popover open={step !== null} onOpenChange={(open) => !open && setStep(null)}>
      <PopoverAnchor asChild>
        <div ref={anchorRef} className={className}>
          {field("depart", depart, departNote)}
          {field("return", returns, returnNote)}
        </div>
      </PopoverAnchor>
      {isHydrated && nightsText && <span className={hintClassName}>{nightsText}</span>}
      <PopoverContent
        className="w-auto p-0"
        align="start"
        aria-label="Trip dates"
        // The other date field switches the step; it must not close the calendar first.
        onInteractOutside={(event) => {
          if (anchorRef.current?.contains(event.target as Node)) event.preventDefault()
          else closedOutside.current = true
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (!closedOutside.current) openerRef.current?.focus()
        }}
      >
        <p role="status" className="px-4 pt-3 text-sm font-bold text-[var(--wf-ink)]">
          {step ? STEPS[step].prompt : null}
          {nightsText && <span className="font-normal text-[var(--wf-muted)]"> · {nightsText}</span>}
        </p>
        <Calendar
          mode="range"
          // The library marks a range's ends only once it has both.
          selected={{ from: depart, to: returns ?? depart }}
          onSelect={(_range, day) => pick(day)}
          defaultMonth={(step === "return" ? (returns ?? depart) : depart) ?? fromDate}
          {...monthBounds(fromDate, toDate, depart)}
          disabled={[{ before: startOfDay(fromDate) }, { after: toDate }]}
          autoFocus
        />
      </PopoverContent>
    </Popover>
  )
}
