"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Clock, TriangleAlert, UserPlus } from "lucide-react";
import { SignUpTerms } from "../../components/legal-links";
import { ProviderButton } from "../../components/provider-button";
import { StatusScreen } from "../../components/status-screen";
import { Button } from "../../components/ui/button";
import { ApiError, api, type NewAccountInfo } from "../../lib/api";
import { redirectTo } from "../../lib/navigation";
import { PROVIDER_NAMES } from "../../lib/sign-in";

const REFUSED: Record<string, string> = {
  signups_full: "full",
  not_approved: "approval",
  sign_in_in_use: "in-use",
};

/**
 * Asked when someone signs in with a Google or Apple sign-in that no account
 * uses. Someone who already has an account under the other one would otherwise
 * end up with two.
 */
export default function NewAccountPage() {
  const [info, setInfo] = useState<NewAccountInfo | null>(null);
  const [expired, setExpired] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  const [creating, setCreating] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.auth.newAccount().then(
      (found) => {
        if (!cancelled) setInfo(found);
      },
      (error) => {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 404) setExpired(true);
        else setUnreachable(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const create = async () => {
    setCreating(true);
    setFailed(false);
    try {
      await api.auth.createAccount();
      redirectTo("/trips");
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        redirectTo(`/access-denied?reason=${REFUSED[error.detail ?? ""] ?? "denied"}`);
        return;
      }
      if (error instanceof ApiError && error.status === 401) setExpired(true);
      else setFailed(true);
      setCreating(false);
    }
  };

  const back = (
    <Button asChild variant="ghost">
      <Link href="/">
        <ArrowLeft size={20} aria-hidden="true" />
        Back to sign in
      </Link>
    </Button>
  );

  if (expired) {
    return (
      <main>
        <StatusScreen
          icon={Clock}
          tone="mute"
          fill="screen"
          title="Sign in again"
          text="That sign-in timed out. No account was created."
          actions={back}
        />
      </main>
    );
  }
  if (unreachable) {
    return (
      <main>
        <StatusScreen
          icon={TriangleAlert}
          tone="mute"
          fill="screen"
          title="This page didn't load"
          text="No account was created. Check your connection and try again."
          actions={
            <>
              <Button onClick={() => globalThis.location.reload()}>Try again</Button>
              {back}
            </>
          }
        />
      </main>
    );
  }
  if (!info) return <main aria-busy="true" />;

  const name = PROVIDER_NAMES[info.provider];
  const other = info.provider === "google" ? "apple" : "google";
  return (
    <main>
      <StatusScreen
        icon={UserPlus}
        tone="mute"
        fill="screen"
        title="Create a new account?"
        text={
          <>
            No account uses {info.email ? <strong>{info.email}</strong> : `this ${name} sign-in`} yet. If you
            already use Price Tracker with {PROVIDER_NAMES[other]}, sign in with that instead. We&apos;ll add{" "}
            {name} to your account, so either one opens it.
          </>
        }
        actions={
          <>
            <Button onClick={() => void create()} disabled={creating}>
              {creating ? "Creating…" : "Create a new account"}
            </Button>
            <ProviderButton provider={other} purpose="join">
              Sign in with {PROVIDER_NAMES[other]} instead
            </ProviderButton>
            {back}
          </>
        }
      >
        <SignUpTerms className="mt-3 text-[13px] text-[var(--wf-muted)]" />
        {failed ? (
          <p role="alert" className="mt-3 text-[var(--wf-stop)]">
            The account wasn&apos;t created. Please try again.
          </p>
        ) : null}
      </StatusScreen>
    </main>
  );
}
