"use client";
import Image from "next/image";
import { BedDouble, Bell, Plane, type LucideIcon } from "lucide-react";
import styles from "./page.module.css";
import { Button } from "../components/ui/button";
import { LegalLinks } from "../components/legal-links";
import { redirectTo } from "../lib/navigation";

const apiBase =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") ?? "https://localhost:8000";
const googleStartUrl = `${apiBase}/v1/auth/google/start`;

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
  const handleSignIn = () => redirectTo(googleStartUrl);

  return (
    <main className={styles.main}>
      <div className={styles.grid}>
        <div className={styles.intro}>
          <div className={styles.brand}>
            <SignPict icon={Plane} />
            Price Tracker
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
          <Button variant="outline" className={styles.google} onClick={handleSignIn}>
            <Image src="/google-g.svg" alt="" width={18} height={18} unoptimized />
            Sign in with Google
          </Button>
          <p className={styles.note}>Google sign-in only. We never store passwords.</p>
        </section>
      </div>
      <footer className={styles.legal}>
        <LegalLinks />
      </footer>
    </main>
  );
}
