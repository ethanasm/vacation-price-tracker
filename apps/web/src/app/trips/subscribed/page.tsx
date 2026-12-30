"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Clock } from "lucide-react";
import Link from "next/link";
import { SignBand } from "../../../components/shell/sign-band";
import { StatusScreen } from "../../../components/status-screen";
import { Button } from "../../../components/ui/button";
import { useAuth } from "../../../context/AuthContext";
import { api } from "../../../lib/api";

/** How long to wait before each time we ask, in ms: the payment is usually through at once. */
const WAITS = [0, 2_000, 4_000, 8_000];

/** Asks until the payment is through. False: not in the time a person will wait. */
async function paymentIsThrough(sessionId: string, stopped: () => boolean): Promise<boolean> {
  for (const wait of WAITS) {
    await new Promise((resolve) => setTimeout(resolve, wait));
    if (stopped()) return false;
    try {
      if (await api.billing.finishCheckout(sessionId)) return true;
    } catch {
      // Stripe or RevenueCat didn't answer: ask again.
    }
  }
  return false;
}

/** Where Stripe's payment page sends the browser back to. */
export default function SubscribedPage() {
  const { refreshUser } = useAuth();
  const router = useRouter();
  const [state, setState] = useState<"checking" | "open" | "pending">("checking");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const sessionId = new URLSearchParams(globalThis.location.search).get("session_id");
    if (!sessionId) {
      router.replace("/trips");
      return;
    }
    let left = false;
    void paymentIsThrough(sessionId, () => left).then(async (through) => {
      if (left) return;
      // Not "all set" until the app knows it too, or the next page would be the locked screen.
      const open = through && (await refreshUser());
      if (!left) setState(open ? "open" : "pending");
    });
    return () => {
      left = true;
    };
  }, [attempt, refreshUser, router]);

  const askAgain = useCallback(() => {
    setState("checking");
    setAttempt((count) => count + 1);
  }, []);

  if (state === "open") {
    return (
      <>
        <SignBand title="Subscription" />
        <StatusScreen
          icon={Check}
          tone="mute"
          headingLevel={2}
          title="You're all set"
          text="Your subscription works here and in the iPhone app, with the same sign-in. You can see or cancel it in Settings at any time."
          actions={
            <Button asChild>
              <Link href="/trips">Go to your trips</Link>
            </Button>
          }
        />
      </>
    );
  }
  return (
    <>
      <SignBand title="Subscription" />
      <StatusScreen
        icon={Clock}
        tone="mute"
        headingLevel={2}
        title={state === "checking" ? "Setting up your subscription…" : "This is taking longer than usual"}
        text={
          state === "checking"
            ? "This takes a few seconds."
            : "We couldn't confirm your payment yet. Your trips open as soon as we can. Don't pay again."
        }
        actions={state === "pending" ? <Button onClick={askAgain}>Check again</Button> : undefined}
      />
    </>
  );
}
