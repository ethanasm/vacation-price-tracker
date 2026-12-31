"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { CreditCard } from "lucide-react";
import { useBillingPortal } from "../../hooks/use-billing-portal";
import {
  APPLE_SUBSCRIPTIONS_URL,
  APPLE_WITHDRAWAL,
  inEurope,
  money,
  NOT_SOLD_HERE,
  paysTwice,
  showsPlan,
  STRIPE_FIX,
  subscriptionText,
  UNPAID_DETAIL,
  unpaidStore,
  type Plan,
} from "../../lib/plan";
import { Button } from "../ui/button";
import { Panel } from "../ui/panel";
import { Pictogram } from "../ui/pictogram";
import { WithdrawButton } from "./withdraw-button";

function Frame({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <Panel className="mb-3">
      <h2 className="mb-3 flex items-center gap-2.5 text-lg font-extrabold">
        <Pictogram icon={CreditCard} size="sm" tone="mute" />
        Subscription
      </h2>
      {children}
    </Panel>
  );
}

/** One subscription, with the way to the store that holds it. */
function Row({
  store,
  title,
  detail,
  owes,
  children,
}: Readonly<{ store: Plan["store"]; title: string; detail: string; owes: boolean; children?: ReactNode }>) {
  const { opening, openPortal } = useBillingPortal();

  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="min-w-0 flex-1 basis-64">
        <p className="font-bold">
          {title} {store === "app_store" ? "with Apple" : "on the website"}
        </p>
        <p className="text-[13px] text-[var(--wf-muted)]">{owes && store === "stripe" ? `${detail} ${STRIPE_FIX}` : detail}</p>
      </div>
      {store === "app_store" ? (
        <Button asChild variant="outline" size="sm">
          <a href={APPLE_SUBSCRIPTIONS_URL}>Manage subscription</a>
        </Button>
      ) : (
        <Button variant="outline" size="sm" onClick={openPortal} disabled={opening}>
          {opening ? "Opening…" : "Manage subscription"}
        </Button>
      )}
      {children}
    </li>
  );
}

interface SubscriptionPanelProps {
  plan: Plan | null;
  /** The plan didn't load. */
  failed?: boolean;
  onRetry?: () => void;
  onWithdrawn?: () => void;
}

/** Settings: what the person pays for, and the store where they change or cancel it. */
export function SubscriptionPanel({ plan, failed = false, onRetry, onWithdrawn = () => {} }: Readonly<SubscriptionPanelProps>) {
  if (!plan && failed) {
    return (
      <Frame>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-[var(--wf-muted)]">This didn&apos;t load.</p>
          <Button variant="outline" size="sm" onClick={onRetry}>
            Try again
          </Button>
        </div>
      </Frame>
    );
  }
  if (!showsPlan(plan)) return null;
  const unpaid = unpaidStore(plan);

  if (unpaid) {
    return (
      <Frame>
        <ul>
          <Row store={unpaid} title="Payment problem" detail={UNPAID_DETAIL} owes />
        </ul>
      </Frame>
    );
  }
  if (plan.subscriptions.length === 0) {
    if (plan.checkout_open && !plan.sold_here) {
      return (
        <Frame>
          <p className="text-[var(--wf-muted)]">You don&apos;t have a subscription. {NOT_SOLD_HERE}.</p>
        </Frame>
      );
    }
    return (
      <Frame>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-[var(--wf-muted)]">You don&apos;t have a subscription.</p>
          <Button asChild size="sm">
            <Link href="/trips">See the price</Link>
          </Button>
        </div>
      </Frame>
    );
  }
  return (
    <Frame>
      {paysTwice(plan) ? (
        <p role="alert" className="mb-4 font-bold">
          You&apos;re paying twice: with Apple and on the website. One is enough for both, so cancel the other.
        </p>
      ) : null}
      <ul className="grid gap-4">
        {plan.subscriptions.map((found) => {
          const price = typeof found.price === "number" ? money(found.price, found.currency) : null;
          return (
            <Row
              key={`${found.store} ${found.until}`}
              store={found.store}
              owes={found.payment_failed}
              {...subscriptionText(found, price, Date.now())}
            >
              {found.withdraw_until ? (
                <WithdrawButton until={found.withdraw_until} isTrial={found.is_trial} onWithdrawn={onWithdrawn} />
              ) : null}
              {found.store === "app_store" && inEurope(plan) ? (
                <p className="basis-full text-[13px] text-[var(--wf-muted)]">{APPLE_WITHDRAWAL}</p>
              ) : null}
            </Row>
          );
        })}
      </ul>
    </Frame>
  );
}
