import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Label } from "../ui/label";
import { Pictogram } from "../ui/pictogram";
import { Switch } from "../ui/switch";

export function PanelHeading({
  icon,
  children,
}: Readonly<{ icon: LucideIcon; children: ReactNode }>) {
  return (
    <h2 className="mb-3 flex items-center gap-2.5 text-lg font-extrabold">
      <Pictogram icon={icon} size="sm" tone="mute" />
      {children}
    </h2>
  );
}

export function ToggleRow({
  id,
  label,
  description,
  checked,
  disabled,
  onCheckedChange,
  ariaLabel,
}: Readonly<{
  id: string;
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (next: boolean) => void;
  ariaLabel: string;
}>) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0 space-y-0.5">
        <Label htmlFor={id}>{label}</Label>
        <p className="text-[13px] text-[var(--wf-muted)]">{description}</p>
      </div>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        aria-label={ariaLabel}
      />
    </div>
  );
}
