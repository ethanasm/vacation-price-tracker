import React from 'react';
import { View, Text, Switch, StyleSheet } from 'react-native';
import { MAX_TEXT_SCALE } from '@/lib/layout/text-size';
import { useTheme } from '@/lib/theme';

/**
 * Title + optional subtitle on the left, a Switch on the right; the row is at
 * least 44 high. The native Switch is kept (platform a11y + behaviour) and
 * drawn in Wayfinding colours (wf.css `.sw`): on is a `primary` track with an
 * `onPrimary` thumb, off a `line` track with an ink thumb.
 */
export function ToggleRow({
  title,
  subtitle,
  value,
  onValueChange,
  disabled,
  testID,
}: {
  title: string;
  subtitle?: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
  disabled?: boolean;
  testID?: string;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  return (
    <View style={styles.row} testID={testID}>
      <View style={styles.text}>
        <Text
          maxFontSizeMultiplier={MAX_TEXT_SCALE.row}
          style={{ color: c.ink, fontFamily: tokens.font[700], fontSize: 14.5 }}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text style={{ color: c.muted, fontFamily: tokens.font[500], fontSize: 13, marginTop: 2 }}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        trackColor={{ true: c.primary, false: c.line }}
        thumbColor={value ? c.onPrimary : c.ink}
        ios_backgroundColor={c.line}
        accessibilityLabel={title}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 },
  text: { flex: 1, paddingRight: 12 },
});
