"use client";

import { useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Clock, RefreshCw } from "lucide-react";
import Link from "next/link";
import { Button } from "../../components/ui/button";
import { logClientEvent } from "../../lib/telemetry";
import { DevErrorDetails, StatusBand, StatusScreen } from "../../components/status-screen";

interface ErrorPageProps {
  error: Error & { digest?: string };
  reset: () => void;
}

/**
 * Check if an error is authentication-related
 */
function isAuthError(error: Error): boolean {
  const message = error.message.toLowerCase();
  const authKeywords = [
    "auth",
    "401",
    "unauthorized",
    "session expired",
    "sign in",
    "login",
    "authentication",
  ];
  return (
    error.name === "AuthError" ||
    error.name === "ChatAuthError" ||
    authKeywords.some((keyword) => message.includes(keyword))
  );
}

export default function TripsError({ error, reset }: ErrorPageProps) {
  const router = useRouter();
  const isAuth = useMemo(() => isAuthError(error), [error]);

  useEffect(() => {
    // Log to console in development, and relay to Axiom via the API.
    console.error("Trips route error:", error);
    logClientEvent("route.error", {
      message: error.message,
      level: "error",
      context: { type: error.name, code: error.digest },
    });
  }, [error]);

  // For auth errors, redirect to home page after a short delay
  useEffect(() => {
    if (isAuth) {
      const timer = setTimeout(() => {
        router.push("/");
      }, 3000);
      return () => clearTimeout(timer);
    }
  }, [isAuth, router]);

  if (isAuth) {
    return (
      <>
        <StatusBand />
        <StatusScreen
          icon={Clock}
          tone="mute"
          title="Session expired"
          text="Your session has expired. Please sign in again to continue. Redirecting to home page..."
          actions={
            <Button asChild>
              <Link href="/">Sign in</Link>
            </Button>
          }
        />
      </>
    );
  }

  return (
    <>
      <StatusBand />
      <StatusScreen
        icon={AlertTriangle}
        tone="stop"
        title="Something went wrong"
        text="We couldn't load your trips. This might be a temporary issue."
        actions={
          <>
            <Button onClick={reset}>
              <RefreshCw size={20} aria-hidden="true" />
              Try again
            </Button>
            <Button asChild variant="outline">
              <Link href="/">Go home</Link>
            </Button>
          </>
        }
      >
        {process.env.NODE_ENV === "development" && (
          <DevErrorDetails>{error.message}</DevErrorDetails>
        )}
      </StatusScreen>
    </>
  );
}
