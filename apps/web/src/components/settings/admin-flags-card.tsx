"use client";

import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useFeatures } from "../../context/FeaturesContext";
import { api, type FeatureFlagItem } from "../../lib/api";
import { Panel } from "../ui/panel";
import { PanelHeading, ToggleRow } from "./panel-parts";

// Names whose plain humanized form reads wrong.
const FLAG_LABELS: Record<string, string> = { multi_city_trips: "Multi-city trips" };

/** Humanize a snake_case flag name for display ("beta_optimizer" → "Beta optimizer"). */
function flagLabel(name: string): string {
  if (FLAG_LABELS[name]) return FLAG_LABELS[name];
  const spaced = name.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function AdminFlagsCard() {
  const [flags, setFlags] = useState<FeatureFlagItem[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [savingFlag, setSavingFlag] = useState<string | null>(null);
  const { refresh: refreshFeatures } = useFeatures();

  useEffect(() => {
    let cancelled = false;
    api.featureFlags
      .list()
      .then((response) => {
        if (cancelled) return;
        setFlags(response.flags);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleToggle = async (name: string, next: boolean) => {
    setSavingFlag(name);
    try {
      const updated = await api.featureFlags.set(name, next);
      setFlags((current) =>
        (current ?? []).map((flag) => (flag.name === name ? updated : flag)),
      );
      toast.success(`${flagLabel(name)} ${next ? "enabled" : "disabled"}`);
      // Screens gated by a flag follow it without a reload.
      await refreshFeatures();
    } catch {
      toast.error("Failed to update flag", {
        description: "Please try again.",
      });
    } finally {
      setSavingFlag(null);
    }
  };

  return (
    <Panel className="mt-3">
      <PanelHeading icon={ShieldCheck}>Admin</PanelHeading>
      <p className="mb-4 text-[var(--wf-muted)]">
        Operator feature flags — these change behavior for every user,
        instantly.
      </p>
      {loadFailed ? (
        <p className="text-[var(--wf-muted)]">Failed to load feature flags.</p>
      ) : flags === null ? (
        <p className="text-[var(--wf-muted)]">Loading flags…</p>
      ) : (
        <div className="grid gap-4">
          {flags.map((flag) => (
            <ToggleRow
              key={flag.name}
              id={`flag-${flag.name}`}
              label={flagLabel(flag.name)}
              description={flag.description}
              checked={flag.enabled}
              disabled={savingFlag !== null}
              onCheckedChange={(next) => handleToggle(flag.name, next)}
              ariaLabel={`${flagLabel(flag.name)} flag`}
            />
          ))}
        </div>
      )}
    </Panel>
  );
}
