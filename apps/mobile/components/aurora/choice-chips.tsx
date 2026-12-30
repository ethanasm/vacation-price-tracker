import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { useTheme } from '@/lib/theme';
import { Check } from '@/lib/icons';

/** Pick any number of short choices; a picked one is filled and checked. */
export function ChoiceChips({
  label,
  options,
  value,
  onChange,
  testID,
}: {
  label: string;
  options: string[];
  value: string[];
  onChange: (next: string[]) => void;
  /** Each choice is `${testID}-<choice in lower case>`. */
  testID?: string;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  // Something typed on web that isn't in the list still shows, so it can be turned off.
  const shown = [...options, ...value.filter((v) => !options.includes(v))];
  return (
    <View style={styles.wrap} testID={testID}>
      <Text style={[styles.label, { color: c.ink, fontFamily: tokens.font[700] }]}>{label}</Text>
      <View style={styles.row}>
        {shown.map((option) => {
          const picked = value.includes(option);
          return (
            <Pressable
              key={option}
              accessibilityRole="checkbox"
              accessibilityLabel={`${label}: ${option}`}
              accessibilityState={{ checked: picked }}
              testID={testID ? `${testID}-${option.toLowerCase()}` : undefined}
              onPress={() => onChange(picked ? value.filter((v) => v !== option) : [...value, option])}
              style={[
                styles.chip,
                {
                  borderColor: c.ink,
                  borderRadius: tokens.radius.control,
                  backgroundColor: picked ? c.primary : 'transparent',
                },
              ]}
            >
              {picked ? <Check color={c.onPrimary} size={15} strokeWidth={3} /> : null}
              <Text style={{ color: picked ? c.onPrimary : c.ink, fontFamily: tokens.font[700], fontSize: 14.5 }}>
                {option}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 14 },
  label: { fontSize: 14, marginBottom: 6 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, borderWidth: 2 },
});
