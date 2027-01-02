"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useAuth } from "../context/AuthContext";
import { ApiError, api } from "../lib/api";
import { redirectTo } from "../lib/navigation";
import type { Plan } from "../lib/plan";
import { expectThanks, forgetThanks } from "../lib/thanks";
import { usePageRestored } from "./use-page-restored";

const NOT_CHECKED = "Couldn't check your subscription";
const IN_A_MINUTE = "Please try again in a minute.";

/** Lets a paid account in. False when it is still locked. */
async function openIfPaid(refreshUser: () => Promise<boolean>): Promise<boolean> {
  const { locked } = await api.auth.me();
  return !locked && (await refreshUser());
}

/** Opens Stripe's page for subscribing. `onRefused`: what we sell this person has changed. */
export function useCheckout(onRefused: () => void): { starting: boolean; start: () => Promise<void> } {
  const { user, refreshUser } = useAuth();
  const [starting, setStarting] = useState(false);
  usePageRestored(() => setStarting(false));

  const start = async () => {
    setStarting(true);
    try {
      const page = await api.billing.checkout();
      if (user) expectThanks(user.id);
      redirectTo(page);
    } catch (error) {
      setStarting(false);
      if (error instanceof ApiError && error.status === 409) {
        // Paid already, perhaps on an iPhone: open the app instead.
        const paid = error.type?.endsWith("/already-subscribed");
        if (paid && (await openIfPaid(refreshUser).catch(() => false))) return;
        toast.error("You can't subscribe right now", { description: error.detail });
        if (error.type?.endsWith("/not-sold-here") || error.type?.endsWith("/payment-to-fix")) onRefused();
        return;
      }
      toast.error("The payment page didn't open", {
        description: "You haven't been charged. Please try again in a minute.",
      });
    }
  };
  return { starting, start };
}

/** Asks both stores again, for someone who says they have paid. */
export function useCheckAgain(plan: Plan | null): { checking: boolean; checkAgain: () => Promise<void> } {
  const { refreshUser } = useAuth();
  const [checking, setChecking] = useState(false);
  const owes = plan?.payment_failed;
  useEffect(() => {
    // Paying what was owed is not subscribing.
    if (owes) forgetThanks();
  }, [owes]);

  const checkAgain = async () => {
    setChecking(true);
    try {
      // A refresh that failed may still have saved what one of the stores said, so look either way.
      const asked = await api.billing.refresh().then(
        () => true,
        () => false,
      );
      if (!(await openIfPaid(refreshUser))) {
        if (!asked) {
          toast.error(NOT_CHECKED, { description: IN_A_MINUTE });
        } else if (plan?.payment_failed) {
          toast.error("The payment hasn't gone through yet");
        } else {
          toast.error("No subscription found for this account", {
            description: "If you subscribed with another sign-in, sign out and use that one.",
          });
        }
      }
    } catch {
      toast.error(NOT_CHECKED, { description: IN_A_MINUTE });
    }
    setChecking(false);
  };
  return { checking, checkAgain };
}
