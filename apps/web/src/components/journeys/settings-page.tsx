"use client";

import { ArrowLeft, ChevronRight, type LucideIcon, Settings, Users } from "lucide-react";
import Link from "next/link";
import { type FormEvent, type ReactNode, useState } from "react";
import { toast } from "sonner";
import { AdminUsersCard } from "@/components/admin-users-card";
import { SubscriptionDetails } from "@/components/billing/subscription-panel";
import { AiConsentSheet } from "@/components/chat/ai-consent";
import compare from "@/components/compare/compare.module.css";
import { Field } from "@/components/compare/search-sheet";
import { problemText } from "@/components/compare/use-comparison";
import { AdminFlagsCard } from "@/components/settings/admin-flags-card";
import { DELETE_CONFIRMATION } from "@/components/settings/delete-account-panel";
import { BoardBand } from "@/components/trip-detail/board-band";
import { BoardPage } from "@/components/trip-detail/board-page";
import { Sheet } from "@/components/trip-detail/sheets";
import shared from "@/components/trip-detail/trip-detail.module.css";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { useDeleteAccount } from "@/hooks/use-delete-account";
import { api } from "@/lib/api";
import { deletionNote, type Plan, planStatus, showsPlan } from "@/lib/plan";
import { PINPOINTS_URL } from "@/lib/pinpoints";
import styles from "./journeys.module.css";
import { LeaveSheet } from "./leave-sheet";
import { Toggle } from "./new-trip-page";

export interface SettingsProps {
  plan: Plan | null;
  planFailed: boolean;
  reloadPlan: () => void;
  onWithdrawn: () => void;
}

type Open = "plan" | "pinpoints" | "switch" | "leave" | "notices" | "theme" | "ai" | "delete";
type Mode = ReturnType<typeof useTheme>["mode"];
const MODES: Record<Mode, string> = { light: "Light", dark: "Dark", system: "Automatic" };
const YELLOW = `${compare.yellow} ${compare.fill}`;
const BORDER = `${compare.border} ${compare.fill}`;
const idOf = (row: Open) => `settings-${row}`;

/** Account, preferences, privacy and support. Open to an account with no plan too. */
export function SettingsPage({ plan, planFailed, reloadPlan, onWithdrawn }: Readonly<SettingsProps>) {
  const { user, setAiSharing } = useAuth();
  const { mode, setMode } = useTheme();
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  if (!user) return null;

  const channels = [
    user.email_notifications_enabled && "Email",
    user.push_notifications_enabled && "Push",
  ].filter(Boolean);
  const row = (name: Open, title: string, about?: string) => (
    <Row id={idOf(name)} title={title} about={about} onPress={() => setOpen(name)} />
  );
  const nothingHeld = plan && plan.subscriptions.length === 0 && !plan.payment_failed;
  const body = (
    <>
      <Link href="/trips" className={styles.textLink}>
        <ArrowLeft size={18} aria-hidden="true" />
        {user.locked ? "Subscription" : "Trips"}
      </Link>
      <h1 className={shared.name}>Settings</h1>
      <p className={styles.counts}>{user.email}</p>
      <div className={styles.settingsGrid}>
        <Group icon={Users} title="Account">
          {!plan && planFailed && <Row title="Subscription" about="This didn't load. Try again" onPress={reloadPlan} />}
          {showsPlan(plan) &&
            (user.locked && nothingHeld ? (
              <RowLink href="/trips" title="Subscription" about={planStatus(plan, Date.now())} />
            ) : (
              row("plan", "Subscription", planStatus(plan, Date.now()))
            ))}
          {row("pinpoints", "Pinpoints", "Saved routes and account help")}
          {row("switch", "Switch account", "Clear the current draft")}
          {row("leave", "Sign out", "Keep trips with this account")}
        </Group>
        <div>
          <Group icon={Settings} title="Preferences">
            {row("notices", "Notifications", channels.join(" and ") || "Off")}
            {row("theme", "Appearance", MODES[mode])}
            {row("ai", "AI Assistant", user.ai_sharing_allowed ? "Allowed" : "Off")}
          </Group>
          <Group icon={Settings} title="Privacy & support">
            <RowLink href="/privacy" title="Privacy" />
            <RowLink href="/terms" title="Terms of use" />
            <RowLink href="/support" title="Get help" />
            <button
              type="button"
              id={idOf("delete")}
              className={`${styles.textLink} ${styles.danger}`}
              onClick={() => setOpen("delete")}
            >
              Delete account
            </button>
          </Group>
        </div>
      </div>
      {user.is_admin && (
        <>
          <AdminFlagsCard />
          <AdminUsersCard currentUserId={user.id} />
        </>
      )}

      {open === "plan" && plan && (
        <Sheet title="Manage subscription" opener={idOf("plan")} onClose={close}>
          <SubscriptionDetails
            plan={plan}
            onWithdrawn={() => {
              close();
              onWithdrawn();
            }}
          />
          <button type="button" className={BORDER} onClick={close}>
            Done
          </button>
        </Sheet>
      )}
      {open === "pinpoints" && (
        <Sheet title="Pinpoints" opener={idOf("pinpoints")} onClose={close}>
          <p>
            Explore destinations in Pinpoints. A saved route can start a trip here. Your accounts and subscriptions
            stay separate.
          </p>
          <p>
            Sign in to both apps with the same verified address. A private relay address may need help confirming
            ownership. Accounts never merge automatically.
          </p>
          <p>
            Manage any separate Pinpoints Pro subscription in Pinpoints Settings. Changing Tracker doesn&apos;t cancel
            it.
          </p>
          <a href={PINPOINTS_URL} className={YELLOW}>
            Open Pinpoints
          </a>
          <Link href="/support" className={BORDER}>
            Get help
          </Link>
        </Sheet>
      )}
      {(open === "switch" || open === "leave") && (
        <LeaveSheet switching={open === "switch"} opener={idOf(open)} onClose={close} />
      )}
      {open === "notices" && <Notices onClose={close} />}
      {open === "theme" && (
        <Sheet title="Appearance" opener={idOf("theme")} onClose={close}>
          <fieldset className={styles.segments} style={{ "--count": 3 } as React.CSSProperties}>
            <legend className="sr-only">Appearance</legend>
            {(Object.keys(MODES) as Mode[]).map((each) => (
              <button key={each} type="button" aria-pressed={mode === each} onClick={() => setMode(each)}>
                {MODES[each]}
              </button>
            ))}
          </fieldset>
          <p>Automatic is dark from 6 in the evening to 8 in the morning.</p>
        </Sheet>
      )}
      {open === "ai" && (
        <AiConsentSheet
          allowed={user.ai_sharing_allowed === true}
          opener={idOf("ai")}
          onAnswer={setAiSharing}
          onClose={close}
        />
      )}
      {open === "delete" && <DeleteSheet plan={plan} planFailed={planFailed} onClose={close} />}
    </>
  );
  if (!user.locked) {
    return (
      <BoardPage testId="settings-page" chatKey="settings-chat" className={styles.settings}>
        {body}
      </BoardPage>
    );
  }
  return (
    <div className={shared.page} data-scroll="page" data-testid="settings-page">
      <BoardBand chat={null} locked />
      <div className={`${shared.shell} ${styles.settings}`}>{body}</div>
    </div>
  );
}

