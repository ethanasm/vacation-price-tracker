import type * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils";

const badgeVariants = cva(
  "inline-flex min-h-[26px] items-center whitespace-nowrap rounded-[var(--wf-radius-chip)] px-[9px] text-[12.5px] font-extrabold",
  {
    variants: {
      variant: {
        default: "bg-[var(--wf-primary)] text-[var(--wf-on-primary)]",
        secondary: "bg-[var(--wf-soft)] text-[var(--wf-ink)]",
        destructive: "bg-[var(--wf-stop)] text-[var(--wf-on-status)]",
        outline: "text-[var(--wf-ink)] outline-2 -outline-offset-2 outline-current",
        active: "bg-[var(--wf-soft)] text-[var(--wf-ink)]",
        paused: "bg-[var(--wf-soft)] text-[var(--wf-muted)]",
        nonstop: "text-[var(--wf-go)] outline-2 -outline-offset-2 outline-current",
        stop: "text-[var(--wf-hold)] outline-2 -outline-offset-2 outline-current",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function Badge({
  className,
  variant,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & VariantProps<typeof badgeVariants>) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export { Badge, badgeVariants };
