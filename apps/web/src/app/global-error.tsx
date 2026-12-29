"use client";

import { useEffect } from "react";
import { RouteErrorScreen, type RouteErrorProps } from "../components/route-error-screen";
import { applySavedTheme } from "../context/ThemeContext";
import "./globals.css";

/**
 * Errors in the root layout itself. Next swaps the whole document for this one,
 * so it brings its own <html>, styles and theme.
 */
export default function GlobalError(props: Readonly<RouteErrorProps>) {
  useEffect(applySavedTheme, []);

  return (
    <html lang="en">
      <body>
        <title>Something went wrong · Vacation Price Tracker</title>
        <RouteErrorScreen {...props} />
      </body>
    </html>
  );
}
