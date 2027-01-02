import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Assistant } from '@/components/chat/assistant';
import { SettingsCog } from '@/components/aurora/settings-cog';
import { SignBand } from '@/components/aurora/sign-band';
import { PageTitle } from '@/components/journeys/parts';
import { BoardBand } from '@/components/trip-detail/board-band';
import { useBoardLayout } from '@/components/trip-detail/use-board-layout';
import { useFeatures } from '@/components/use-features';
import { PAGE_GUTTER } from '@/lib/layout/page-gutter';
import { useTheme } from '@/lib/theme';

export default function ChatScreen(): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const router = useRouter();
  const { by } = useBoardLayout();
  const { journeysV2: on, ready } = useFeatures();
  const journeysV2 = on || !ready;
  return (
    <View style={[styles.fill, { backgroundColor: journeysV2 ? tokens.color.page : tokens.color.bg }]}>
      {journeysV2 ? (
        <>
          <BoardBand home onTrips={() => router.navigate('/')} onChat={() => undefined} />
          <View style={{ paddingHorizontal: PAGE_GUTTER[widthClass], paddingTop: by(14, 26, 30, 26) }}>
            <View style={styles.title}>
              <PageTitle>Chat</PageTitle>
            </View>
          </View>
        </>
      ) : (
        <SignBand title="Assistant" subtitle="Powered by Groq" actions={<SettingsCog />} />
      )}
      <Assistant />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // As wide as the conversation under it.
  title: { width: '100%', maxWidth: 760, alignSelf: 'center' },
});
