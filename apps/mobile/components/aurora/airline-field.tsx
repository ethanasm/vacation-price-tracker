import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { useTheme } from '@/lib/theme';
import { AIRLINE_NOT_FOUND, airlineCode, searchAirlines } from '@/lib/airlines';
import { airlineName } from '@/lib/aurora';
import { X } from '@/lib/icons';
import { KeepAboveKeyboard } from '../keyboard-scroll';
import { FormField } from './form-field';

/**
 * Airlines picked by name. Matches list under the field in normal flow, as in
 * AirportField, so they stay in the accessibility tree on Android. Text left in
 * the field counts too: Done or leaving the field adds an airline it can only be, as on web.
 */
export function AirlineField({
  value,
  text,
  onChange,
  error,
  testID,
}: {
  /** Two-letter codes. */
  value: string[];
  /** What is typed and not yet added. The form holds it, so saving can add it (withTypedAirline). */
  text: string;
  onChange: (codes: string[], text: string) => void;
  error?: string;
  testID: string;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const [failed, setFailed] = React.useState(false);
  const blurTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
  }, []);

  const found = searchAirlines(text, value);

  function add(code: string): void {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    onChange(value.includes(code) ? value : [...value, code], '');
    setFailed(false);
  }

  function commit(): void {
    if (!text.trim()) return;
    const code = airlineCode(text);
    if (code) add(code);
    else setFailed(true);
  }

  return (
    <KeepAboveKeyboard>
      <FormField
        label="Airlines"
        value={text}
        onChangeText={(next) => { onChange(value, next); setFailed(false); }}
        // A tap on a match lands before the field commits what was typed.
        onBlur={() => { blurTimer.current = setTimeout(commit, 200); }}
        onSubmitEditing={commit}
        returnKeyType="done"
        placeholder={value.length > 0 ? 'Add another' : 'Any airline'}
        autoCapitalize="words"
        error={failed ? AIRLINE_NOT_FOUND : error}
        testID={testID}
      />
      {found.length > 0 ? (
        <View
          testID={`${testID}-suggestions`}
          style={[styles.list, { backgroundColor: c.surface, borderColor: c.ink, borderRadius: tokens.radius.control }]}
        >
          {found.map((airline, index) => (
            <Pressable
              key={airline.code}
              accessibilityRole="button"
              accessibilityLabel={`Add ${airline.name}`}
              testID={`${testID}-option-${airline.code}`}
              onPress={() => add(airline.code)}
              style={({ pressed }) => [
                styles.option,
                index > 0 ? { borderTopWidth: 2, borderTopColor: c.bg } : null,
                { backgroundColor: pressed ? c.soft : 'transparent' },
              ]}
            >
              <Text style={{ flex: 1, color: c.ink, fontFamily: tokens.font[700], fontSize: 15 }}>{airline.name}</Text>
              <Text style={{ color: c.muted, fontFamily: tokens.font[600], fontSize: 13.5 }}>{airline.code}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {value.length > 0 ? (
        <View style={styles.picked}>
          {value.map((code) => (
            <Pressable
              key={code}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${airlineName(code)}`}
              testID={`${testID}-remove-${code}`}
              onPress={() => onChange(value.filter((v) => v !== code), text)}
              style={[styles.chip, { backgroundColor: c.soft, borderRadius: tokens.radius.control }]}
            >
              <Text style={{ color: c.ink, fontFamily: tokens.font[700], fontSize: 14.5 }}>{airlineName(code)}</Text>
              <X color={c.ink} size={15} strokeWidth={2.5} />
            </Pressable>
          ))}
        </View>
      ) : null}
      <Text style={[styles.hint, { color: c.muted, fontFamily: tokens.font[500] }]}>
        Leave blank for any airline. With airlines here, only flights on them are priced.
      </Text>
    </KeepAboveKeyboard>
  );
}

const styles = StyleSheet.create({
  list: { marginTop: -8, marginBottom: 14, borderWidth: 2, overflow: 'hidden' },
  option: { minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12 },
  picked: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: -4, marginBottom: 12 },
  chip: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
  hint: { fontSize: 13, marginTop: -4, marginBottom: 8 },
});
