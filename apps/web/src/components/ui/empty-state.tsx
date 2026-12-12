import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Pictogram } from "./pictogram";

export interface EmptyStateProps {
  icon: LucideIcon;
  tone?: "sign" | "stop" | "mute";
  title?: string;
  body: string;
  action?: ReactNode;
}

function EmptyState({ icon, tone = "sign", title, body, action }: EmptyStateProps) {
  return (
    <div className="grid justify-items-center gap-2.5 px-4 py-12 text-center">
      <Pictogram icon={icon} tone={tone} />
      {title ? (
        <h2 className="text-[22px] font-extrabold text-[var(--wf-ink)]">{title}</h2>
      ) : null}
      <p className="max-w-[44ch] text-[var(--wf-muted)]">{body}</p>
      {action ?? null}
    </div>
  );
}

export { EmptyState };
