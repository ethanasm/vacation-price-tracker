"use client";

import { useEffect } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { logClientEvent } from "../lib/telemetry";
import { DevErrorDetails, StatusScreen } from "./status-screen";
import { Button } from "./ui/button";

export interface RouteErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

/** What the site-wide error pages show. Logs the error and offers a retry. */
export function RouteErrorScreen({ error, reset }: Readonly<RouteErrorProps>) {
  useEffect(() => {
    console.error("Page error:", error);
    logClientEvent("route.error", {
      message: error.message,
      level: "error",
      context: { type: error.name, code: error.digest },
    });
  }, [error]);

  return (
    <main>
      <StatusScreen
        icon={AlertTriangle}
        tone="stop"
        title="Something went wrong"
        text="This page couldn't load. Try again, or go back to the home page."
        actions={
          <>
            <Button onClick={reset}>
              <RefreshCw size={20} aria-hidden="true" />
              Try again
            </Button>
            <Button asChild variant="outline">
              {/* A full page load, so a broken app state is not carried along. */}
              <a href="/">Go home</a>
            </Button>
          </>
        }
      >
        {process.env.NODE_ENV === "development" && <DevErrorDetails>{error.message}</DevErrorDetails>}
      </StatusScreen>
    </main>
  );
}
