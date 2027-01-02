"use client";

import { useCallback, useEffect } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "../../context/AuthContext";
import { useFeatures } from "../../context/FeaturesContext";
import { usePageRestored } from "../../hooks/use-page-restored";
import { noteArrival } from "../../lib/arrival";
import { leaveApp } from "../../lib/navigation";
import { claimRoute, noteRoute, useWaitingRoute } from "../../lib/pinpoints-store";
import { SubscribeScreen } from "../../components/billing/subscribe-screen";
import { PageWait } from "../../components/trip-detail/page-wait";
import { PlanPage } from "../../components/journeys/plan-page";
import { ThankYou } from "../../components/billing/thank-you";
import styles from "./page.module.css";

/** Open without a subscription: managing and deleting the account, and the way back from paying. */
const NEVER_LOCKED = new Set(["/trips/settings", "/trips/subscribed"]);

export default function DashboardLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { user, signedOut, logout, lockedEarly } = useAuth();
  const { journeysV2, ready } = useFeatures();
  const pathname = usePathname();
  // Before the plan is read, so no offer shows first.
  useEffect(noteArrival, []);
  // Here too: an account with no plan doesn't get the New trip page, and its route waits.
  useEffect(() => {
    if (journeysV2 && pathname === "/trips/new") noteRoute();
  }, [journeysV2, pathname]);
  // With or without a plan, so changing accounts never hands one's route to the next.
  const route = useWaitingRoute();
  const userId = user?.id;
  useEffect(() => {
    if (route && userId) claimRoute(userId);
  }, [route, userId]);

  // Middleware redirects visitors with no live session, but it only inspects
  // the cookies — a refresh token the server has revoked (rotated elsewhere,
  // Redis lost the session) still looks valid to it. When auth then resolves
  // to signed-out here, clear the dead cookies and return to the landing page
  // instead of rendering a broken shell. The ?signedout=1 marker tells the
  // middleware not to redirect back to /trips if logout() failed to clear the
  // httpOnly cookies (API unreachable) — without it this would loop.
  useEffect(() => {
    if (signedOut !== "refused") return;
    void logout()
      .catch(() => {
        // Best effort — the cookies may already be gone.
      })
      .finally(() => leaveApp("/?signedout=1"));
  }, [signedOut, logout]);

  // Signed out on purpose, here or in another tab. A full page load drops everything the
  // app still holds. Not another logout(): someone else may have signed in since.
  const leave = useCallback(() => {
    if (signedOut === "here" || signedOut === "elsewhere") leaveApp();
  }, [signedOut]);
  useEffect(leave, [leave]);
  // Back can restore this page as it was left, which is blank.
  usePageRestored(leave);

  // Every page under /trips draws its own SignBand; the layout is just the frame.
  let content = children;
  if (signedOut) content = null;
  else if (!NEVER_LOCKED.has(pathname)) {
    const offer = journeysV2 ? <PlanPage /> : <SubscribeScreen />;
    if (user?.locked) content = ready ? offer : <PageWait locked />;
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
