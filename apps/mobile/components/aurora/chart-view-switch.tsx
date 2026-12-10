import React from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { useTheme } from '@/lib/theme';
import type { ChartView } from '@/lib/aurora';

const LABELS: Record<ChartView, string> = {
  total: 'Total',
  flight: 'Flight',
  hotel: 'Hotel',
};

/**
 * Aurora pill switch for the price chart's Total | Flight | Hotel views: a
 * light-surface track with a white active segment in violet. A radio group,
 * like the web ChartViewSwitch.
 */
export function ChartViewSwitch({
  views,
  value,
  onChange,
}: {
  views: ChartView[];
  value: ChartView;
  onChange: (view: ChartView) => void;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel="Chart view"
      style={[styles.track, { backgroundColor: c.surface, borderRadius: tokens.radius.badge }]}
    >
      {views.map((view) => {
        const active = view === value;
        return (
          <Pressable
            key={view}
            accessibilityRole="radio"
            accessibilityState={{ checked: active }}
            accessibilityLabel={LABELS[view]}
            onPress={() => onChange(view)}
            style={[
              styles.segment,
              { borderRadius: tokens.radius.badge },
              active
                ? { backgroundColor: c.card, ...tokens.shadow.cardOnCanvas, shadowOpacity: 0.06, shadowRadius: 6 }
                : null,
            ]}
          >
            <Text
              style={{
                color: active ? c.primary : c.textMuted,
                fontFamily: tokens.font[active ? 700 : 600],
                fontSize: 12,
              }}
            >
              {LABELS[view]}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: 'row', padding: 3, alignSelf: 'flex-start' },
  segment: { paddingVertical: 5, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
});
