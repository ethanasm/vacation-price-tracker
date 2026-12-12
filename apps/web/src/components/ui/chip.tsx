import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

const KINDS = {
  low: "bg-[var(--wf-go)] text-[var(--wf-on-status)]",
  near: "text-[var(--wf-go)] outline-2 -outline-offset-2 outline-current",
  above: "bg-[var(--wf-hold)] text-[var(--wf-on-status)]",
  learn: "bg-[var(--wf-soft)] text-[var(--wf-ink)]",
  paused: "bg-[var(--wf-soft)] text-[var(--wf-muted)]",
  expired: "text-[var(--wf-hold)] outline-2 -outline-offset-2 outline-current",
  error: "bg-[var(--wf-stop)] text-[var(--wf-on-status)]",
  stale: "text-[var(--wf-hold)] outline-2 -outline-offset-2 outline-current",
  done: "text-[var(--wf-go)] outline-2 -outline-offset-2 outline-current",
} as const;

export type ChipKind = keyof typeof KINDS;

export interface ChipProps {
  kind: ChipKind;
  icon?: LucideIcon;
  children: ReactNode;
  className?: string;
}

function Chip({ kind, icon: Icon, children, className }: ChipProps) {
  return (
    <span
      className={cn(
        "inline-flex min-h-[26px] items-center gap-[5px] whitespace-nowrap rounded-[var(--wf-radius-chip)] px-[9px] text-[12.5px] font-extrabold",
        KINDS[kind],
        className,
      )}
    >
      {Icon ? <Icon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={3} /> : null}
      {children}
    </span>
  );
}

export { Chip };
