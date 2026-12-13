"use client";

import { useEffect, useRef, useState } from "react";
import { Users } from "lucide-react";
import { toast } from "sonner";
import { Chip } from "./ui/chip";
import { Label } from "./ui/label";
import { Panel } from "./ui/panel";
import { Pictogram } from "./ui/pictogram";
import { Switch } from "./ui/switch";
import { api, type UserAccessItem, type UserAccessResponse } from "../lib/api";
import {
  accessBadges,
  errorDetail,
  seatsSummary,
  spendText,
  withApproved,
  withUser,
} from "../lib/user-access";

/**
 * Admin-only card on the settings page, next to the feature-flag card: every
 * user with today's spend against the daily cap, and a switch that approves
 * the account or turns it off. Mobile twin:
 * apps/mobile/components/admin-users-card.tsx.
 */
export function AdminUsersCard({ currentUserId }: Readonly<{ currentUserId?: string }>) {
  const [access, setAccess] = useState<UserAccessResponse | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    api.userAccess
      .list()
      .then((response) => {
        if (mountedRef.current) setAccess(response);
      })
      .catch(() => {
        if (mountedRef.current) setLoadFailed(true);
      });
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleToggle = async (user: UserAccessItem, next: boolean) => {
    setSavingId(user.id);
    // Flip the switch right away; a refusal puts it back.
    setAccess((current) => current && withApproved(current, user.id, next));
    try {
      const updated = await api.userAccess.setApproved(user.id, next);
      setAccess((current) => current && withUser(current, updated));
      toast.success(`${user.email} ${next ? "approved" : "turned off"}`);
      // Seats used moves with approval; reread the summary in the background.
      api.userAccess
        .list()
        .then((response) => {
          if (mountedRef.current) setAccess(response);
        })
        .catch(() => {});
    } catch (err) {
      setAccess((current) => current && withApproved(current, user.id, user.approved));
      toast.error("Failed to update user", {
        description: errorDetail(err) ?? "Please try again.",
      });
    } finally {
      setSavingId(null);
    }
  };

  return (
    <Panel className="mt-3">
      <h2 className="mb-3 flex items-center gap-2.5 text-lg font-extrabold">
        <Pictogram icon={Users} size="sm" tone="mute" />
        Users
      </h2>
      {loadFailed ? (
        <p className="text-[var(--wf-muted)]">Failed to load users.</p>
      ) : access === null ? (
        <p className="text-[var(--wf-muted)]">Loading users…</p>
      ) : (
        <>
          <p className="mb-4 text-[var(--wf-muted)]">{seatsSummary(access)}</p>
          <ul className="grid gap-4">
            {access.users.map((user) => {
              const badges = accessBadges(user, access.signup_requires_approval);
              const switchId = `user-approved-${user.id}`;
              return (
                <li key={user.id} className="flex items-center justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <Label htmlFor={switchId} className="break-all">
                      {user.email}
                    </Label>
                    <p className="text-[13px] text-[var(--wf-muted)]">{spendText(user, access.cap_usd)}</p>
                    {badges.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {badges.map((badge) => (
                          <Chip key={badge.label} kind={badge.tone === "hold" ? "stale" : "learn"}>
                            {badge.label}
                          </Chip>
                        ))}
                      </div>
                    )}
                  </div>
                  <Switch
                    id={switchId}
                    checked={user.approved}
                    // Your own account cannot be turned off (the API answers 400).
                    disabled={savingId !== null || user.id === currentUserId}
                    onCheckedChange={(next) => handleToggle(user, next)}
                    aria-label={`Approved: ${user.email}`}
                  />
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Panel>
  );
}
