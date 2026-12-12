"use client";

import * as React from "react";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import { Check } from "lucide-react";

import { cn } from "../../lib/utils";

const Checkbox = React.forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    className={cn(
      "peer relative h-6 w-6 shrink-0 rounded-[var(--wf-radius-tag)] border-2 border-[var(--wf-ink)] before:absolute before:-inset-[12px] before:content-[''] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--wf-blue)] disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-[var(--wf-primary)] data-[state=checked]:bg-[var(--wf-primary)] data-[state=checked]:text-[var(--wf-on-primary)]",
      className
    )}
    {...props}
  >
    <CheckboxPrimitive.Indicator
      className={cn("flex items-center justify-center text-current")}
    >
      <Check className="h-4 w-4" strokeWidth={3.5} />
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
));
Checkbox.displayName = CheckboxPrimitive.Root.displayName;

export { Checkbox };
