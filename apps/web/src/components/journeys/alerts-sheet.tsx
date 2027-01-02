"use client";

import { type FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import compare from "@/components/compare/compare.module.css";
import { Choice, Field } from "@/components/compare/search-sheet";
import { problemText } from "@/components/compare/use-comparison";
import { Sheet } from "@/components/trip-detail/sheets";
import { useAuth } from "@/context/AuthContext";
import {
  type AlertDraft,
  alertDraft,
  alertPriceProblem, alertPrefs,
  parseAlertPrice,
} from "@/lib/alert-line";
import { api, type TripResponse } from "@/lib/api";
import { tripDays } from "@/lib/trips-list";
import { Toggle } from "./new-trip-page";

const RULES = [
  ["any", "On any price drop"],
  ["below", "Below my trip budget"],
  ["off", "Turn alerts off"],
] as const;
type Rule = (typeof RULES)[number][0];

/** When a trip alerts, and how. The saved rule is read first: the list doesn't have all of it. */
export function AlertsSheet({
  trip,
  opener,
  onSaved,
  onClose,
}: Readonly<{
  trip: TripResponse;
  opener: string;
  onSaved: () => void;
  onClose: () => void;
}>) {
  const { user, refreshUser } = useAuth();
  const [draft, setDraft] = useState<AlertDraft | null>(null);
  const [rule, setRule] = useState<Rule>("any");
  const [email, setEmail] = useState(user?.email_notifications_enabled ?? true);
  const [push, setPush] = useState(user?.push_notifications_enabled ?? true);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let open = true;
    api.trips.getDetails(trip.id).then(
      ({ data }) => {
        if (!open) return;
        const next = alertDraft(data.trip);
        setDraft(next);
        const below = Number(data.trip.alert?.threshold_value ?? 0) > 0;
        setRule(!data.trip.alert ? "off" : below ? "below" : "any");
      },
      (error) => open && setProblem(problemText(error)),
    );
    return () => {
      open = false;
    };
  }, [trip.id]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || saving) return;
    const price = rule === "below" ? parseAlertPrice(draft.price) : 0;
    if (price === null) {
      setProblem(alertPriceProblem(draft.price) ?? "Enter a budget above $0.");
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      await api.trips.update(trip.id, {
        notification_prefs: alertPrefs(
          draft,
          rule === "below" ? { kind: "below", price } : { kind: rule },
        ),
      });
      const changed =
        email !== user?.email_notifications_enabled ||
        push !== user?.push_notifications_enabled;
      if (changed) {
        await api.users.setNotifications({ email, push });
        await refreshUser();
      }
      toast.success(rule === "off" ? "Alerts are off" : "Alerts saved");
      onSaved();
    } catch (error) {
      setProblem(problemText(error));
      setSaving(false);
    }
  };
  const side =
    draft?.type === "flight_total"
      ? "Flights"
      : draft?.type === "hotel_total"
        ? "Hotel"
        : null;
  return (
    <Sheet title="Price alerts" opener={opener} onClose={onClose}>
      <div className={compare.intro}>
        <strong>
          {trip.name} · {tripDays(trip)}
        </strong>
        <small>Tracked prices exclude added costs.</small>
      </div>
      {!draft && !problem && <p>Loading your alert…</p>}
      <form onSubmit={save} noValidate>
        {draft && (
          <>
            <Choice
              label="Notify me"
              value={rule}
              options={RULES}
              onChange={(next) => {
                setRule(next as Rule);
                setProblem(null);
              }}
            />
            {rule === "below" && (
              <>
                <Field
                  label={side ? `${side} budget · USD` : "Trip budget · USD"}
                >
                  {(id) => (
                    <input
                      id={id}
                      inputMode="decimal"
                      autoComplete="off"
                      value={draft.price}
                      onChange={(event) => {
                        setDraft({ ...draft, price: event.target.value });
                        setProblem(null);
                      }}
                    />
                  )}
                </Field>
                <p>
                  {draft.paid > 0
                    ? "What you paid already counts toward the trip's budget."
                    : "We compare the tracked price with your budget."}
                </p>
              </>
            )}
            <Toggle
              label="Email"
              hint="For all your trips"
              checked={email}
              onChange={setEmail}
            />
            <Toggle
              label="Push notifications"
              hint="For all your trips, on your phone"
              checked={push}
              onChange={setPush}
            />
          </>
        )}
        {problem && (
          <p className={compare.refused} role="alert">
            {problem}
          </p>
        )}
        {draft && (
          <button
            type="submit"
            className={`${compare.yellow} ${compare.fill}`}
            aria-disabled={saving || undefined}
          >
            {saving ? "Saving…" : "Save alerts"}
          </button>
        )}
      </form>
    </Sheet>
  );
}
