import React from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { useTheme } from '@/lib/theme';
import { MAX_TEXT_SCALE } from '@/lib/layout/text-size';
import type { ChartView } from '@/lib/aurora';

const LABELS: Record<ChartView, string> = {
  total: 'Total',
  flight: 'Flight',
  hotel: 'Hotel',
};

/**
 * The price chart's Total | Flight | Hotel switch (wf.css `.seg`): a 2px ink
 * outline with ink dividers, 44 high segments, the pressed one in the primary
 * fill. A group of toggle buttons, like the web ChartViewSwitch.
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
      accessibilityLabel="Chart view"
      style={[styles.track, { borderColor: c.ink, borderRadius: tokens.radius.control }]}
    >
      {views.map((view, i) => {
        const active = view === value;
        return (
          <Pressable
            key={view}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={LABELS[view]}
            onPress={() => onChange(view)}
            style={[
              styles.segment,
              i > 0 ? { borderLeftWidth: 2, borderLeftColor: c.ink } : null,
              active ? { backgroundColor: c.primary } : null,
            ]}
          >
            <Text
              maxFontSizeMultiplier={MAX_TEXT_SCALE.control}
              style={[styles.label, { color: active ? c.onPrimary : c.ink, fontFamily: tokens.font[700] }]}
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
  track: { flexDirection: 'row', borderWidth: 2, overflow: 'hidden', alignSelf: 'flex-start' },
  segment: { minHeight: 40, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 14.5 },
});
