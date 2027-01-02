"use client";

import { useEffect, useState } from "react";
import { api } from "../lib/api";

/** What this server has for someone who isn't signed in. All off until it answers. */
export function useSignInOptions(): { apple: boolean; journeysV2: boolean } {
  const [options, setOptions] = useState({ apple: false, journeysV2: false });
  useEffect(() => {
    let cancelled = false;
    api.auth.options().then(
      (answer) => {
        if (!cancelled) setOptions({ apple: answer.apple, journeysV2: answer.journeys_v2 === true });
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);
  return options;
}
