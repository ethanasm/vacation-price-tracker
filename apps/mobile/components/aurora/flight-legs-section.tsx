/**
 * The Multi-city flight rows of the trip form (create and edit). Each flight
 * is From and To on one line with its date below, under a "Flight N" label;
 * rows after the first have a remove button while more than two remain, and
 * "Add flight" adds a row prefilled from the one above (lib/trip-form's
 * addLegRow), hidden at six. A row's error, and on edit the note that a
 * change clears the flight's pick, sit under the row.
 *
 * testID contract (Maestro), `<i>` 0-based: `<prefix>-leg-<i>-from`,
 * `<prefix>-leg-<i>-to`, `<prefix>-leg-<i>-date`, `<prefix>-remove-flight-<i>`,
 * `<prefix>-add-flight`, and `<prefix>-leg-<i>-error` for a row's error.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@/lib/theme';
import { ArrowRight, Plus, X } from '@/lib/icons';
import { canAddLeg, canRemoveLeg, type FlightLegRow } from '@/lib/trip-form';
import { AirportField } from './airport-field';
import { DateField } from './date-field';

export interface FlightLegsSectionProps {
  legs: FlightLegRow[];
  /** One message per row, or undefined. */
  errors?: (string | undefined)[];
  /** Per row: a change here clears the flight's saved pick (edit only). */
  pickNotes?: boolean[];
  minDate: string;
  maxDate: string;
  testIDPrefix: 'create-trip' | 'edit-trip';
  onChange: (index: number, leg: FlightLegRow) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
  /** Each row's offset in the section, for scroll-to-first-error. */
  onRowLayout?: (index: number, y: number) => void;
}

export function FlightLegsSection({
  legs,
  errors = [],
  pickNotes = [],
  minDate,
  maxDate,
  testIDPrefix,
  onChange,
  onAdd,
  onRemove,
  onRowLayout,
}: Readonly<FlightLegsSectionProps>): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;

  return (
    <View testID={`${testIDPrefix}-legs`}>
      {legs.map((leg, index) => {
        const id = `${testIDPrefix}-leg-${index}`;
        const above = index > 0 ? legs[index - 1] : null;
        // A later flight can't be picked before the one above it.
        const rowMin = above?.date && above.date > minDate ? above.date : minDate;
        const error = errors[index];
        const number = index + 1;
        return (
          <View
            // Rows are positional: the form keeps no ids for them.
            key={index}
            // Earlier rows paint over later ones so an airport list stays on top.
            style={[styles.row, { zIndex: (legs.length - index) * 2, elevation: (legs.length - index) * 2 }]}
            onLayout={(e) => onRowLayout?.(index, e.nativeEvent.layout.y)}
          >
            <View style={styles.head}>
              <Text style={[styles.flightLabel, { color: c.ink, fontFamily: tokens.font[800] }]}>{`Flight ${number}`}</Text>
              {canRemoveLeg(legs, index) ? (
                <Pressable
                  testID={`${testIDPrefix}-remove-flight-${index}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove flight ${number}`}
                  onPress={() => onRemove(index)}
                  hitSlop={10}
                  style={({ pressed }) => [styles.remove, { opacity: pressed ? 0.6 : 1 }]}
                >
                  <X size={20} color={c.muted} strokeWidth={2.5} />
                </Pressable>
              ) : null}
            </View>
            <View style={styles.airports}>
              <View style={styles.flex}>
                <AirportField
                  label="From"
                  value={leg.origin}
                  onChangeText={(origin) => onChange(index, { ...leg, origin })}
                  placeholder="Airport"
                  testID={`${id}-from`}
                  accessibilityLabel={`Flight ${number} from`}
                />
              </View>
              <View style={styles.arrow}>
                <ArrowRight size={16} strokeWidth={3} color={c.muted} />
              </View>
              <View style={styles.flex}>
                <AirportField
                  label="To"
                  value={leg.destination}
                  onChangeText={(destination) => onChange(index, { ...leg, destination })}
                  placeholder="Airport"
                  testID={`${id}-to`}
                  accessibilityLabel={`Flight ${number} to`}
                />
              </View>
            </View>
            <View style={styles.date}>
              <DateField
                label="Date"
                value={leg.date}
                onChange={(date) => onChange(index, { ...leg, date })}
                minDate={rowMin}
                maxDate={maxDate}
                initialMonthDate={leg.date || above?.date || undefined}
                placeholder="Select date"
                testID={`${id}-date`}
                accessibilityLabel={`Flight ${number} date`}
              />
            </View>
            {error ? (
              <Text
                testID={`${id}-error`}
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
                style={[styles.message, { color: c.stop, fontFamily: tokens.font[700] }]}
              >
                {error}
              </Text>
            ) : null}
            {pickNotes[index] ? (
              <Text style={[styles.message, { color: c.muted, fontFamily: tokens.font[600] }]}>
                Changing this flight clears your pick
              </Text>
            ) : null}
          </View>
        );
      })}
      {canAddLeg(legs) ? (
        <Pressable
          testID={`${testIDPrefix}-add-flight`}
          accessibilityRole="button"
          accessibilityLabel="Add flight"
          onPress={onAdd}
          hitSlop={6}
          style={({ pressed }) => [styles.add, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Plus size={18} color={c.ink} strokeWidth={2.75} />
          <Text style={[styles.addLabel, { color: c.ink, fontFamily: tokens.font[700] }]}>Add flight</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { marginBottom: 14 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 28, marginBottom: 6 },
  flightLabel: { fontSize: 15 },
  remove: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  // The airport lists open downward over the date field, so this line paints above it.
  airports: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, zIndex: 2, elevation: 2 },
  arrow: { paddingTop: 42 },
  date: { zIndex: 1, elevation: 1, marginTop: -4 },
  flex: { flex: 1 },
  message: { fontSize: 13.5, lineHeight: 18, marginTop: -6 },
  add: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', minHeight: 44, marginBottom: 8 },
  addLabel: { fontSize: 15 },
});
