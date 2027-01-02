import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Bell, BellOff } from '@/lib/icons';
import { useTheme } from '@/lib/theme';
import { useLargeText } from '@/lib/layout/text-size';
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
} from '@/lib/alert-line';
import type { TripDetail } from '@/lib/api/client';
import { Button } from './button';
import { KeepAboveKeyboard } from '../keyboard-scroll';
import { FormField } from './form-field';

function TextLink({
  label,
  onPress,
  disabled = false,
  accessibilityLabel,
  testID,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
}): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={12}
      style={{ opacity: disabled ? 0.5 : 1 }}
    >
      <Text style={[styles.link, { color: tokens.color.ink, fontFamily: tokens.font[800] }]}>{label}</Text>
    </Pressable>
  );
}

/**
 * The trip's price alert under its total (web twin: components/trip/alert-line.tsx):
 * what it waits for, how far the price is from it, and an editor in place.
 * `onSave` resolves to whether it saved.
 */
export function AlertLine({
  trip,
  prices,
  onSave,
}: {
  trip: Pick<TripDetail, 'alert' | 'alert_adjustment' | 'alert_blocked' | 'notification_prefs' | 'purchases'>;
  prices: AlertPrices;
  onSave: (prefs: AlertPrefs) => Promise<boolean>;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const largeText = useLargeText();
  const c = tokens.color;
  const [draft, setDraft] = React.useState<AlertDraft | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const alert = trip.alert ?? null;
  const gap = alertGap(alert, prices);
  const reason = trip.alert_adjustment?.reason;
  const Icon = alert ? Bell : BellOff;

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

  if (draft) {
    const submit = () => {
      const price = parseAlertPrice(draft.price);
      if (price === null) setProblem(alertEditProblem(draft.price));
      else void save(alertPrefs(draft, { kind: 'below', price }));
    };
    return (
      <KeepAboveKeyboard testID="alert-editor" style={[styles.editor, { borderTopColor: c.line }]}>
        <FormField
          label={`${alertFieldLabel(draft.type)} ($)`}
          testID="alert-price"
          keyboardType="decimal-pad"
          value={draft.price}
          onChangeText={(price) => {
            setDraft({ ...draft, price });
            setProblem(null);
          }}
          error={problem}
          right={<Button label="Save" onPress={submit} loading={saving} testID="alert-save" />}
        />
        <View style={styles.choices}>
          <TextLink
            label="Alert on any drop"
            testID="alert-any-drop"
            disabled={saving}
            onPress={() => void save(alertPrefs(draft, { kind: 'any' }))}
          />
          {alert ? (
            <TextLink
              label="Turn off"
              testID="alert-off"
              disabled={saving}
              onPress={() => void save(alertPrefs(draft, { kind: 'off' }))}
            />
          ) : null}
          <TextLink label="Cancel" disabled={saving} onPress={close} />
        </View>
      </KeepAboveKeyboard>
    );
  }

  const change = (
    <TextLink
      label={alert ? 'Change' : 'Set an alert'}
      accessibilityLabel={alert ? 'Change the price alert' : 'Set a price alert'}
      testID="alert-change"
      onPress={() => setDraft(alertDraft(trip))}
    />
  );
  return (
    <View testID="alert-line" style={[styles.line, { borderTopColor: c.line }]}>
      <Icon size={18} color={c.ink} />
      <View style={styles.text}>
        <Text style={[styles.summary, { color: c.ink, fontFamily: tokens.font[700] }]}>{alertSummary(alert)}</Text>
        {gap ? (
          <Text
            testID="alert-gap"
            style={[styles.gap, { color: gap.reached ? c.go : c.muted, fontFamily: tokens.font[gap.reached ? 700 : 600] }]}
          >
            {gap.text}
          </Text>
        ) : null}
        {reason ? (
          <Text style={[styles.gap, { color: c.muted, fontFamily: tokens.font[600] }]}>{reason}</Text>
        ) : null}
        {trip.alert_blocked ? (
          <Text testID="alert-blocked" style={[styles.gap, { color: c.hold, fontFamily: tokens.font[700] }]}>
            {trip.alert_blocked}
          </Text>
        ) : null}
        {/* Beside large text the link would leave the words no room. */}
        {largeText ? change : null}
      </View>
      {largeText ? null : change}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 14, paddingTop: 12, borderTopWidth: 2 },
  text: { flex: 1, minWidth: 0, gap: 2 },
  summary: { fontSize: 15, lineHeight: 20 },
  gap: { fontSize: 14, lineHeight: 19 },
  link: { fontSize: 14, lineHeight: 20, textDecorationLine: 'underline' },
  editor: { gap: 12, marginTop: 14, paddingTop: 12, borderTopWidth: 2 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 22, rowGap: 12 },
});
