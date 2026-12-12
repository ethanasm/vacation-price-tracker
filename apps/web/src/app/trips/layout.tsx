"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../../context/AuthContext";
import styles from "./page.module.css";

export default function DashboardLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { user, isLoading, logout } = useAuth();
  const router = useRouter();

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
  return <main className={styles.main}>{children}</main>;
}
