import React from 'react';
import { AccessibilityInfo, Platform, Pressable, StyleSheet, View } from 'react-native';
import { T, type TProps } from '@/components/trip-detail/text';
import type { LucideIcon } from '@/lib/icons';
import { useTheme } from '@/lib/theme';

type ButtonRef = React.Ref<React.ComponentRef<typeof View>>;

/** Reads `words` out on iOS when they change. Android has live regions, which iOS ignores. */
export function useSpoken(words: string | null): void {
  React.useEffect(() => {
    if (words && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(words);
  }, [words]);
}

/** The yellow button, or the outlined one. */
export function Action({
  label,
  onPress,
  quiet = false,
  disabled = false,
  icon: Icon,
  leading: Leading,
  testID,
  ref,
}: {
  label: string;
  onPress: () => void;
  quiet?: boolean;
  disabled?: boolean;
  icon?: LucideIcon;
  /** An icon before the words. */
  leading?: LucideIcon;
  testID?: string;
  ref?: ButtonRef;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <Pressable
      ref={ref}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        quiet ? { borderWidth: 1, borderColor: c.soft } : { backgroundColor: c.sign },
        { opacity: disabled ? 0.6 : pressed ? 0.8 : 1 },
      ]}
    >
      {Leading ? <Leading size={19} color={quiet ? c.blue : c.signInk} /> : null}
      <T size={16} weight={700} c={quiet ? 'blue' : 'signInk'} style={styles.label}>
        {label}
      </T>
      {Icon ? <Icon size={17} color={c.signInk} /> : null}
    </Pressable>
  );
}

/** A press in words, at least 44 points high. */
export function TextLink({
  label,
  spoken = label,
  onPress,
  c = 'blue',
  size = 14.6,
  before: Before,
  after: After,
  boxed = false,
  role = 'button',
  testID,
  ref,
}: {
  label: string;
  /** For a screen reader, when the label alone doesn't say what it is for. */
  spoken?: string;
  onPress: () => void;
  c?: TProps['c'] & string;
  size?: number;
  before?: LucideIcon;
  after?: LucideIcon;
  /** With a thin outline. */
  boxed?: boolean;
  /** `link` for one that leaves the app. */
  role?: 'button' | 'link';
  testID?: string;
  ref?: ButtonRef;
}): React.JSX.Element {
  const colors = useTheme().tokens.color;
  const color = colors[c];
  return (
    <Pressable
      ref={ref}
      testID={testID}
      accessibilityRole={role}
      accessibilityLabel={spoken}
      onPress={onPress}
      style={({ pressed }) => [styles.link, boxed ? [styles.boxed, { borderColor: colors.soft }] : null, { opacity: pressed ? 0.6 : 1 }]}
    >
      {Before ? <Before size={17} color={color} /> : null}
      <T size={size} weight={700} c={c} style={styles.shrink}>
        {label}
      </T>
      {After ? <After size={17} color={color} /> : null}
    </Pressable>
  );
}

/** A section's name with its yellow tile, and what stands at the other end. */
export function Head({
  icon: Icon,
  children,
  size,
  tile = 28,
  right,
  live,
}: {
  icon: LucideIcon;
  children: string;
  size: number;
  tile?: number;
  /** Android reads it out when it changes. */
  live?: boolean;
  right?: React.ReactNode;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <View style={styles.spread}>
      <View style={[styles.inline, styles.shrink]}>
        <View style={[styles.tile, { width: tile, height: tile, backgroundColor: c.sign }]}>
          <Icon size={18} color={c.signInk} />
        </View>
        <T
          size={size}
          weight={800}
          tracking={-0.02}
          accessibilityRole="header"
          accessibilityLiveRegion={live ? 'polite' : undefined}
          style={styles.shrink}
        >
          {children}
        </T>
      </View>
      {right}
    </View>
  );
}

/** Small grey text. */
export function Hint({ children, size = 14 }: { children: React.ReactNode; size?: number }): React.JSX.Element {
  return (
    <T size={size} c="muted" line={1.45}>
      {children}
    </T>
  );
}

const styles = StyleSheet.create({
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    minHeight: 48,
    paddingVertical: 10,
    paddingHorizontal: 18,
    borderRadius: 9,
  },
  label: { flexShrink: 1, textAlign: 'center' },
  link: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 44, minHeight: 44, flexShrink: 1 },
  boxed: { paddingHorizontal: 14, borderWidth: 1, borderRadius: 9 },
  shrink: { flexShrink: 1 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  spread: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    rowGap: 4,
  },
  tile: { alignItems: 'center', justifyContent: 'center', borderRadius: 7 },
});
