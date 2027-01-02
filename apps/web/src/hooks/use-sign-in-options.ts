"use client";

import { useEffect, useState } from "react";
import { api } from "../lib/api";

/** What this server has for someone who isn't signed in. */
export interface SignInOptions {
  apple: boolean;
  /** The redesigned page before signing in. */
  journeysV2: boolean;
}

/** An answer this late isn't worth a blank page. */
const WAIT_MS = 6_000;

/**
 * `asked` is the web server's answer, when it had one. Otherwise null until the browser has
 * its own. Without any answer it is the new page, as the old one would only flash by.
 */
export function useSignInOptions(asked: SignInOptions | null): SignInOptions | null {
  const [options, setOptions] = useState(asked);
  useEffect(() => {
    if (asked) return;
    let cancelled = false;
    const settle = () => {
      if (!cancelled) setOptions((now) => now ?? { apple: false, journeysV2: true });
    };
    const timer = setTimeout(settle, WAIT_MS);
    api.auth.options().then((answer) => {
      if (cancelled) return;
      // The page already on screen stays. Only Apple's button can still come.
      setOptions((now) => ({ apple: answer.apple, journeysV2: now?.journeysV2 ?? answer.journeys_v2 === true }));
    }, settle);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [asked]);
  return options;
}
