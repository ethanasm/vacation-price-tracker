"use client";
import { type CSSProperties, useEffect, useState } from "react";
import { ArrowDown, ArrowRight, Check, Clock, type LucideIcon } from "lucide-react";
import styles from "./page.module.css";
import { DeparturesBoard } from "../components/landing/departures-board";
import { ProviderButton } from "../components/provider-button";
import { PinpointsWelcome } from "../components/journeys/pinpoints-trip";
import { noteArrival } from "../lib/arrival";
import { noteRoute, useWaitingRoute } from "../lib/pinpoints-store";
import { type SignInOptions, useSignInOptions } from "../hooks/use-sign-in-options";
import { AccountDeleted, Welcome, WelcomeWait } from "../components/landing/welcome";
import { LegalLinks, SignUpTerms } from "../components/legal-links";

const FACTS: { icon: LucideIcon; title: string; text: string }[] = [
  {
    icon: Check,
    title: "Fares you can buy",
    text: "A flight price is what someone is charging for exactly those flights. Nothing is estimated.",
  },
  {
    icon: Clock,
    title: "Buy or wait, with a reason",
    text: "Today's price is compared with your trip's own history and what the route usually costs.",
  },
  {
    icon: ArrowDown,
    title: "You book it yourself",
    text: "We track prices and point you to who sells the trip. We don't take bookings or payments for it.",
  },
];

/** Two weeks of the example trip's total, as bar heights in percent. The last day is the drop. */
const BARS = [100, 95, 85, 87, 76, 71, 63, 67, 56, 59, 52, 54, 49, 27];

function BrandTile() {
  return <span className={styles.pict} aria-hidden="true" />;
}

function SignInButtons({ apple }: Readonly<{ apple: boolean }>) {
  return (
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
  );
}

function HowItWorks() {
  return (
    <section className={styles.how} aria-labelledby="how-heading">
      <div className={styles.wrap}>
        <h2 id="how-heading" className={styles.heading}>
          Set it up once, then leave it alone.
        </h2>
        <ol className={styles.steps}>
          <li>
            <div className={styles.pic} aria-hidden="true">
              <div className={styles.form}>
                <span className={styles.formRoute}>
                  SFO <ArrowRight size={22} strokeWidth={3} /> LIS
                </span>
                <span>May 26</span>
                <span>Jun 5</span>
                <span>2 adults</span>
              </div>
            </div>
            <h3>Add the trip</h3>
            <p>Airports, dates, travelers and a hotel city. Then pick the flights and hotel you like.</p>
          </li>
          <li>
            <div className={styles.pic} aria-hidden="true">
              <div className={styles.bars}>
                {BARS.map((height, i) => (
                  <span
                    key={i}
                    style={{ height: `${height}%`, "--day": i } as CSSProperties}
                  />
                ))}
              </div>
            </div>
            <h3>It checks every morning</h3>
            <p>Flights and hotel are priced together, so you see one total and how it has moved.</p>
          </li>
          <li>
            <div className={styles.pic} aria-hidden="true">
              <div className={styles.push}>
                <BrandTile />
                <span>
                  <strong>Lisbon dropped to $3,166</strong>
                  $34 below your alert
                </span>
              </div>
            </div>
            <h3>You hear when it drops</h3>
            <p>Set a price, or ask about any drop. The alert comes by email.</p>
          </li>
        </ol>
      </div>
    </section>
  );
}

export default function HomePage({
  options: asked = null,
  held = false,
}: Readonly<{
  options?: SignInOptions | null;
  /** The address says more than the server can read, so nothing is drawn before the effects have. */
  held?: boolean;
}>) {
  const options = useSignInOptions(asked);
  const apple = options?.apple === true;
  const journeysV2 = options?.journeysV2 === true;
  const [failed, setFailed] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const waiting = useWaitingRoute();
  const [holding, setHolding] = useState(held);
  useEffect(noteArrival, []);
  useEffect(() => setHolding(false), []);
  useEffect(() => {
    if (journeysV2) noteRoute();
  }, [journeysV2]);
  // A failed sign-in comes back here with ?error=google or ?error=apple.
  useEffect(() => {
    const { pathname, search } = globalThis.location;
    const query = new URLSearchParams(search);
    // Settings sends someone here after deleting their account.
    setDeleted(query.has("deleted"));
    if (!query.has("error")) return;
    setFailed(true);
    // A reload must not say it again.
    globalThis.history.replaceState(null, "", pathname);
  }, []);

  if (deleted) return <AccountDeleted onDone={() => setDeleted(false)} />;
  if (!options || holding) return <WelcomeWait />;
  if (journeysV2 && waiting) return <PinpointsWelcome waiting={waiting} apple={apple} failed={failed} />;
  if (journeysV2) return <Welcome apple={apple} failed={failed} />;
  return (
    <main className={styles.main} data-landing="">
      <div className={styles.wrap}>
        <header className={styles.header}>
          <div className={styles.brand}>
            <BrandTile />
            Vacation Price Tracker
          </div>
          <a href="#signin" className={styles.jump}>
            Sign in
          </a>
        </header>
        <div className={styles.hero}>
          <div className={styles.intro}>
            <h1 className={styles.title}>Know when your trip gets cheaper.</h1>
            <p className={styles.lede}>
              Track the flights and hotel for a trip together. Every morning the price is checked,
              and you hear when it drops.
            </p>
            {failed ? (
              <p role="alert" className={styles.failed}>
                The sign-in didn&apos;t work. Please try again.
              </p>
            ) : null}
            <SignInButtons apple={apple} />
            <SignUpTerms className={styles.note} />
          </div>
          <DeparturesBoard />
        </div>
      </div>

      <HowItWorks />

      <section className={styles.facts} aria-labelledby="facts-heading">
        <h2 id="facts-heading" className={styles.hidden}>
          What you can count on
        </h2>
        <ul className={styles.wrap}>
          {FACTS.map(({ icon: Icon, title, text }) => (
            <li key={title}>
              <Icon size={32} strokeWidth={2.5} aria-hidden="true" />
              <h3>{title}</h3>
              <p>{text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section id="signin" className={styles.wrap} aria-labelledby="signin-heading">
        <div className={styles.closing}>
          <h2 id="signin-heading" className={styles.closingTitle}>
            Put your next trip on watch.
          </h2>
          <div className={styles.signIn}>
            <SignInButtons apple={apple} />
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
          </div>
        </div>
        <footer className={styles.legal}>
          <LegalLinks />
        </footer>
      </section>
    </main>
  );
}
