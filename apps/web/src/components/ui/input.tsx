import * as React from "react"

import { cn } from "../../lib/utils"

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          "flex min-h-12 w-full rounded-[var(--wf-radius-control)] border-2 border-[var(--wf-ink)] bg-[var(--wf-surface)] px-3 py-1.5 text-[15px] text-[var(--wf-ink)] placeholder:text-[var(--wf-muted)] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--wf-blue)] disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-[var(--wf-stop)]",
          className
        )}
        ref={ref}
        {...props}
      />
    )
  }
)
Input.displayName = "Input"

export { Input }
