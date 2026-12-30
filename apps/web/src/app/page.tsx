"use client";
import { useEffect, useState } from "react";
import { BedDouble, Bell, Plane, type LucideIcon } from "lucide-react";
import styles from "./page.module.css";
import { ProviderButton } from "../components/provider-button";
import { useAppleSignIn } from "../hooks/use-apple-sign-in";
import { LegalLinks, SignUpTerms } from "../components/legal-links";

const FEATURES: { icon: LucideIcon; label: string }[] = [
  { icon: Plane, label: "Flights" },
  { icon: BedDouble, label: "Hotels" },
  { icon: Bell, label: "Price alerts" },
];

/** Ink pictogram on the sign colour: the sign-in screen is sign-coloured in both themes. */
function SignPict({ icon: Icon, small = false }: Readonly<{ icon: LucideIcon; small?: boolean }>) {
  return (
    <span className={small ? `${styles.pict} ${styles.pictSm}` : styles.pict} aria-hidden="true">
      <Icon size={20} strokeWidth={2.5} />
    </span>
  );
}

export default function HomePage() {
  const apple = useAppleSignIn();
  const [failed, setFailed] = useState(false);
  // A failed sign-in comes back here with ?error=google or ?error=apple.
  useEffect(() => {
    const { pathname, search } = globalThis.location;
    if (!new URLSearchParams(search).has("error")) return;
    setFailed(true);
    // A reload must not say it again.
    globalThis.history.replaceState(null, "", pathname);
  }, []);

  return (
    <main className={styles.main}>
      <div className={styles.grid}>
        <div className={styles.intro}>
          <div className={styles.brand}>
            <SignPict icon={Plane} />
            Vacation Price Tracker
          </div>
          <h1 className={styles.title}>Know when your trip gets cheaper.</h1>
          <p className={styles.lede}>
            Track the flights and hotel for a trip together, see how today&apos;s
            price compares with its own history, and get an email when it drops.
          </p>
          <ul className={styles.features}>
            {FEATURES.map(({ icon, label }) => (
              <li key={label}>
                <SignPict icon={icon} small />
                {label}
              </li>
            ))}
          </ul>
        </div>

        <section className={styles.card} aria-labelledby="signin-heading">
          <h2 id="signin-heading">Ready to get started?</h2>
          <p>Sign in to create your first trip and start tracking prices.</p>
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
          <p className={styles.note}>
            {apple ? "Google or Apple sign-in only." : "Google sign-in only."} We never store passwords.
          </p>
          {/* Google's app check reads this page: keep the full name, and say why we ask. */}
          <p className={styles.note}>
            Vacation Price Tracker uses Google sign-in to create your account and recognize you
            when you come back. It stores your email address, which price alerts go to, and
            Google&apos;s ID for you, but not your name or picture.
          </p>
          <SignUpTerms className={styles.note} />
        </section>
      </div>
      <footer className={styles.legal}>
        <LegalLinks />
      </footer>
    </main>
  );
}
