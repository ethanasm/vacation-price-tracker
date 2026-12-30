import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Assistant } from '@/components/chat/assistant';
import { SettingsCog } from '@/components/aurora/settings-cog';
import { SignBand } from '@/components/aurora/sign-band';
import { useTheme } from '@/lib/theme';

export default function ChatScreen(): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <View style={[styles.fill, { backgroundColor: tokens.color.bg }]}>
      <SignBand title="Assistant" subtitle="Powered by Groq" actions={<SettingsCog />} />
      <Assistant />
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
