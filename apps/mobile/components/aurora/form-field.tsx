import React from 'react';
import { View, Text, TextInput, StyleSheet, type TextInputProps } from 'react-native';
import { useLargeText } from '@/lib/layout/text-size';
import { useTheme } from '@/lib/theme';
import { KeepAboveKeyboard } from '../keyboard-scroll';
import { useOnSign } from './sign-band';

/**
 * Labelled text input, Wayfinding field style (wf.css `.fld` / `.inp`) on both
 * platforms: a 700/14 label above a surface field with a 2px ink border,
 * control radius and 48 min height; an error turns the border `stop` and
 * renders the message below. `right` paints an optional adornment (e.g. the ⇄
 * swap button) beside the input. `testID` is forwarded to the inner TextInput
 * so screens can attach the canonical E2E ids, and `accessibilityLabel`
 * defaults to the field label.
 */
export function FormField({
  label,
  value,
  onChangeText,
  placeholder,
  right,
  testID,
  accessibilityLabel,
  keyboardType,
  autoCapitalize = 'none',
  autoCorrect = false,
  maxLength,
  error,
  onBlur,
  onSubmitEditing,
  returnKeyType,
  secureTextEntry,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  right?: React.ReactNode;
  testID?: string;
  accessibilityLabel?: string;
  keyboardType?: TextInputProps['keyboardType'];
  autoCapitalize?: TextInputProps['autoCapitalize'];
  autoCorrect?: boolean;
  maxLength?: number;
  /** Inline validation message; tints the field and renders below it. */
  error?: string | null;
  onBlur?: () => void;
  onSubmitEditing?: () => void;
  returnKeyType?: TextInputProps['returnKeyType'];
  /** Hides what is typed, for a password. */
  secureTextEntry?: boolean;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const largeText = useLargeText();
  // On the sign the card stays light in dark mode, so the field does too.
  const c = useOnSign()
    ? { ...tokens.color, ink: tokens.color.signInk, muted: tokens.color.signMuted, surface: tokens.color.paper }
    : tokens.color;
  return (
    <KeepAboveKeyboard style={styles.wrap}>
      <Text style={[styles.label, { color: c.ink, fontFamily: tokens.font[700] }]}>{label}</Text>
      <View style={right && largeText ? styles.stack : styles.row}>
        <TextInput
          testID={testID}
          accessibilityLabel={accessibilityLabel ?? label}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={c.muted}
          keyboardType={keyboardType}
          autoCapitalize={autoCapitalize}
          autoCorrect={autoCorrect}
          maxLength={maxLength}
          onBlur={onBlur}
          onSubmitEditing={onSubmitEditing}
          returnKeyType={returnKeyType}
          secureTextEntry={secureTextEntry}
          style={[
            styles.input,
            // Beside a button, large text would leave no room to type.
            right && largeText ? null : styles.fill,
            {
              backgroundColor: c.surface,
              borderColor: error ? c.stop : c.ink,
              borderRadius: tokens.radius.control,
              color: c.ink,
              fontFamily: tokens.font[500],
            },
          ]}
        />
        {right ? <View style={largeText ? null : styles.right}>{right}</View> : null}
      </View>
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
    </KeepAboveKeyboard>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 14 },
  label: { fontSize: 14, marginBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center' },
  stack: { gap: 8 },
  fill: { flex: 1 },
  input: { minWidth: 0, minHeight: 48, borderWidth: 2, paddingVertical: 10, paddingHorizontal: 12, fontSize: 15 },
  right: { marginLeft: 8 },
  error: { fontSize: 13.5, marginTop: 6 },
});
