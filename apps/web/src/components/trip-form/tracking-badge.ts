import { Check } from "lucide-react";
import type { CollapsibleSectionProps } from "./collapsible-section";

/** The status chip for a flight or hotel section: bought, tracked or not tracked. */
export function trackingBadge(
  boughtChip: string | null,
  trackEnabled: boolean,
): Pick<CollapsibleSectionProps, "badge" | "badgeKind" | "badgeIcon"> {
  if (boughtChip) return { badge: boughtChip, badgeKind: "done", badgeIcon: Check };
  if (trackEnabled) return { badge: "Tracked", badgeKind: "near" };
  return { badge: "Not tracked", badgeKind: "paused" };
}
