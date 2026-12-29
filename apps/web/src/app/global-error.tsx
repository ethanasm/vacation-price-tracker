"use client";

import { useEffect } from "react";
import { RouteErrorScreen, type RouteErrorProps } from "../components/route-error-screen";
import { applySavedTheme } from "../context/ThemeContext";
import { body } from "./fonts";
import "./globals.css";

/**
 * Errors in the root layout itself. Next swaps the whole document for this one,
 * so it brings its own <html>, font, styles and theme.
 */
export default function GlobalError(props: Readonly<RouteErrorProps>) {
  useEffect(applySavedTheme, []);

  return (
    <html lang="en" className={body.variable} suppressHydrationWarning>
      <body>
        <title>Something went wrong · Vacation Price Tracker</title>
        <RouteErrorScreen {...props} />
      </body>
    </html>
  );
}
