import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useTheme } from '@/lib/theme';
import { untrackedAlertNote, type AlertForm, type AlertType } from '@/lib/trip-form';
import { typedPrice } from '@/lib/typed-price';
import { AuroraCard } from './aurora-card';
import { FormField } from './form-field';
import { SegmentedControl, type SegmentedOption } from './segmented-control';
import { ToggleRow } from './toggle-row';

const TYPE_OPTIONS: SegmentedOption<AlertType>[] = [
  { value: 'trip_total', label: 'Total' },
  { value: 'flight_total', label: 'Flights' },
  { value: 'hotel_total', label: 'Hotel' },
];

/** The trip's price alert on the create and edit forms, as web's NotificationSection. */
export function PriceAlertCard({
  value,
  onChange,
  trackFlights,
  trackHotels,
  adjustmentReason,
  error,
  testIDPrefix,
}: {
  value: AlertForm;
  onChange: (next: AlertForm) => void;
  /** Which prices the trip tracks; an alert on the other side can't go off. */
  trackFlights: boolean;
  trackHotels: boolean;
  /** Why the alert works differently now a side is bought (API copy, shown verbatim). */
  adjustmentReason?: string | null;
  /** What is wrong with the price typed. */
  error?: string;
  testIDPrefix: string;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  // With a side bought, adjustmentReason already says why the alert is off.
  const note = adjustmentReason || untrackedAlertNote(value.type, trackFlights, trackHotels);
  return (
    <AuroraCard style={styles.card}>
      <Text style={[styles.title, { color: c.ink, fontFamily: tokens.font[800] }]}>Price alerts</Text>
      <ToggleRow
        title="Tell me when the price drops"
        value={value.enabled}
        onValueChange={(enabled) => onChange({ ...value, enabled })}
        testID={`${testIDPrefix}-alert-toggle`}
      />
      {value.enabled ? (
        <View style={styles.fields}>
          <Text style={[styles.label, { color: c.ink, fontFamily: tokens.font[700] }]}>Price to watch</Text>
          <SegmentedControl
            options={TYPE_OPTIONS}
            value={value.type}
            onChange={(type) => onChange({ ...value, type })}
            accessibilityLabel="Price to watch"
            testID={`${testIDPrefix}-alert-type`}
          />
          <View style={styles.price}>
            <FormField
              label="Alert me below $ (optional)"
              value={value.price}
              onChangeText={(text) => onChange({ ...value, price: typedPrice(text) })}
              placeholder="Any drop"
              keyboardType="decimal-pad"
              maxLength={10}
              error={error}
              testID={`${testIDPrefix}-alert-price`}
            />
          </View>
          <Text style={[styles.hint, { color: c.muted, fontFamily: tokens.font[500] }]}>
            Leave blank to hear about any drop.
          </Text>
          {note ? (
            <Text
              testID={adjustmentReason ? 'alert-adjustment-reason' : 'alert-untracked-note'}
              style={[styles.hint, styles.reason, { color: c.muted, fontFamily: tokens.font[600] }]}
            >
              {note}
            </Text>
          ) : null}
        </View>
      ) : null}
    </AuroraCard>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: 12 },
  title: { fontSize: 18, marginBottom: 6 },
  fields: { marginTop: 6 },
  label: { fontSize: 14, marginBottom: 6 },
  price: { marginTop: 14 },
  hint: { fontSize: 13, marginTop: -6 },
  reason: { marginTop: 8 },
});
