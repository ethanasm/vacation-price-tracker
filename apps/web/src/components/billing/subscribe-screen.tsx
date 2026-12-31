"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useAuth } from "../../context/AuthContext";
import { useBillingPortal } from "../../hooks/use-billing-portal";
import { usePageRestored } from "../../hooks/use-page-restored";
import { usePlan } from "../../hooks/use-plan";
import { ApiError, api } from "../../lib/api";
import { redirectTo } from "../../lib/navigation";
import { APPLE_SUBSCRIPTIONS_URL, NOT_SOLD_HERE, offer, STRIPE_FIX, type Offer, type Plan } from "../../lib/plan";
import { expectThanks, forgetThanks } from "../../lib/thanks";
import { SignBand } from "../shell/sign-band";
import { Button } from "../ui/button";
import { Panel } from "../ui/panel";

/** The seller's name on a card statement: Stripe sells for us through Link. */
const STATEMENT_NAME = "LINK.COM";
const NOT_CHECKED = "Couldn't check your subscription";
const IN_A_MINUTE = "Please try again in a minute.";

const taxNote = (currency: Plan["currency"]) =>
  currency === "usd" ? "Prices are in US dollars, plus tax where it applies." : "The price includes VAT.";

function AppleFix() {
  return (
    <>
      <p className="mt-3">
        You subscribed on an iPhone, so Apple takes the payment. Your trips open again once it&apos;s paid.
      </p>
      <Button asChild className="mt-4 w-full">
        <a href={APPLE_SUBSCRIPTIONS_URL}>Fix payment with Apple</a>
      </Button>
    </>
  );
}

/** Lets a paid account in. False when it is still locked. */
async function openIfPaid(refreshUser: () => Promise<boolean>): Promise<boolean> {
  const { locked } = await api.auth.me();
  return !locked && (await refreshUser());
}

/** Never a new subscription: Stripe is still trying to charge for this one. */
function WebsiteFix() {
  const { opening, openPortal } = useBillingPortal();
  return (
    <>
      <p className="mt-3">{STRIPE_FIX} Your trips open again once it&apos;s paid.</p>
      <Button className="mt-4 w-full" onClick={openPortal} disabled={opening}>
        {opening ? "Opening…" : "Fix payment"}
      </Button>
    </>
  );
}

/** Where the website doesn't sell. */
function NotSoldHere({ plan }: Readonly<{ plan: Plan }>) {
  return (
    <Panel>
      <h2 className="text-2xl font-extrabold">{NOT_SOLD_HERE}</h2>
      <p className="mt-2">
        If you have a subscription already, it works everywhere.
        {plan.state === "ended" ? " Your trips and their price history are saved." : null}
      </p>
    </Panel>
  );
}

function Checkout({ text, currency, onRefused }: Readonly<{ text: Offer; currency: Plan["currency"]; onRefused: () => void }>) {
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

  return (
    <>
      <dl className="mt-4 grid gap-3">
        {text.terms.map(({ when, what }) => (
          <div key={when} className="grid gap-x-4 medium:grid-cols-[10rem_1fr]">
            <dt className="font-extrabold">{when}</dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
      <Button className="mt-5 w-full" onClick={start} disabled={starting}>
        {starting ? "Opening the payment page…" : text.button}
      </Button>
      <p className="mt-3 text-[13px] text-[var(--wf-muted)]">
        {taxNote(currency)} Payment is handled by Stripe, and your statement shows{" "}
        {STATEMENT_NAME}. By subscribing you agree to the{" "}
        <Link href="/terms" className="underline">
          terms
        </Link>{" "}
        and{" "}
        <Link href="/privacy" className="underline">
          privacy policy
        </Link>
        .
      </p>
    </>
  );
}

function OfferPanel({ plan, onRefused }: Readonly<{ plan: Plan; onRefused: () => void }>) {
  const fix = plan.payment_failed && plan.store === "app_store" ? <AppleFix /> : <WebsiteFix />;
  if (plan.checkout_open && !plan.sold_here && !plan.payment_failed) {
    return <NotSoldHere plan={plan} />;
  }
  const text = offer(plan, Date.now());
  let action = <p className="mt-3 font-bold">Subscriptions aren&apos;t open yet. Please come back soon.</p>;
  if (plan.payment_failed) {
    action = fix;
  } else if (plan.checkout_open) {
    action = <Checkout text={text} currency={plan.currency} onRefused={onRefused} />;
  }
  return (
    <Panel>
      <h2 className="text-2xl font-extrabold">{text.title}</h2>
      <p className="mt-2">{text.lead}</p>
      {action}
    </Panel>
  );
}

function LinkButton({ onClick, disabled, children }: Readonly<{ onClick: () => void; disabled?: boolean; children: ReactNode }>) {
  return (
    <Button variant="outline" size="sm" onClick={onClick} disabled={disabled}>
      {children}
    </Button>
  );
}

/** What a locked account sees instead of the app, with every way out of it. */
export function SubscribeScreen() {
  const { user, logout, refreshUser } = useAuth();
  const { plan, failed, reload } = usePlan();
  const [checking, setChecking] = useState(false);
  const owes = plan?.payment_failed;
  useEffect(() => {
    // Paying what was owed is not subscribing.
    if (owes) forgetThanks();
  }, [owes]);
  const router = useRouter();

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

  const signOut = async () => {
    try {
      await logout();
      router.push("/");
    } catch {
      toast.error("Couldn't sign you out", { description: "Please try again." });
    }
  };

  let body = <p className="text-[var(--wf-muted)]">Loading…</p>;
  if (plan) {
    body = <OfferPanel plan={plan} onRefused={reload} />;
  } else if (failed) {
    body = (
      <Panel>
        <p className="mb-3">Your plan didn&apos;t load.</p>
        <Button onClick={reload}>Try again</Button>
      </Panel>
    );
  }

  return (
    <>
      <SignBand title="Subscription" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[40rem] px-4 py-5 pb-12 medium:px-6">
          {body}

          <Panel className="mt-3">
            <h2 className="text-lg font-extrabold">Already subscribed?</h2>
            <p className="mt-1 text-[var(--wf-muted)]">
              You&apos;re signed in as {user?.email}. A subscription bought on an iPhone opens the website too, with
              the same sign-in.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {plan?.checkout_open ? (
                <LinkButton onClick={checkAgain} disabled={checking}>
                  {checking ? "Checking…" : "Check again"}
                </LinkButton>
              ) : null}
              <LinkButton onClick={signOut}>Sign out</LinkButton>
            </div>
          </Panel>

          <nav
            aria-label="Account and help"
            className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] font-semibold"
          >
            <Link href="/trips/settings" className="underline underline-offset-4">
              Settings and delete account
            </Link>
            <Link href="/support" className="underline underline-offset-4">
              Contact support
            </Link>
            <Link href="/privacy" className="underline underline-offset-4">
              Privacy
            </Link>
            <Link href="/terms" className="underline underline-offset-4">
              Terms
            </Link>
          </nav>
        </div>
      </div>
    </>
  );
}
