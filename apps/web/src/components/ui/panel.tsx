import * as React from "react";

import { cn } from "../../lib/utils";

export type PanelProps = React.HTMLAttributes<HTMLElement> & {
  as?: "section" | "div";
};

const Panel = React.forwardRef<HTMLElement, PanelProps>(function Panel(
  { as = "section", className, ...props },
  ref,
) {
  const Comp = as as React.ElementType;
  return (
    <Comp
      ref={ref}
      className={cn(
        "rounded-[var(--wf-radius-panel)] bg-[var(--wf-surface)] p-4 text-[var(--wf-ink)]",
        className,
      )}
      {...props}
    />
  );
});

export { Panel };
