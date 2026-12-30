"use client";

import { useState } from "react";
import Link from "next/link";
import { CreditCard } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { redirectTo } from "../../lib/navigation";
import { APPLE_SUBSCRIPTIONS_URL, showsPlan, subscriptionText, usd, type Plan } from "../../lib/plan";
import { Button } from "../ui/button";
import { Panel } from "../ui/panel";
import { Pictogram } from "../ui/pictogram";

/** Settings: what the person pays for, and the store where they change or cancel it. */
export function SubscriptionPanel({ plan }: Readonly<{ plan: Plan | null }>) {
  const [opening, setOpening] = useState(false);
  if (!showsPlan(plan)) return null;
  const running = plan.subscriptions;

  const openPortal = async () => {
    setOpening(true);
    try {
      redirectTo(await api.billing.portal());
    } catch {
      setOpening(false);
      toast.error("The billing page didn't open", { description: "Please try again in a minute." });
    }
  };

  return (
    <Panel className="mb-3">
      <h2 className="mb-3 flex items-center gap-2.5 text-lg font-extrabold">
        <Pictogram icon={CreditCard} size="sm" tone="mute" />
        Subscription
      </h2>
      {running.length > 1 ? (
        <p role="alert" className="mb-4 font-bold">
          You&apos;re paying twice: with Apple and on the website. One is enough for both, so cancel the other.
        </p>
      ) : null}
      {running.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-[var(--wf-muted)]">You don&apos;t have a subscription.</p>
          <Button asChild size="sm">
            <Link href="/trips">See the price</Link>
          </Button>
        </div>
      ) : (
        <ul className="grid gap-4">
          {running.map((subscription) => {
            const apple = subscription.store === "app_store";
            const { title, detail } = subscriptionText(subscription, apple ? null : usd(plan.price_usd), Date.now());
            return (
              <li key={subscription.store} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="font-bold">
                    {title} {apple ? "with Apple" : "on the website"}
                  </p>
                  <p className="text-[13px] text-[var(--wf-muted)]">{detail}</p>
                </div>
                {apple ? (
                  <Button asChild variant="outline" size="sm">
                    <a href={APPLE_SUBSCRIPTIONS_URL}>Manage subscription</a>
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" onClick={openPortal} disabled={opening}>
                    {opening ? "Opening…" : "Manage subscription"}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
