/**
 * Asks before anything goes to the AI companies, in place of the conversation
 * (web twin: apps/web/src/components/chat/ai-permission.tsx). `refused` is a
 * "no" given earlier: it says so, and asks again only on request.
 */
import React from 'react';
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AI_SHARING } from '@/lib/ai-sharing';
import { WEB_URL } from '@/lib/env';
import { ShieldCheck } from '@/lib/icons';
import { PAGE_GUTTER } from '@/lib/layout/page-gutter';
import { legalUrl } from '@/lib/legal';
import { MAX_TEXT_SCALE } from '@/lib/layout/text-size';
import { useTheme } from '@/lib/theme';
import { Button } from '@/components/aurora/button';
import { Pictogram } from '@/components/aurora/pictogram';

/** Opens the privacy policy, which lives on the website, in the browser. */
export function PrivacyPolicyLink({ testID }: { testID: string }): React.JSX.Element {
  const { tokens } = useTheme();
  const open = (): void => {
    const url = legalUrl(WEB_URL, 'privacy');
    Linking.openURL(url).catch(() => Alert.alert('Could not open the page', url));
  };
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityHint="Opens in your browser"
      onPress={open}
      style={styles.policy}
      testID={testID}
    >
      <Text
        style={{ color: tokens.color.ink, fontFamily: tokens.font[700], fontSize: 14, textDecorationLine: 'underline' }}
      >
        {AI_SHARING.privacy}
      </Text>
    </Pressable>
  );
}

export function AiPermission({
  refused,
  saving,
  onAnswer,
}: {
  refused: boolean;
  saving: boolean;
  onAnswer: (allowed: boolean) => Promise<unknown>;
}): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  const [reconsidering, setReconsidering] = React.useState(false);
  const body = { color: c.ink, fontFamily: tokens.font[500], fontSize: 15, lineHeight: 21.5 };
  const title = { color: c.ink, fontFamily: tokens.font[800], fontSize: 22 };

  const answer = (allowed: boolean): void => {
    onAnswer(allowed).then(
      () => setReconsidering(false),
      () => Alert.alert(AI_SHARING.saveFailed, 'Please try again.'),
    );
  };

  const asking = !refused || reconsidering;
  return (
    <ScrollView contentContainerStyle={[styles.scroll, { paddingHorizontal: PAGE_GUTTER[widthClass] }]}>
      {asking ? (
        <View style={styles.column} testID="ai-permission">
          <Pictogram icon={ShieldCheck} />
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_TEXT_SCALE.section} style={title}>
            {AI_SHARING.title}
          </Text>
          <Text style={body}>{AI_SHARING.intro}</Text>
          <View style={styles.list}>
            {AI_SHARING.sent.map((item) => (
              <View key={item} style={styles.item}>
                <Text style={body} accessibilityElementsHidden importantForAccessibility="no">
                  {'\u2022'}
                </Text>
                <Text style={[body, styles.itemText]}>{item}</Text>
              </View>
            ))}
          </View>
          <Text style={body}>{AI_SHARING.copies}</Text>
          <Text style={body}>{AI_SHARING.choice}</Text>
          <View style={styles.buttons}>
            <Button label={AI_SHARING.allow} disabled={saving} onPress={() => answer(true)} testID="ai-permission-allow" />
            <Button
              label={AI_SHARING.refuse}
              variant="secondary"
              disabled={saving}
              onPress={() => answer(false)}
              testID="ai-permission-refuse"
            />
          </View>
          <View style={styles.link}>
            <PrivacyPolicyLink testID="ai-permission-privacy" />
          </View>
        </View>
      ) : (
        <View style={[styles.column, styles.off]} testID="ai-permission-off">
          <Pictogram icon={ShieldCheck} tone="mute" />
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_TEXT_SCALE.section} style={title}>
            {AI_SHARING.offTitle}
          </Text>
          <Text style={[body, { color: c.muted, textAlign: 'center' }]}>{AI_SHARING.offBody}</Text>
          <Button
            label={AI_SHARING.reconsider}
            variant="secondary"
            onPress={() => setReconsidering(true)}
            testID="ai-permission-reconsider"
          />
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingVertical: 20 },
  column: { width: '100%', maxWidth: 560, alignSelf: 'center', gap: 12 },
  off: { alignItems: 'center', paddingVertical: 36 },
  list: { gap: 6 },
  item: { flexDirection: 'row', gap: 8 },
  itemText: { flex: 1 },
  buttons: { gap: 10, marginTop: 4 },
  link: { alignSelf: 'center' },
  policy: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
});
