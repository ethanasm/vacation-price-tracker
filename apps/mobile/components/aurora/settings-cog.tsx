import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { Settings } from 'lucide-react-native';
import { useTheme } from '@/lib/theme';
import { useOnSign } from './sign-band';

/**
 * The labelled "Settings" button (gear + text) — opens /settings. Rendered in
 * each screen's own header row today (the navigator headers are hidden) and in
 * the SignBand's actions from P4. Wayfinding control style: 44 min height,
 * 2px border, transparent fill. Border and text are the theme's `ink` on a
 * screen header and `signInk` on the sign band (which keeps its light colours
 * in both schemes), so the button reads in either place.
 */
export function SettingsCog({ testID = 'settings-cog' }: { testID?: string }): React.JSX.Element {
  const { tokens } = useTheme();
  const onSign = useOnSign();
  const router = useRouter();
  const fg = onSign ? tokens.color.signInk : tokens.color.ink;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Settings"
      testID={testID}
      onPress={() => router.push('/settings')}
      style={({ pressed }) => [
        styles.button,
        { borderColor: fg, borderRadius: tokens.radius.control, opacity: pressed ? 0.6 : 1 },
      ]}
    >
      <Settings size={20} color={fg} strokeWidth={2} />
      <Text style={[styles.label, { color: fg, fontFamily: tokens.font[700] }]}>Settings</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    borderWidth: 2,
    backgroundColor: 'transparent',
  },
  label: { fontSize: 15 },
});
