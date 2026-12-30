"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "../../context/AuthContext";
import { SubscribeScreen } from "../../components/billing/subscribe-screen";
import { ThankYou } from "../../components/billing/thank-you";
import styles from "./page.module.css";

/** Open without a subscription: managing and deleting the account, and the way back from paying. */
const NEVER_LOCKED = new Set(["/trips/settings", "/trips/subscribed"]);

export default function DashboardLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { user, isLoading, logout, lockedEarly } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  // Middleware redirects visitors with no live session, but it only inspects
  // the cookies — a refresh token the server has revoked (rotated elsewhere,
  // Redis lost the session) still looks valid to it. When auth then resolves
  // to signed-out here, clear the dead cookies and return to the landing page
  // instead of rendering a broken shell. The ?signedout=1 marker tells the
  // middleware not to redirect back to /trips if logout() failed to clear the
  // httpOnly cookies (API unreachable) — without it this would loop.
  useEffect(() => {
    if (isLoading || user) {
      return;
    }
    void logout()
      .catch(() => {
        // Best effort — the cookies may already be gone.
      })
      .finally(() => router.replace("/?signedout=1"));
  }, [isLoading, user, logout, router]);

  // Every page under /trips draws its own SignBand; the layout is just the frame.
  let content = children;
  if (!NEVER_LOCKED.has(pathname)) {
    if (user?.locked) content = <SubscribeScreen />;
    // The page's own request can hear about the lock first. Its error would only flash by.
    else if (!user && lockedEarly) content = null;
  }
  return (
    <main className={styles.main}>
      {content}
      <ThankYou />
    </main>
  );
}