function Group({ icon: Icon, title, children }: Readonly<{ icon: LucideIcon; title: string; children: ReactNode }>) {
  return (
    <section className={`${compare.head} ${styles.group}`}>
      <h2>
        <span className={compare.tile} aria-hidden="true">
          <Icon size={18} />
        </span>
        {title}
      </h2>
      {children}
    </section>
  );
}

function Words({ title, about }: Readonly<{ title: string; about?: string }>) {
  return (
    <>
      <span>
        <b>{title}</b>
        {about && <small>{about}</small>}
      </span>
      <ChevronRight size={18} aria-hidden="true" />
    </>
  );
}

function Row({
  id,
  title,
  about,
  onPress,
}: Readonly<{ id?: string; title: string; about?: string; onPress: () => void }>) {
  return (
    <button type="button" id={id} className={styles.menuRow} onClick={onPress}>
      <Words title={title} about={about} />
    </button>
  );
}

function RowLink({ href, title, about }: Readonly<{ href: string; title: string; about?: string }>) {
  return (
    <Link href={href} className={styles.menuRow}>
      <Words title={title} about={about} />
    </Link>
  );
}

function Notices({ onClose }: Readonly<{ onClose: () => void }>) {
  const { user, refreshUser } = useAuth();
  const [email, setEmail] = useState(user?.email_notifications_enabled ?? true);
  const [push, setPush] = useState(user?.push_notifications_enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setProblem(null);
    try {
      await api.users.setNotifications({ email, push });
      await refreshUser();
      toast.success("Preferences saved");
      onClose();
    } catch (error) {
      setProblem(problemText(error));
      setSaving(false);
    }
  };
  return (
    <Sheet title="Notifications" opener={idOf("notices")} onClose={onClose}>
      <form onSubmit={save}>
        <Toggle label="Email" checked={email} onChange={setEmail} />
        <Toggle label="Push notifications" hint="On your phone" checked={push} onChange={setPush} />
        <p>These apply to the price alerts of every trip. Each trip has its own price target.</p>
        {problem && (
          <p className={compare.refused} role="alert">
            {problem}
          </p>
        )}
        <button type="submit" className={YELLOW} aria-disabled={saving || undefined}>
          {saving ? "Saving…" : "Save preferences"}
        </button>
      </form>
    </Sheet>
  );
}

function DeleteSheet({
  plan,
  planFailed,
  onClose,
}: Readonly<{ plan: Plan | null; planFailed: boolean; onClose: () => void }>) {
  const [typed, setTyped] = useState("");
  const { deleting, remove } = useDeleteAccount("/?signedout=1&deleted=1");
  const armed = typed.trim() === DELETE_CONFIRMATION;
  const note = deletionNote(plan, planFailed);
  // Once it is being deleted there is no way back.
  const close = () => {
    if (!deleting) onClose();
  };
  return (
    <Sheet title="Delete account?" opener={idOf("delete")} onClose={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (armed) void remove();
        }}
      >
        <p>
          This permanently removes your account, all your trips, saved prices, reminders and conversations.
          {note ? ` ${note}` : ""}
        </p>
        <Link href="/account-deletion" className={styles.textLink}>
          What gets deleted
        </Link>
        <Field label={`Type ${DELETE_CONFIRMATION} to confirm`}>
          {(id) => (
            <input
              id={id}
              value={typed}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              disabled={deleting}
              onChange={(event) => setTyped(event.target.value)}
            />
          )}
        </Field>
        <button type="submit" className={`${shared.save} ${shared.delete}`} disabled={!armed || deleting}>
          {deleting ? "Deleting…" : "Delete account"}
        </button>
        <button type="button" className={BORDER} disabled={deleting} onClick={close}>
          Cancel
        </button>
      </form>
    </Sheet>
  );
}
