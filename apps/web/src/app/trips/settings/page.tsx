"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Mail, MessageSquare, ShieldCheck, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Panel } from "../../../components/ui/panel";
import { Pictogram } from "../../../components/ui/pictogram";
import { Switch } from "../../../components/ui/switch";
import { Label } from "../../../components/ui/label";
import { Button } from "../../../components/ui/button";
import { useAuth } from "../../../context/AuthContext";
import { useFeatures } from "../../../context/FeaturesContext";
import { SignBand } from "../../../components/shell/sign-band";
import { DeleteAccountPanel } from "../../../components/settings/delete-account-panel";
import { SubscriptionPanel } from "../../../components/billing/subscription-panel";
import { usePlan } from "../../../hooks/use-plan";
import { LegalLinks } from "../../../components/legal-links";
import { AI_SHARING } from "../../../lib/ai-sharing";
import { api, type FeatureFlagItem } from "../../../lib/api";
import { AdminUsersCard } from "../../../components/admin-users-card";

// Names whose plain humanized form reads wrong.
const FLAG_LABELS: Record<string, string> = { multi_city_trips: "Multi-city trips" };

/** Humanize a snake_case flag name for display ("beta_optimizer" → "Beta optimizer"). */
function flagLabel(name: string): string {
  if (FLAG_LABELS[name]) return FLAG_LABELS[name];
  const spaced = name.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function AdminFlagsCard() {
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
  const { user, isLoading, refreshUser, setAiSharing } = useAuth();
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const { plan, failed: planFailed, reload: reloadPlan } = usePlan();

  // Back from Stripe's billing page: what changed there shows at once, instead of up to two hours later.
  useEffect(() => {
    if (new URLSearchParams(globalThis.location.search).get("from") !== "billing") return;
    globalThis.history.replaceState(null, "", "/trips/settings");
    void api.billing
      .refresh()
      .catch(() => {
        // One of the stores didn't answer. What the other one said is saved, so load it all the same.
      })
      .then(() => {
        reloadPlan();
        void refreshUser();
      });
  }, [reloadPlan, refreshUser]);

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

  const handleToggleAi = async (next: boolean) => {
    setSaving(true);
    try {
      await setAiSharing(next);
    } catch {
      toast.error(AI_SHARING.saveFailed, { description: "Please try again." });
    } finally {
      setSaving(false);
    }
  };

  // The account is locked now, and this page is one that stays open.
  const handleWithdrawn = () => {
    reloadPlan();
    void refreshUser();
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

          <SubscriptionPanel plan={plan} failed={planFailed} onRetry={reloadPlan} onWithdrawn={handleWithdrawn} />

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

          <Panel className="mt-3">
            <PanelHeading icon={MessageSquare}>Privacy</PanelHeading>
            <ToggleRow
              id="ai-sharing"
              label={AI_SHARING.settingsTitle}
              description={AI_SHARING.settingsBody}
              checked={user.ai_sharing_allowed === true}
              disabled={saving}
              onCheckedChange={handleToggleAi}
              ariaLabel={AI_SHARING.settingsTitle}
            />
            <Link href="/privacy" className="inline-flex min-h-11 items-center text-[13px] font-semibold underline underline-offset-4">
              {AI_SHARING.privacy}
            </Link>
          </Panel>

          {user.is_admin && <AdminFlagsCard />}
          {user.is_admin && <AdminUsersCard currentUserId={user.id} />}

          <DeleteAccountPanel plan={plan} planFailed={planFailed} />

          <LegalLinks className="mt-5" />
        </div>
      </div>
    </>
  );
}
