import React from 'react';
import { AccessibilityInfo, Platform, View, Text, StyleSheet } from 'react-native';
import { useTheme } from '@/lib/theme';
import { nightsLabel, openingStep, pickTripDate, type DateStep } from '@/lib/trip-form';
import { CalendarSheet } from './calendar-sheet';
import { DateButton } from './date-field';

const PROMPT: Record<DateStep, string> = {
  depart: 'Pick your departure',
  return: 'Pick your return',
};

/**
 * A round trip's two dates on one calendar, the mobile twin of web's
 * DateRangePicker. Either field opens it: pick the departure, it asks for the
 * return, and it closes when both are in.
 *
 * testIDs: the fields are `${testIDPrefix}-depart-input` and
 * `${testIDPrefix}-return-input`, and the open calendar carries the one it is
 * asking for (CalendarSheet's contract), so its ids change after the departure.
 */
export function DateRangeField({
  departDate,
  returnDate,
  onChange,
  minDate,
  maxDate,
  departError,
  returnError,
  departNote,
  returnNote,
  testIDPrefix,
}: {
  /** YYYY-MM-DD, or '' for none. */
  departDate: string;
  returnDate: string;
  onChange: (departDate: string, returnDate: string) => void;
  minDate: string;
  maxDate: string;
  departError?: string | null;
  returnError?: string | null;
  /** Shown under each field. */
  departNote?: React.ReactNode;
  returnNote?: React.ReactNode;
  testIDPrefix: string;
}): React.JSX.Element {
  const { tokens } = useTheme();
  // The date being picked; it stays set while the sheet slides away.
  const [step, setStep] = React.useState<DateStep>('depart');
  const [open, setOpen] = React.useState(false);
  const nights = nightsLabel(departDate, returnDate);

  function openAt(which: DateStep): void {
    setStep(openingStep(which, departDate));
    setOpen(true);
  }

  function pick(iso: string): void {
    const picked = pickTripDate(step, iso, departDate, returnDate, maxDate);
    onChange(picked.departDate, picked.returnDate);
    if (!picked.next) {
      setOpen(false);
      return;
    }
    setStep(picked.next);
    // Android speaks the prompt itself (its live region); VoiceOver has to be told.
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(PROMPT[picked.next]);
  }

  return (
    <View>
      <View style={styles.row}>
        <View style={styles.col}>
          <DateButton
            label="Depart"
            value={departDate}
            onPress={() => openAt('depart')}
            testID={`${testIDPrefix}-depart-input`}
            accessibilityLabel="Departure date"
            error={departError}
          />
          {departNote}
        </View>
        <View style={styles.col}>
          <DateButton
            label="Return"
            value={returnDate}
            onPress={() => openAt('return')}
            testID={`${testIDPrefix}-return-input`}
            accessibilityLabel="Return date"
            error={returnError}
          />
          {returnNote}
        </View>
      </View>
      {nights ? (
        <Text
          testID={`${testIDPrefix}-nights`}
          style={[styles.nights, { color: tokens.color.muted, fontFamily: tokens.font[500] }]}
        >
          {nights}
        </Text>
      ) : null}
      <CalendarSheet
        open={open}
        label="Trip dates"
        prompt={nights ? `${PROMPT[step]} · ${nights}` : PROMPT[step]}
        start={departDate}
        end={returnDate}
        onPick={pick}
        onClose={() => setOpen(false)}
        minDate={minDate}
        maxDate={maxDate}
        initialMonthDate={(step === 'return' && returnDate) || departDate}
        testID={`${testIDPrefix}-${step}-input`}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 10 },
  col: { flex: 1 },
  nights: { fontSize: 13.5, marginTop: -6, marginBottom: 14 },
});
