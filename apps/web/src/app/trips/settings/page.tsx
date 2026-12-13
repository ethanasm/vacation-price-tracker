"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Mail, ShieldCheck, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Panel } from "../../../components/ui/panel";
import { Pictogram } from "../../../components/ui/pictogram";
import { Segmented } from "../../../components/ui/segmented";
import { Switch } from "../../../components/ui/switch";
import { Label } from "../../../components/ui/label";
import { Button } from "../../../components/ui/button";
import { useAuth } from "../../../context/AuthContext";
import { useFeatures } from "../../../context/FeaturesContext";
import { SignBand } from "../../../components/shell/sign-band";
import { DeleteAccountPanel } from "../../../components/settings/delete-account-panel";
import { LegalLinks } from "../../../components/legal-links";
import { api, type AppSettingItem, type FeatureFlagItem } from "../../../lib/api";
import { AdminUsersCard } from "../../../components/admin-users-card";

// Names whose plain humanized form reads wrong.
const FLAG_LABELS: Record<string, string> = { multi_city_trips: "Multi-city trips" };

/** Humanize a snake_case flag name for display ("beta_optimizer" → "Beta optimizer"). */
function flagLabel(name: string): string {
  if (FLAG_LABELS[name]) return FLAG_LABELS[name];
  const spaced = name.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Humanize a snake_case setting value for display ("fast_flights" → "Fast Flights"). */
function valueLabel(value: string): string {
  return value
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function AdminFlagsCard() {
  const [flags, setFlags] = useState<FeatureFlagItem[] | null>(null);
  const [settings, setSettings] = useState<AppSettingItem[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [savingFlag, setSavingFlag] = useState<string | null>(null);
  const { refresh: refreshFeatures } = useFeatures();

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.featureFlags.list(), api.appSettings.list()])
      .then(([flagsResponse, settingsResponse]) => {
        if (cancelled) return;
        setFlags(flagsResponse.flags);
        setSettings(settingsResponse.settings);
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

  const handleSelectValue = async (name: string, value: string) => {
    setSavingFlag(name);
    try {
      const updated = await api.appSettings.set(name, value);
      setSettings((current) =>
        (current ?? []).map((setting) =>
          setting.name === name ? updated : setting,
        ),
      );
      toast.success(`${flagLabel(name)} set to ${valueLabel(value)}`);
    } catch {
      toast.error("Failed to update setting", {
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
      ) : flags === null || settings === null ? (
        <p className="text-[var(--wf-muted)]">Loading flags…</p>
      ) : (
        <div className="grid gap-6">
          <AdminSection title="Providers">
          {settings.map((setting) => (
            <div key={setting.name} className="grid justify-items-start gap-1.5">
              <span className="text-sm font-bold">{flagLabel(setting.name)}</span>
              <Segmented
                label={flagLabel(setting.name)}
                value={setting.value}
                options={setting.allowed_values.map((value) => ({
                  value,
                  label: valueLabel(value),
                }))}
                onChange={(value) => {
                  if (savingFlag === null && setting.value !== value) {
                    handleSelectValue(setting.name, value);
                  }
                }}
                className="max-w-full"
                activation="manual"
                disabled={savingFlag !== null}
              />
              <span className="text-[13px] text-[var(--wf-muted)]">
                {setting.description}
              </span>
            </div>
          ))}
          </AdminSection>
          <AdminSection title="Feature flags">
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
          </AdminSection>
        </div>
      )}
    </Panel>
  );
}

function AdminSection({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid gap-4">
      <h3 id={id} className="text-[15px] font-extrabold">
        {title}
      </h3>
      {children}
    </section>
  );
}

function PanelHeading({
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

function ToggleRow({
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

export default function SettingsPage() {
  const { user, isLoading, refreshUser } = useAuth();
  const router = useRouter();
  const [saving, setSaving] = useState(false);

  // Middleware redirects unauthenticated users; show a shell while auth loads.
  if (isLoading || !user) {
    return (
      <>
        <SignBand title="Settings" back={{ href: "/trips", label: "Trips" }} />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[40rem] px-4 py-6 text-[var(--wf-muted)] medium:px-6">
            Loading…
          </div>
        </div>
      </>
    );
  }

  const handleToggleEmail = async (next: boolean) => {
    setSaving(true);
    try {
      await api.users.updatePreferences(next);
      await refreshUser();
      toast.success(
        next ? "Email notifications enabled" : "Email notifications disabled",
        {
          description: next
            ? "You'll receive price-drop alerts via email."
            : "You won't receive price-drop emails.",
        },
      );
    } catch {
      toast.error("Failed to update settings", {
        description: "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    // The app body is height:100vh + overflow:hidden (Aurora canvas), so every
    // route must scroll internally — without this wrapper the page clips at
    // the viewport and content below the fold (e.g. the Admin card's last
    // rows) is unreachable.
    <>
      <SignBand title="Settings" back={{ href: "/trips", label: "Trips" }} />
      <div
        data-testid="settings-scroll-region"
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto max-w-[40rem] px-4 py-5 pb-12 medium:px-6">
          <Button
            variant="ghost"
            size="sm"
            className="mb-3"
            onClick={() => router.push("/trips")}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Back
          </Button>

          <Panel>
            <PanelHeading icon={Mail}>Notifications</PanelHeading>
            <p className="mb-3 text-[var(--wf-muted)]">
              Manage how you hear about price changes on your tracked trips.
            </p>
            <ToggleRow
              id="email-notifications"
              label="Email notifications"
              description="Get a daily digest when a tracked trip drops below your price target."
              checked={user.email_notifications_enabled}
              disabled={saving}
              onCheckedChange={handleToggleEmail}
              ariaLabel="Email notifications"
            />
          </Panel>

          {user.is_admin && <AdminFlagsCard />}
          {user.is_admin && <AdminUsersCard currentUserId={user.id} />}

          <DeleteAccountPanel />

          <LegalLinks className="mt-5" />
        </div>
      </div>
    </>
  );
}
