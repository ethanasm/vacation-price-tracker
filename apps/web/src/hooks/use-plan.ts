"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import type { Plan } from "../lib/plan";

/** The signed-in person's plan. Null until it answers; `failed` when it doesn't. */
export function usePlan(): { plan: Plan | null; failed: boolean; reload: () => void } {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [failed, setFailed] = useState(false);
  const [asked, setAsked] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    api.billing.plan().then(
      (answer) => {
        if (!cancelled) setPlan(answer);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [asked]);

  const reload = useCallback(() => setAsked((count) => count + 1), []);
  return { plan, failed, reload };
}
