"use client";

import * as React from "react";

import { cn } from "../../lib/utils";

export interface SegmentedProps<T extends string> {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
  className?: string;
}

function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
}: SegmentedProps<T>) {
  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    onChange(options[(index + step + options.length) % options.length].value);
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(
        "inline-flex overflow-hidden rounded-[var(--wf-radius-control)] border-2 border-[var(--wf-ink)]",
        className,
      )}
    >
      {options.map((opt, i) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              "min-h-11 px-4 text-[14.5px] font-bold focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-[color:var(--wf-blue)]",
              i > 0 && "border-l-2 border-[var(--wf-ink)]",
              selected
                ? "bg-[var(--wf-primary)] text-[var(--wf-on-primary)]"
                : "bg-transparent text-[var(--wf-ink)]",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export { Segmented };
