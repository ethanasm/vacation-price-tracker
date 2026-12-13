"use client";

import * as React from "react";

import { cn } from "../../lib/utils";

export interface SegmentedProps<T extends string> {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
  className?: string;
  /**
   * Every option ignores input (e.g. while a change is saving). Uses
   * aria-disabled, not the attribute, so keyboard focus stays put.
   */
  disabled?: boolean;
  /**
   * "auto" (default): arrow keys select, the WAI-ARIA radio pattern.
   * "manual": arrow keys only move focus; Enter or Space commits. Use when a
   * change has side effects (a server save), so arrowing past an option
   * does not commit it.
   */
  activation?: "auto" | "manual";
}

function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
  disabled = false,
  activation = "auto",
}: SegmentedProps<T>) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  // Manual activation: the option keyboard focus sits on, until a commit.
  const [focused, setFocused] = React.useState<number | null>(null);
  React.useEffect(() => setFocused(null), [value]);

  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    if (disabled) return;
    const last = options.length - 1;
    let target: number;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") target = index === last ? 0 : index + 1;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") target = index === 0 ? last : index - 1;
    else if (e.key === "Home") target = 0;
    else if (e.key === "End") target = last;
    else return;
    e.preventDefault();
    if (activation === "manual") setFocused(target);
    else onChange(options[target].value);
    refs.current[target]?.focus();
  };

  // When value matches no option, keep the first option tabbable.
  const tabbable =
    focused ??
    Math.max(
      0,
      options.findIndex((o) => o.value === value),
    );

  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      className={cn(
        // Equal columns, each as wide as the widest label, so the segments are even.
        "inline-grid grid-flow-col auto-cols-fr overflow-hidden rounded-[var(--wf-radius-control)] border-2 border-[var(--wf-ink)]",
        className,
      )}
    >
      {options.map((opt, i) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-disabled={disabled || undefined}
            aria-checked={selected}
            tabIndex={i === tabbable ? 0 : -1}
            onClick={() => {
              if (!disabled) onChange(opt.value);
            }}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              "min-h-11 whitespace-nowrap px-2.5 text-center text-[14.5px] font-bold min-[400px]:px-4 aria-disabled:cursor-default aria-disabled:opacity-45 focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-[color:var(--wf-blue)]",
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
