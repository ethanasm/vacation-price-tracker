import type { LucideIcon } from "lucide-react";

import { cn } from "../../lib/utils";

const TONES = {
  sign: "bg-[var(--wf-sign)] text-[var(--wf-sign-ink)]",
  go: "bg-[var(--wf-go)] text-[var(--wf-on-status)]",
  hold: "bg-[var(--wf-hold)] text-[var(--wf-on-status)]",
  stop: "bg-[var(--wf-stop)] text-[var(--wf-on-status)]",
  mute: "bg-[var(--wf-soft)] text-[var(--wf-ink)]",
} as const;

const SIZES = {
  md: "h-11 w-11",
  sm: "h-9 w-9",
} as const;

export interface PictogramProps {
  icon: LucideIcon;
  tone?: keyof typeof TONES;
  size?: keyof typeof SIZES;
  className?: string;
}

function Pictogram({ icon: Icon, tone = "sign", size = "md", className }: PictogramProps) {
  return (
    <span
      className={cn(
        "inline-grid shrink-0 place-items-center rounded-[var(--wf-radius-chip)]",
        SIZES[size],
        TONES[tone],
        className,
      )}
    >
      <Icon aria-hidden="true" className="h-5 w-5" strokeWidth={2.5} />
    </span>
  );
}

export { Pictogram };
