"use client";

import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Bell, BellOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  alertDraft,
  alertEditProblem,
  alertFieldLabel,
  alertGap,
  alertPrefs,
  alertSummary,
  parseAlertPrice,
  type AlertDraft,
  type AlertPrefs,
  type AlertPrices,
} from "@/lib/alert-line";
import type { TripDetail } from "@/lib/api";
import styles from "./alert-line.module.css";

/**
 * The trip's price alert under its total: what it waits for, how far the price
 * is from it, and an editor in place. `onSave` resolves to whether it saved.
 */
export function AlertLine({
  trip,
  prices,
  onSave,
}: Readonly<{
  trip: Pick<TripDetail, "alert" | "alert_adjustment" | "alert_blocked" | "notification_prefs" | "purchases">;
  prices: AlertPrices;
  onSave: (prefs: AlertPrefs) => Promise<boolean>;
}>) {
  const fieldId = useId();
  const errorId = useId();
  const [draft, setDraft] = useState<AlertDraft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const alert = trip.alert ?? null;
  const gap = alertGap(alert, prices);
  const reason = trip.alert_adjustment?.reason;
  const Icon = alert ? Bell : BellOff;

  // Closing the editor removes the focused control: give focus back to the button that opened it.
  const changeRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (draft === null && returnFocus.current) changeRef.current?.focus();
    returnFocus.current = draft !== null;
  }, [draft]);

  const close = () => {
    setDraft(null);
    setProblem(null);
  };
  const save = async (prefs: AlertPrefs) => {
    setSaving(true);
    const saved = await onSave(prefs);
    setSaving(false);
    if (saved) close();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    const price = parseAlertPrice(draft.price);
    if (price === null) setProblem(alertEditProblem(draft.price));
    else void save(alertPrefs(draft, { kind: "below", price }));
  };

  if (draft) {
    return (
      <form className={styles.editor} onSubmit={submit} data-testid="alert-editor" noValidate>
        <label htmlFor={fieldId} className={styles.label}>
          {alertFieldLabel(draft.type)}
        </label>
        <div className={styles.fieldRow}>
          <span className={styles.money}>
            <span aria-hidden="true">$</span>
            <Input
              id={fieldId}
              inputMode="decimal"
              autoComplete="off"
              // biome-ignore lint/a11y/noAutofocus: opened by the user's own press on Change
              autoFocus
              value={draft.price}
              aria-invalid={problem !== null}
              aria-describedby={problem ? errorId : undefined}
              onChange={(event) => {
                setDraft({ ...draft, price: event.target.value });
                setProblem(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") close();
              }}
            />
          </span>
          <Button type="submit" disabled={saving}>
            Save
          </Button>
        </div>
        {problem && (
          <p id={errorId} role="alert" className={styles.error}>
            {problem}
          </p>
        )}
        <div className={styles.choices}>
          <button
            type="button"
            className={styles.link}
            disabled={saving}
            onClick={() => void save(alertPrefs(draft, { kind: "any" }))}
          >
            Alert on any drop
          </button>
          {alert && (
            <button
              type="button"
              className={styles.link}
              disabled={saving}
              onClick={() => void save(alertPrefs(draft, { kind: "off" }))}
            >
              Turn off
            </button>
          )}
          <button type="button" className={styles.link} disabled={saving} onClick={close}>
            Cancel
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className={styles.line} data-testid="alert-line">
      <Icon className={styles.icon} aria-hidden="true" />
      <div className={styles.text}>
        <span className={styles.summary}>{alertSummary(alert)}</span>
        {gap && (
          <span className={gap.reached ? styles.reached : styles.gap} data-testid="alert-gap">
            {gap.text}
          </span>
        )}
        {reason && <span className={styles.gap}>{reason}</span>}
        {trip.alert_blocked && (
          <span className={styles.blocked} data-testid="alert-blocked">
            {trip.alert_blocked}
          </span>
        )}
      </div>
      <button ref={changeRef} type="button" className={styles.link} onClick={() => setDraft(alertDraft(trip))}>
        {alert ? "Change" : "Set an alert"}
        {alert && <span className="sr-only"> the price alert</span>}
      </button>
    </div>
  );
}
