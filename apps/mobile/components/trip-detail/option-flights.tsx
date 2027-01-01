import React from 'react';
import { StyleSheet, View } from 'react-native';
import { type FlightSegment, itinerarySteps, type LegOption, layoverText, otherDay } from '@/lib/leg-board';
import { flightName, formatFlightTime } from '@/lib/trip-board';
import { T } from './text';

function end(airport: string | null | undefined, time: string | null | undefined, legDate: string): string {
  return [airport, time ? formatFlightTime(time) : null, otherDay(time, legDate)].filter(Boolean).join(' ');
}

function route(segment: FlightSegment, legDate: string): string {
  return [
    end(segment.departure_airport, segment.departure_time, legDate),
    end(segment.arrival_airport, segment.arrival_time, legDate),
  ]
    .filter(Boolean)
    .join(' → ');
}

/** A connection's flights, with the wait between them. */
export function OptionFlights({ option, legDate }: { option: LegOption; legDate: string }): React.JSX.Element {
  return (
    <View style={styles.list}>
      {itinerarySteps(option).map((step, index) =>
        step.kind === 'layover' ? (
          <T
            key={`wait-${index}`}
            size={14.7}
            line={1.45}
            weight={step.changeTo ? 700 : 500}
            c={step.changeTo ? 'hold' : 'muted'}
          >
            {step.changeTo ? `Change airports: ${layoverText(step)}` : layoverText(step)}
          </T>
        ) : (
          <View key={`flight-${index}`} accessible style={styles.flight}>
            <T size={14.7} line={1.45} weight={800}>
              {flightName(step.segment.flight_number ?? step.segment.carrier_code ?? '')}
            </T>
            <T size={14.7} line={1.45} style={styles.route}>
              {route(step.segment, legDate)}
            </T>
          </View>
        ),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 4, marginTop: 8 },
  flight: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12 },
  route: { flexShrink: 1 },
});
