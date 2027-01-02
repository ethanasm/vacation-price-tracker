"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Mail, MessageSquare } from "lucide-react";
import { toast } from "sonner";
import { Panel } from "../../../components/ui/panel";
import { Button } from "../../../components/ui/button";
import { useAuth } from "../../../context/AuthContext";
import { useFeatures } from "../../../context/FeaturesContext";
import { SignBand } from "../../../components/shell/sign-band";
import { AdminFlagsCard } from "../../../components/settings/admin-flags-card";
import { PanelHeading, ToggleRow } from "../../../components/settings/panel-parts";
import { SettingsPage as NewSettingsPage, type SettingsProps } from "../../../components/journeys/settings-page";
import { DeleteAccountPanel } from "../../../components/settings/delete-account-panel";
import { SubscriptionPanel } from "../../../components/billing/subscription-panel";
import { usePlan } from "../../../hooks/use-plan";
import { LegalLinks } from "../../../components/legal-links";
import { AI_SHARING } from "../../../lib/ai-sharing";
import { api } from "../../../lib/api";
import { PageWait } from "../../../components/trip-detail/page-wait";
import { AdminUsersCard } from "../../../components/admin-users-card";

export default function SettingsPage() {
  const { journeysV2, ready } = useFeatures();
  const { plan, failed, reload } = usePlan();
  const { user, refreshUser } = useAuth();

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
        reload();
        void refreshUser();
      });
  }, [reload, refreshUser]);

  // The account is locked now, and this page is one that stays open.
  const onWithdrawn = () => {
    reload();
    void refreshUser();
  };
  const shared = { plan, planFailed: failed, reloadPlan: reload, onWithdrawn };
  if (!ready) return <PageWait title="Settings" locked={user?.locked} />;
  return journeysV2 ? <NewSettingsPage {...shared} /> : <OldSettingsPage {...shared} />;
}

function LoadingSettings() {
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

function OldSettingsPage({ plan, planFailed, reloadPlan, onWithdrawn }: Readonly<SettingsProps>) {
  const { user, isLoading, refreshUser, setAiSharing } = useAuth();
  const router = useRouter();
  const [saving, setSaving] = useState(false);

  // Middleware redirects unauthenticated users; show a shell while auth loads.
  if (isLoading || !user) {
    return <LoadingSettings />;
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

          <SubscriptionPanel plan={plan} failed={planFailed} onRetry={reloadPlan} onWithdrawn={onWithdrawn} />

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
