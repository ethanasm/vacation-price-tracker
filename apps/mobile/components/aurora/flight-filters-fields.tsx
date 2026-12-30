import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useTheme } from '@/lib/theme';
import type { Cabin } from '@/lib/chat-trip-form';
import { FARE_SETTINGS } from '@/lib/fare-settings';
import type { FlightFilters, StopsMode } from '@/lib/trip-filters';
import { AirlineField } from './airline-field';
import { SegmentedControl, type SegmentedOption } from './segmented-control';
import { ToggleRow } from './toggle-row';

export interface FlightFilterForm extends FlightFilters {
  cabin: Cabin;
  stopsMode: StopsMode;
  /** An airline typed and not yet added. */
  airlineText: string;
}

const CABIN_OPTIONS: SegmentedOption<Cabin>[] = [
  { value: 'economy', label: 'Economy' },
  { value: 'premium_economy', label: 'Premium' },
  { value: 'business', label: 'Business' },
  { value: 'first', label: 'First' },
];

/** The body of Flight preferences on the create and edit forms, as web's FlightPrefsSection. */
export function FlightFiltersFields({
  value,
  onChange,
  airlineError,
  testIDPrefix,
}: {
  value: FlightFilterForm;
  onChange: (next: FlightFilterForm) => void;
  /** Set when saving found airline text that is no one airline. */
  airlineError?: string;
  testIDPrefix: string;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const label = [styles.label, { color: tokens.color.ink, fontFamily: tokens.font[700] }];
  const stops: SegmentedOption<StopsMode>[] = [
    { value: 'any', label: 'Any', testID: `${testIDPrefix}-stops-any` },
    { value: '1-stop', label: '1 or fewer', testID: `${testIDPrefix}-stops-1` },
    { value: 'nonstop', label: 'Nonstop', testID: `${testIDPrefix}-stops-nonstop` },
  ];
  return (
    <>
      <Text style={label}>Cabin</Text>
      <SegmentedControl
        options={CABIN_OPTIONS}
        value={value.cabin}
        onChange={(cabin) => onChange({ ...value, cabin })}
        accessibilityLabel="Cabin"
        testID={`${testIDPrefix}-cabin`}
      />
      <Text style={[label, styles.next]}>Stops</Text>
      <SegmentedControl
        options={stops}
        value={value.stopsMode}
        onChange={(stopsMode) => onChange({ ...value, stopsMode })}
        accessibilityLabel="Stops"
        testID={`${testIDPrefix}-stops`}
      />
      <View style={styles.next}>
        <AirlineField
          value={value.airlines}
          text={value.airlineText}
          error={airlineError}
          onChange={(airlines, airlineText) => onChange({ ...value, airlines, airlineText })}
          testID={`${testIDPrefix}-airlines`}
        />
      </View>
      <ToggleRow
        title={FARE_SETTINGS.basic.title}
        subtitle={FARE_SETTINGS.basic.hint}
        value={value.includeBasicFares}
        onValueChange={(includeBasicFares) => onChange({ ...value, includeBasicFares })}
        testID={`${testIDPrefix}-basic-fares`}
      />
      <ToggleRow
        title={FARE_SETTINGS.agencies.title}
        subtitle={FARE_SETTINGS.agencies.hint}
        value={value.includeAgencyFares}
        onValueChange={(includeAgencyFares) => onChange({ ...value, includeAgencyFares })}
        testID={`${testIDPrefix}-agency-fares`}
      />
    </>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 14, marginBottom: 6 },
  next: { marginTop: 14 },
});
