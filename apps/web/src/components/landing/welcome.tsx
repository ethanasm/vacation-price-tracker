"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { ProviderButton } from "../provider-button";
import { LegalLinks } from "../legal-links";
import { DeparturesBoard } from "./departures-board";
import styles from "./welcome.module.css";

function Brand() {
  return (
    <header className={styles.brand}>
      <span aria-hidden="true" />
      Vacation Price Tracker
    </header>
  );
}

function Foot() {
  return (
    <footer className={styles.foot}>
      {/* Google's app check reads this page: keep the full name, and say why we ask. */}
      <p>
        Vacation Price Tracker uses Google sign-in to create your account and recognize you when you come back. It
        stores your email address, which price alerts go to, and Google&apos;s ID for you, but not your name or
        picture.
      </p>
      <LegalLinks />
    </footer>
  );
}

/** Until we know which page this server has: only what both say. */
export function WelcomeWait() {
  return (
    <main className={styles.page} data-landing="" aria-busy="true">
      <Brand />
      <div className={styles.welcome} />
      <Foot />
    </main>
  );
}

/** The page before signing in (approved as Release 1 journeys v1). */
export function Welcome({ apple, failed }: Readonly<{ apple: boolean; failed: boolean }>) {
  return (
    <main className={styles.page} data-landing="">
      <Brand />
      <div className={styles.welcome}>
        <div>
          <h1>Know when your trip gets cheaper.</h1>
          <p className={styles.lede}>
            Track flights and hotels together. We&apos;ll check your prices on a schedule and tell you when they drop.
          </p>
          {failed ? (
            <p role="alert" className={styles.failed}>
              The sign-in didn&apos;t work. Please try again.
            </p>
          ) : null}
          <div className={styles.providers}>
            <ProviderButton provider="google" className={styles.provider}>
              Sign in with Google
            </ProviderButton>
            {apple ? (
              <ProviderButton provider="apple" className={styles.provider}>
                Sign in with Apple
              </ProviderButton>
            ) : null}
          </div>
          <p className={styles.terms}>
            By continuing, you accept our <Link href="/terms">Terms</Link>. <Link href="/privacy">Privacy</Link>
          </p>
        </div>
        <DeparturesBoard
          dates="May 26–Jun 2 · 2 adults"
          spoken="Example from San Francisco to Lisbon. The total fell from $3,696 to $3,166. The price crossed the $3,200 threshold and triggered an alert."
        />
      </div>
      <Foot />
    </main>
  );
}

/** Where deleting an account ends. */
export function AccountDeleted({ onDone }: Readonly<{ onDone: () => void }>) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const leave = () => {
    // A reload must not say it again.
    globalThis.history.replaceState(null, "", "/");
    onDone();
  };
  return (
    <main className={styles.page} data-landing="">
      <Brand />
      <div className={styles.deleted}>
        <h1 ref={heading} tabIndex={-1}>
          Account deleted
        </h1>
        <p className={styles.lede}>
          Your account and its trips are gone. Manage any active Apple subscription separately, in your Apple Account.
        </p>
        <button type="button" onClick={leave}>
          Return to sign-in
        </button>
      </div>
    </main>
  );
}
