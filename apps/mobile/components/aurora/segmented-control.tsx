import React from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { useTheme } from '@/lib/theme';

export interface SegmentedOption<V extends string> {
  value: V;
  label: string;
}

/**
 * Wayfinding segmented control (wf.css `.seg.block`): a 2px ink outline split
 * by 2px ink dividers; the selected segment takes the `primary` fill with
 * `onPrimary` text. Each segment is at least 44 high.
 */
export function SegmentedControl<V extends string>({
  options,
  value,
  onChange,
  testID,
}: {
  options: SegmentedOption<V>[];
  value: V;
  onChange: (v: V) => void;
  testID?: string;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  return (
    <View
      testID={testID}
      style={[styles.track, { borderColor: c.ink, borderRadius: tokens.radius.control }]}
    >
      {options.map((opt, i) => {
        const active = opt.value === value;
        return (
          <Pressable
            key={opt.value}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(opt.value)}
            style={[
              styles.segment,
              i > 0 ? { borderLeftWidth: 2, borderLeftColor: c.ink } : null,
              { backgroundColor: active ? c.primary : 'transparent' },
            ]}
          >
            <Text style={{ color: active ? c.onPrimary : c.ink, fontFamily: tokens.font[700], fontSize: 14.5 }}>
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: 'row', borderWidth: 2, overflow: 'hidden' },
  segment: { flex: 1, minHeight: 44, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
});
