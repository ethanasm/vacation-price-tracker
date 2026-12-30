"use client";

import { useEffect, useState } from "react";
import { api } from "../lib/api";

/** Whether this server has Sign in with Apple set up. False until it answers. */
export function useAppleSignIn(): boolean {
  const [apple, setApple] = useState(false);
  useEffect(() => {
    let cancelled = false;
    api.auth.options().then(
      (options) => {
        if (!cancelled) setApple(options.apple);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);
  return apple;
}
