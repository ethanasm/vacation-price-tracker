"use client";

import { Toaster as Sonner } from "sonner";

type ToasterProps = React.ComponentProps<typeof Sonner>;

function Toaster({ ...props }: ToasterProps) {
  return (
    <Sonner
      theme="light"
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:rounded-[var(--wf-radius-panel)] group-[.toaster]:border-2 group-[.toaster]:border-[var(--wf-ink)] group-[.toaster]:bg-[var(--wf-ink)] group-[.toaster]:text-[var(--wf-surface)] group-[.toaster]:shadow-none",
          description: "group-[.toast]:text-[var(--wf-surface)]",
          actionButton:
            "group-[.toast]:min-h-11 group-[.toast]:bg-[var(--wf-primary)] group-[.toast]:text-[var(--wf-on-primary)]",
          cancelButton:
            "group-[.toast]:min-h-11 group-[.toast]:bg-[var(--wf-soft)] group-[.toast]:text-[var(--wf-ink)]",
        },
      }}
      {...props}
    />
  );
}

export { Toaster };
