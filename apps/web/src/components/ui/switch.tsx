"use client"

import * as React from "react"
import * as SwitchPrimitives from "@radix-ui/react-switch"

import { cn } from "@/lib/utils"

const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitives.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root>
>(({ className, ...props }, ref) => (
  <SwitchPrimitives.Root
    className={cn(
      "peer relative inline-flex h-[30px] w-[52px] shrink-0 cursor-pointer items-center rounded-[var(--wf-radius-chip)] border-2 border-[var(--wf-ink)] px-[2px] before:absolute before:-inset-x-0 before:-inset-y-[7px] before:content-[''] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--wf-blue)] disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-[var(--wf-primary)] data-[state=checked]:bg-[var(--wf-primary)] data-[state=unchecked]:bg-transparent",
      className
    )}
    {...props}
    ref={ref}
  >
    <SwitchPrimitives.Thumb
      className={cn(
        "pointer-events-none block h-[22px] w-[22px] rounded-[3px] transition-transform data-[state=checked]:translate-x-[22px] data-[state=checked]:bg-[var(--wf-on-primary)] data-[state=unchecked]:translate-x-0 data-[state=unchecked]:bg-[var(--wf-ink)]"
      )}
    />
  </SwitchPrimitives.Root>
))
Switch.displayName = SwitchPrimitives.Root.displayName

export { Switch }
