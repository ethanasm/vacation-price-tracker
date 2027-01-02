"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import compare from "@/components/compare/compare.module.css";
import { BoardBand } from "@/components/trip-detail/board-band";
import shared from "@/components/trip-detail/trip-detail.module.css";
import { useAuth } from "@/context/AuthContext";
import { useBillingPortal } from "@/hooks/use-billing-portal";
import { useCheckAgain, useCheckout } from "@/hooks/use-checkout";
import { usePlan } from "@/hooks/use-plan";
import { APPLE_SUBSCRIPTIONS_URL, notSold, offer, type Plan, planOffer, STRIPE_FIX } from "@/lib/plan";
import styles from "./journeys.module.css";
import { useWaitingRoute } from "@/lib/pinpoints-store";
import { stillWaiting } from "@/lib/pinpoints";
import { LeaveSheet } from "./leave-sheet";

const YELLOW = `${compare.yellow} ${compare.fill}`;
const BORDER = `${compare.border} ${compare.fill}`;
const SWITCH_ID = "plan-switch-account";

/** The plan page, in place of the app for an account with no plan. */
export function PlanPage() {
  const { user } = useAuth();
  const { plan, failed, reload } = usePlan();
  const { checking, checkAgain } = useCheckAgain(plan);
  const [leaving, setLeaving] = useState(false);
  const route = useWaitingRoute();
  const draftWaits = route !== null && !("ended" in stillWaiting(route, user?.id ?? null));

  const again = (
    <button type="button" className={BORDER} aria-disabled={checking || undefined} onClick={() => !checking && void checkAgain()}>
      {checking ? "Checking…" : "Already subscribed? Check again"}
    </button>
  );
  let words = { title: "Your plan", lead: "" };
  let box: ReactNode = <p>Loading your plan…</p>;
  if (plan) {
    const problem = trouble(plan);
    words = problem ?? planOffer(plan, Date.now());
    if (!problem && draftWaits) words = { ...words, lead: "Your draft will wait while you confirm access." };
    box = problem ? (
      <>
        {problem.action}
        {plan.checkout_open && again}
      </>
    ) : (
      <Buy plan={plan} onRefused={reload}>
        {again}
      </Buy>
    );
  } else if (failed) {
    box = (
      <>
        <p>Your plan didn&apos;t load.</p>
        <button type="button" className={YELLOW} onClick={reload}>
          Try again
        </button>
      </>
    );
  }
  return (
    <div className={shared.page} data-scroll="page" data-testid="plan-page">
      <BoardBand chat={null} locked />
      <div className={`${shared.shell} ${styles.centered}`}>
        <h1 className={shared.name}>{words.title}</h1>
        {words.lead && <p className={styles.lead}>{words.lead}</p>}
        <section className={styles.planBox} aria-label="Plan">
          {box}
          <button type="button" id={SWITCH_ID} className={styles.linkFill} onClick={() => setLeaving(true)}>
            Use another account
          </button>
        </section>
        <p className={styles.signedIn}>Signed in as {user?.email}</p>
        <nav className={styles.planLinks} aria-label="Account and help">
          <Link href="/trips/settings">Settings &amp; delete account</Link>
          <span>
            <Link href="/support">Get help</Link>
            <Link href="/terms">Terms</Link>
            <Link href="/privacy">Privacy</Link>
          </span>
        </nav>
      </div>
      {leaving && <LeaveSheet switching opener={SWITCH_ID} onClose={() => setLeaving(false)} />}
    </div>
  );
}

/** Why nothing is for sale here right now, and what can be done. Null when the plan can be bought. */
function trouble(plan: Plan): { title: string; lead: string; action: ReactNode } | null {
  if (plan.payment_failed) {
    const { title, lead } = offer(plan, Date.now());
    return { title, lead, action: plan.store === "app_store" ? <AppleFix /> : <WebsiteFix /> };
  }
  const why = notSold(plan);
  if (why) {
    const kept = plan.state === "ended" ? " Your trips and their price history are saved." : "";
    return { title: why, lead: `If you have a subscription already, it works everywhere.${kept}`, action: null };
  }
  if (!plan.checkout_open) {
    return {
      title: planOffer(plan, Date.now()).title,
      lead: "Subscriptions aren't open yet. Please come back soon.",
      action: null,
    };
  }
  return null;
}

function AppleFix() {
  return (
    <>
      <p>You subscribed on an iPhone, so Apple takes the payment. Your trips open again once it&apos;s paid.</p>
      <a href={APPLE_SUBSCRIPTIONS_URL} className={YELLOW}>
        Fix payment with Apple
      </a>
    </>
  );
}

/** Never a new subscription: Stripe is still trying to charge for this one. */
function WebsiteFix() {
  const { opening, openPortal } = useBillingPortal();
  return (
    <>
      <p>{STRIPE_FIX} Your trips open again once it&apos;s paid.</p>
      <button type="button" className={YELLOW} aria-disabled={opening || undefined} onClick={() => !opening && void openPortal()}>
        {opening ? "Opening…" : "Fix payment"}
      </button>
    </>
  );
}

function Buy({ plan, onRefused, children }: Readonly<{ plan: Plan; onRefused: () => void; children: ReactNode }>) {
  const { starting, start } = useCheckout(onRefused);
  const text = planOffer(plan, Date.now());
  return (
    <>
      <div className={styles.planPrice}>
        {text.price} <small>per month</small>
      </div>
      <p>{text.about}</p>
      <dl className={styles.due}>
        {text.due.map(({ when, what }) => (
          <div key={when}>
            <dt>{when}</dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
      <p className={compare.hint}>{text.hint}</p>
      <p className={`${compare.info} ${styles.overlap}`}>
        Already paying for Pinpoints Pro? Manage it in Pinpoints Settings to avoid overlapping payments.
      </p>
      <button type="button" className={YELLOW} aria-disabled={starting || undefined} onClick={() => !starting && void start()}>
        {starting ? "Opening the payment page…" : text.button}
        {!starting && <ChevronRight size={18} aria-hidden="true" />}
      </button>
      <p className={styles.agree}>
        By subscribing you agree to the <Link href="/terms">Terms</Link> and <Link href="/privacy">Privacy</Link> policy.
      </p>
      {children}
    </>
  );
}
