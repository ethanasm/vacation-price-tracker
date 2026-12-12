import { cn } from "../../lib/utils";

function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("animate-pulse rounded-[var(--wf-radius-chip)] bg-[var(--wf-soft)] motion-reduce:animate-none", className)}
      {...props}
    />
  );
}

export { Skeleton };
