import React from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { useTheme } from '@/lib/theme';
import { MAX_TEXT_SCALE } from '@/lib/layout/text-size';

export interface SegmentedOption<V extends string> {
  value: V;
  label: string;
  /** Per-segment testID, for tests and Maestro. */
  testID?: string;
}

/**
 * Wayfinding segmented control (wf.css `.seg.block`): a 2px ink outline split
 * by 2px ink dividers; the selected segment takes the `primary` fill with
 * `onPrimary` text. Each segment is at least 44 high. It is a radio group:
 * the track is `radiogroup` (named by `accessibilityLabel`), each segment a
 * `radio` with `checked` state.
 */
export function SegmentedControl<V extends string>({
  options,
  value,
  onChange,
  testID,
  accessibilityLabel,
  disabled = false,
}: {
  options: SegmentedOption<V>[];
  value: V;
  onChange: (v: V) => void;
  testID?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  return (
    <View
      testID={testID}
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}
      style={[styles.track, { borderColor: c.ink, borderRadius: tokens.radius.control }]}
    >
      {options.map((opt, i) => {
        const active = opt.value === value;
        return (
          <Pressable
            key={opt.value}
            testID={opt.testID}
            accessibilityRole="radio"
            accessibilityLabel={opt.label}
            accessibilityState={{ checked: active, disabled }}
            disabled={disabled}
            onPress={() => {
              if (!active) onChange(opt.value);
            }}
            style={[
              styles.segment,
              i > 0 ? { borderLeftWidth: 2, borderLeftColor: c.ink } : null,
              { backgroundColor: active ? c.primary : 'transparent' },
            ]}
          >
            <Text
              maxFontSizeMultiplier={MAX_TEXT_SCALE.control}
              style={{ color: active ? c.onPrimary : c.ink, fontFamily: tokens.font[700], fontSize: 14.5, textAlign: 'center' }}
            >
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
  segment: { flex: 1, minHeight: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
});
