import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { useTheme } from '@/lib/theme';
import { formatDisplayDate } from '@/lib/trip-form';
import { CalendarSheet } from './calendar-sheet';

/** The labelled button that shows a date and opens a calendar; drawn like a FormField. */
export function DateButton({
  label,
  value,
  onPress,
  placeholder = 'Select date',
  testID,
  accessibilityLabel,
  error,
}: {
  label: string;
  /** YYYY-MM-DD, or '' for none. */
  value: string;
  onPress: () => void;
  placeholder?: string;
  testID?: string;
  accessibilityLabel?: string;
  /** Inline validation message; tints the field and renders below it. */
  error?: string | null;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  return (
    <View style={styles.wrap}>
      <Text style={[styles.label, { color: c.ink, fontFamily: tokens.font[700] }]}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityValue={value ? { text: formatDisplayDate(value) } : undefined}
        testID={testID}
        onPress={onPress}
        style={[
          styles.field,
          {
            backgroundColor: c.surface,
            borderColor: error ? c.stop : c.ink,
            borderRadius: tokens.radius.control,
          },
        ]}
      >
        <Text style={{ color: value ? c.ink : c.muted, fontFamily: tokens.font[500], fontSize: 15 }}>
          {value ? formatDisplayDate(value) : placeholder}
        </Text>
      </Pressable>
      {error ? (
        <Text
          testID={testID ? `${testID}-error` : undefined}
          // Announced once when it appears (iOS: alert role, Android: live region).
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={[styles.error, { color: c.stop, fontFamily: tokens.font[700] }]}
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * One date: the mobile twin of web's DatePicker. The field opens CalendarSheet
 * (its testID contract applies, with this field's `testID`) and a tapped day
 * closes it. A round trip's two dates use DateRangeField instead.
 */
export function DateField({
  label,
  value,
  onChange,
  minDate,
  maxDate,
  initialMonthDate,
  placeholder,
  testID,
  accessibilityLabel,
  error,
}: {
  label: string;
  /** Selected date as YYYY-MM-DD, or '' for none. */
  value: string;
  onChange: (iso: string) => void;
  /** Earliest selectable date (YYYY-MM-DD, inclusive). */
  minDate: string;
  /** Latest selectable date (YYYY-MM-DD, inclusive). */
  maxDate: string;
  /** Month shown when opening without a value (e.g. the depart month). */
  initialMonthDate?: string;
  placeholder?: string;
  testID?: string;
  accessibilityLabel?: string;
  error?: string | null;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <DateButton
        label={label}
        value={value}
        onPress={() => setOpen(true)}
        placeholder={placeholder}
        testID={testID}
        accessibilityLabel={accessibilityLabel}
        error={error}
      />
      <CalendarSheet
        open={open}
        label={label}
        start={value}
        onPick={(iso) => {
          onChange(iso);
          setOpen(false);
        }}
        onClose={() => setOpen(false)}
        minDate={minDate}
        maxDate={maxDate}
        initialMonthDate={value || initialMonthDate}
        testID={testID}
      />
    </>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 14 },
  label: { fontSize: 14, marginBottom: 6 },
  field: { minHeight: 48, borderWidth: 2, paddingVertical: 10, paddingHorizontal: 12, justifyContent: 'center' },
  error: { fontSize: 13.5, marginTop: 6 },
});
