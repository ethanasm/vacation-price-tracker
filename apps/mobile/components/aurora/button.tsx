import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';
import { useTheme, type Tokens } from '@/lib/theme';
import { useOnSign } from './sign-band';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';

/**
 * Fill, border and text colour for a variant (wf.css `.btn`): primary is the
 * `primary` fill with `onPrimary` text, secondary a 2px ink outline, quiet a
 * borderless text button, danger a 2px stop outline. On the sign band the band
 * keeps its light colours in both schemes, so ink, primary and stop all become
 * `signInk` (wf.css's `.band { --ink; --pri-bg; --stop }` re-scoping) — a dark
 * scheme `primary` (sign) fill would vanish into the band otherwise.
 */
export function buttonColors(
  color: Tokens['color'],
  variant: ButtonVariant,
  onSign = false,
): { bg: string; border: string; fg: string } {
  const ink = onSign ? color.signInk : color.ink;
  switch (variant) {
    case 'primary':
      return onSign
        ? { bg: color.signInk, border: color.signInk, fg: color.sign }
        : { bg: color.primary, border: color.primary, fg: color.onPrimary };
    case 'quiet':
      return { bg: 'transparent', border: 'transparent', fg: ink };
    case 'danger': {
      const stop = onSign ? color.signInk : color.stop;
      return { bg: 'transparent', border: stop, fg: stop };
    }
    default:
      return { bg: 'transparent', border: ink, fg: ink };
  }
}

/**
 * Wayfinding button: 44 min height, control radius, 2px border, flat (no
 * gradient, no shadow). `loading` swaps the content for a spinner and blocks
 * presses; `disabled` dims it. `accessibilityLabel` defaults to the label.
 */
export function Button({
  label,
  onPress,
  variant = 'primary',
  icon: Icon,
  loading = false,
  disabled = false,
  testID,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  /** A Lucide icon, or a brand mark that ignores `color`. */
  icon?: React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;
  loading?: boolean;
  disabled?: boolean;
  testID?: string;
  accessibilityLabel?: string;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const onSign = useOnSign();
  const { bg, border, fg } = buttonColors(tokens.color, variant, onSign);
  const blocked = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: blocked, busy: loading }}
      testID={testID}
      onPress={onPress}
      disabled={blocked}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: bg,
          borderColor: border,
          borderRadius: tokens.radius.control,
          opacity: disabled ? 0.45 : pressed ? 0.7 : 1,
        },
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <>
          {Icon ? <Icon size={18} color={fg} strokeWidth={2.5} /> : null}
          <Text style={[styles.label, { color: fg, fontFamily: tokens.font[700] }]}>{label}</Text>
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderWidth: 2,
  },
  label: { fontSize: 15 },
});
