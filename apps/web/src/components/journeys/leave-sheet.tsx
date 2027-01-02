"use client";

import compare from "@/components/compare/compare.module.css";
import { Sheet } from "@/components/trip-detail/sheets";
import { useAuth } from "@/context/AuthContext";
import { useLeave } from "@/hooks/use-leave";

/** Asks before signing out, to leave or to use another account. */
export function LeaveSheet({
  switching,
  opener,
  onClose,
}: Readonly<{ switching: boolean; opener: string; onClose: () => void }>) {
  const { user } = useAuth();
  const { leaving, leave } = useLeave();
  return (
    <Sheet title={switching ? "Change accounts?" : "Sign out?"} opener={opener} onClose={onClose}>
      <p>
        {user?.locked ? "Anything you started filling in here" : "Any unfinished draft"} will be cleared. Saved trips stay
        with this account.
      </p>
      <button
        type="button"
        className={`${compare.yellow} ${compare.fill}`}
        aria-disabled={leaving || undefined}
        onClick={() => void leave()}
      >
        {leaving ? "Signing out…" : "Continue"}
      </button>
      <button type="button" className={`${compare.border} ${compare.fill}`} onClick={onClose}>
        Stay signed in
      </button>
    </Sheet>
  );
}
