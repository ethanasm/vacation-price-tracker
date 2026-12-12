"use client";

import { Component, type ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "./ui/button";
import { logClientEvent } from "../lib/telemetry";
import { DevErrorDetails, StatusScreen } from "./status-screen";

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    // Log to console in development, and relay to Axiom via the API.
    console.error("ErrorBoundary caught an error:", error, errorInfo);
    logClientEvent("error_boundary.caught", {
      message: error.message,
      level: "error",
      context: { type: error.name },
    });
  }

  handleReset = (): void => {
    this.setState({ hasError: false, error: null });
  };

  render(): ReactNode {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <StatusScreen
          icon={AlertTriangle}
          tone="stop"
          fill="inline"
          headingLevel={2}
          title="Something went wrong"
          text="An unexpected error occurred. Please try refreshing the page or contact support if the problem persists."
          actions={
            <>
              <Button onClick={this.handleReset}>
                <RefreshCw size={20} aria-hidden="true" />
                Try again
              </Button>
              <Button variant="outline" onClick={() => window.location.reload()}>
                Refresh page
              </Button>
            </>
          }
        >
          {process.env.NODE_ENV === "development" && this.state.error && (
            <DevErrorDetails>
              {this.state.error.message}
              {"\n\n"}
              {this.state.error.stack}
            </DevErrorDetails>
          )}
        </StatusScreen>
      );
    }

    return this.props.children;
  }
}
