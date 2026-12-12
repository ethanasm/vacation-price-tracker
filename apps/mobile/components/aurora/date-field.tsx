import React from 'react';
import { View, Text, Pressable, Modal, ScrollView, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { useTheme } from '@/lib/theme';
import {
  formatDisplayDate,
  isoDate,
  monthGrid,
  monthInRange,
  monthLabel,
  parseIsoDate,
  shiftMonth,
} from '@/lib/trip-form';
import { SHEET_ORIENTATIONS } from './sheet-orientations';

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/**
 * Labelled date field — the mobile twin of web's DatePicker (calendar
 * popover). The field itself looks like a FormField (Wayfinding field style)
 * but opens a bottom-sheet month calendar (scrim backdrop, sheet radius, 2px
 * ink border, 44-high day cells per wf.css `.cal`) instead of a keyboard; days
 * outside [minDate, maxDate] are disabled, so the picked value can only be a
 * valid in-range YYYY-MM-DD.
 *
 * testID contract (Maestro): the field is `testID`, the month steppers are
 * `${testID}-prev-month` / `${testID}-next-month`, and each day cell is
 * `${testID}-day-<n>` within the visible month.
 */
export function DateField({
  label,
  value,
  onChange,
  minDate,
  maxDate,
  initialMonthDate,
  placeholder = 'Select date',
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
  /** Inline validation message; tints the field and renders below it. */
  error?: string | null;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = React.useState(false);
  const [visible, setVisible] = React.useState(() => baseMonth(value, initialMonthDate, minDate));

  const c = tokens.color;

  function openSheet(): void {
    setVisible(baseMonth(value, initialMonthDate, minDate));
    setOpen(true);
  }

  function pick(day: number): void {
    onChange(isoDate(new Date(visible.year, visible.month, day)));
    setOpen(false);
  }

  const grid = monthGrid(visible.year, visible.month);
  const prev = shiftMonth(visible.year, visible.month, -1);
  const next = shiftMonth(visible.year, visible.month, 1);
  const prevEnabled = monthInRange(prev.year, prev.month, minDate, maxDate);
  const nextEnabled = monthInRange(next.year, next.month, minDate, maxDate);

  return (
    <View style={styles.wrap}>
      <Text style={[styles.label, { color: c.ink, fontFamily: tokens.font[700] }]}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityValue={value ? { text: formatDisplayDate(value) } : undefined}
        testID={testID}
        onPress={openSheet}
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

      <Modal visible={open} transparent animationType="slide" supportedOrientations={SHEET_ORIENTATIONS} onRequestClose={() => setOpen(false)}>
        <View style={styles.fill}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Close ${label} calendar`}
            style={[styles.backdrop, { backgroundColor: c.scrim }]}
            onPress={() => setOpen(false)}
            testID={testID ? `${testID}-backdrop` : undefined}
          />
          <View
            testID={testID ? `${testID}-calendar` : undefined}
            style={[
              styles.sheet,
              {
                backgroundColor: c.surface,
                borderColor: c.ink,
                borderTopLeftRadius: tokens.radius.sheet,
                borderTopRightRadius: tokens.radius.sheet,
                paddingBottom: Math.max(insets.bottom, 16),
              },
            ]}
          >
            <ScrollView bounces={false}>
            <View style={[styles.handle, { backgroundColor: c.soft }]} />
            <View style={styles.monthRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Previous month"
                testID={testID ? `${testID}-prev-month` : undefined}
                onPress={() => prevEnabled && setVisible(prev)}
                disabled={!prevEnabled}
                hitSlop={8}
                style={[
                  styles.monthNav,
                  { borderColor: c.ink, borderRadius: tokens.radius.control, opacity: prevEnabled ? 1 : 0.45 },
                ]}
              >
                <ChevronLeft color={c.ink} size={18} strokeWidth={2.5} />
              </Pressable>
              <Text
                style={{
                  color: c.ink,
                  fontFamily: tokens.font[tokens.type.sectionTitle.weight],
                  fontSize: tokens.type.sectionTitle.fontSize,
                }}
              >
                {monthLabel(visible.year, visible.month)}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Next month"
                testID={testID ? `${testID}-next-month` : undefined}
                onPress={() => nextEnabled && setVisible(next)}
                disabled={!nextEnabled}
                hitSlop={8}
                style={[
                  styles.monthNav,
                  { borderColor: c.ink, borderRadius: tokens.radius.control, opacity: nextEnabled ? 1 : 0.45 },
                ]}
              >
                <ChevronRight color={c.ink} size={18} strokeWidth={2.5} />
              </Pressable>
            </View>

            <View style={styles.grid}>
              {WEEKDAYS.map((d, i) => (
                <View key={`wd-${i}`} style={styles.cell}>
                  <Text style={{ color: c.muted, fontFamily: tokens.font[700], fontSize: 12.5 }}>
                    {d}
                  </Text>
                </View>
              ))}
              {grid.map((day, i) => {
                if (day === null) {
                  return <View key={`pad-${i}`} style={styles.cell} />;
                }
                const iso = isoDate(new Date(visible.year, visible.month, day));
                const enabled = iso >= minDate && iso <= maxDate;
                const selected = iso === value;
                return (
                  <View key={iso} style={styles.cell}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={formatDisplayDate(iso)}
                      accessibilityState={{ disabled: !enabled, selected }}
                      testID={testID ? `${testID}-day-${day}` : undefined}
                      onPress={() => enabled && pick(day)}
                      disabled={!enabled}
                      style={[
                        styles.day,
                        { borderRadius: tokens.radius.chip, opacity: enabled ? 1 : 0.5 },
                        selected ? { backgroundColor: c.primary } : null,
                      ]}
                    >
                      <Text
                        style={{
                          color: selected ? c.onPrimary : enabled ? c.ink : c.muted,
                          fontFamily: tokens.font[700],
                          fontSize: 15,
                        }}
                      >
                        {day}
                      </Text>
                    </Pressable>
                  </View>
                );
              })}
            </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function baseMonth(
  value: string,
  initialMonthDate: string | undefined,
  minDate: string,
): { year: number; month: number } {
  const seed = parseIsoDate(value) ?? parseIsoDate(initialMonthDate ?? '') ?? parseIsoDate(minDate) ?? new Date();
  return { year: seed.getFullYear(), month: seed.getMonth() };
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 14 },
  label: { fontSize: 14, marginBottom: 6 },
  field: { minHeight: 48, borderWidth: 2, paddingVertical: 10, paddingHorizontal: 12, justifyContent: 'center' },
  error: { fontSize: 13.5, marginTop: 6 },
  fill: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  // Overlay sheet (wf.css `.sheetp`): 2px ink border, no bottom edge.
  sheet: { maxHeight: '90%', borderWidth: 2, borderBottomWidth: 0, paddingHorizontal: 16, paddingTop: 10 },
  handle: { alignSelf: 'center', width: 44, height: 5, borderRadius: 3, marginBottom: 12 },
  monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  monthNav: { width: 44, height: 44, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: `${100 / 7}%`, alignItems: 'center', justifyContent: 'center', padding: 2 },
  day: { alignSelf: 'stretch', minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
