import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FormField } from '@/components/aurora/form-field';
import { SelectField } from '@/components/aurora/select-field';
import { Action, Hint, useSpoken } from '@/components/compare/parts';
import { problemText } from '@/components/compare/use-comparison';
import { usePushRegistration } from '@/components/push-registration';
import { Note } from '@/components/trip-detail/sheets';
import { T } from '@/components/trip-detail/text';
import { type AlertDraft, alertDraft, alertPriceProblem, alertPrefs, parseAlertPrice } from '@/lib/alert-line';
import type { CurrentUser, TripSummary } from '@/lib/api/client';
import { useApiClient } from '@/lib/api/provider';
import { ensureNotificationPermissionAsync, hasNotificationPermissionAsync } from '@/lib/notifications';
import { tripDays } from '@/lib/trips-list';
import { Toggle } from './parts';

const RULES = [
  { value: 'any' as const, label: 'On any price drop' },
  { value: 'below' as const, label: 'Below my trip budget' },
  { value: 'off' as const, label: 'Turn alerts off' },
];
type Rule = (typeof RULES)[number]['value'];

/**
 * When a trip alerts, and how. The saved rule is read first: the list doesn't have all of it.
 * Push reads on only when one would show: the account allows it and so does this phone.
 */
export function AlertsForm({
  trip,
  onSaved,
}: {
  trip: TripSummary;
  /** With what to say about it. */
  onSaved: (words: string) => void;
}): React.JSX.Element {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const { registerDevice } = usePushRegistration();
  const saved = useQuery({ queryKey: ['alert', trip.id], queryFn: () => api.getTrip(trip.id), staleTime: 0, gcTime: 0 });
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.getMe() });
  const allowed = useQuery({ queryKey: ['push-permission'], queryFn: hasNotificationPermissionAsync });
  const [draft, setDraft] = React.useState<AlertDraft | null>(null);
  const [rule, setRule] = React.useState<Rule>('any');
  const [changed, setChanged] = React.useState<{ email?: boolean; push?: boolean }>({});
  const [problem, setProblem] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const read = saved.data?.trip;
  if (read && !draft) {
    setDraft(alertDraft(read));
    const below = Number(read.alert?.threshold_value ?? 0) > 0;
    setRule(!read.alert ? 'off' : below ? 'below' : 'any');
  }
  const error = saved.error ?? me.error;
  const wrong = problem ?? (error ? problemText(error) : null);
  useSpoken(wrong);

  const user = me.data;
  const had = {
    email: user?.email_notifications_enabled ?? false,
    push: user?.push_notifications_enabled === true && allowed.data === true,
  };
  const email = changed.email ?? had.email;
  const push = changed.push ?? had.push;
  const ready = draft !== null && user !== undefined && !allowed.isPending;

  const save = async () => {
    if (!draft || saving) return;
    const price = rule === 'below' ? parseAlertPrice(draft.price) : 0;
    if (price === null) {
      setProblem(alertPriceProblem(draft.price) ?? 'Enter a budget above $0.');
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      if (push && !had.push) {
        const granted = await ensureNotificationPermissionAsync();
        queryClient.setQueryData(['push-permission'], granted);
        if (!granted) {
          setProblem('Allow notifications for this app in your phone’s settings, or turn push off here.');
          setSaving(false);
          return;
        }
      }
      await api.updateTrip(trip.id, {
        notification_prefs: alertPrefs(draft, rule === 'below' ? { kind: 'below', price } : { kind: rule }),
      });
      let reached = true;
      if (email !== had.email || push !== had.push) {
        const next = await api.updatePreferences({
          email_notifications_enabled: email,
          push_notifications_enabled: push,
        });
        queryClient.setQueryData<CurrentUser>(['me'], (now) => now && { ...now, ...next });
        if (push && !had.push) reached = await registerDevice();
      }
      const words = rule === 'off' ? 'Alerts are off' : 'Alerts saved';
      onSaved(reached ? words : `${words}. This phone isn’t set up for push yet; the app tries again when you open it.`);
    } catch (failure) {
      setProblem(problemText(failure));
      setSaving(false);
    }
  };
  const side = draft?.type === 'flight_total' ? 'Flights' : draft?.type === 'hotel_total' ? 'Hotel' : 'Trip';
  return (
    <View testID="alerts-form">
      <T size={17} weight={700}>{`${trip.name} · ${tripDays(trip)}`}</T>
      <View style={styles.intro}>
        <Hint>Tracked prices exclude added costs.</Hint>
      </View>
      {!ready && !wrong ? <Note>Loading your alert…</Note> : null}
      {ready ? (
        <>
          <SelectField
            label="Notify me"
            value={rule}
            options={RULES}
            onChange={(next) => {
              setRule(next);
              setProblem(null);
            }}
            testID="alert-rule"
          />
          {rule === 'below' ? (
            <>
              <FormField
                label={`${side} budget · USD`}
                value={draft.price}
                keyboardType="decimal-pad"
                onChangeText={(price) => {
                  setDraft({ ...draft, price });
                  setProblem(null);
                }}
                testID="alert-budget"
              />
              <Note>
                {draft.paid > 0
                  ? 'What you paid already counts toward the trip’s budget.'
                  : 'We compare the tracked price with your budget.'}
              </Note>
            </>
          ) : null}
          <Toggle
            label="Email"
            hint="For all your trips"
            value={email}
            onChange={(on) => setChanged({ ...changed, email: on })}
            testID="alert-email"
          />
          <Toggle
            label="Push notifications"
            hint="For all your trips, on your phone"
            value={push}
            onChange={(on) => setChanged({ ...changed, push: on })}
            testID="alert-push"
          />
        </>
      ) : null}
      {wrong ? (
        <T size={15} weight={700} c="stop" accessibilityLiveRegion="polite" style={styles.wrong}>
          {wrong}
        </T>
      ) : null}
      {ready ? (
        <View style={styles.save}>
          <Action testID="save-alerts" label={saving ? 'Saving…' : 'Save alerts'} disabled={saving} onPress={() => void save()} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  intro: { marginBottom: 14 },
  wrong: { marginTop: 8 },
  save: { marginTop: 14 },
});
