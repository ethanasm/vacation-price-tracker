import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { Action, TextLink, useSpoken } from '@/components/compare/parts';
import { MODAL_CLOSE_MS, useFocusTargets } from '@/components/trip-detail/focus';
import { Note, Sheet } from '@/components/trip-detail/sheets';
import { T } from '@/components/trip-detail/text';
import { AI_CONSENT, AI_SHARING } from '@/lib/ai-sharing';
import { PAGE_GUTTER } from '@/lib/layout/page-gutter';
import { useTheme } from '@/lib/theme';
import { PrivacyPolicyLink } from './ai-permission';

/** Asks before anything goes to the AI companies, or takes the yes back. Web twin: components/chat/ai-consent.tsx. */
export function AiConsent({
  allowed,
  saving,
  onAnswer,
  onClose,
}: {
  allowed: boolean;
  saving: boolean;
  /** Rejects when it wasn't saved. */
  onAnswer: (allowed: boolean) => Promise<unknown>;
  onClose: () => void;
}): React.JSX.Element {
  const [more, setMore] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const wrong = failed ? `${AI_SHARING.saveFailed}. Please try again.` : null;
  useSpoken(wrong);
  const answer = (next: boolean) => () => {
    setFailed(false);
    onAnswer(next).then(onClose, () => setFailed(true));
  };
  return (
    <View testID="ai-consent">
      <T size={16} line={1.45} style={styles.body}>
        {AI_CONSENT.body}
      </T>
      {more ? (
        <View testID="ai-consent-sent" style={styles.more}>
          {AI_SHARING.sent.map((item) => (
            <View key={item} accessible style={styles.item}>
              <T size={15}>{'\u2022'}</T>
              <T size={15} line={1.45} style={styles.shrink}>
                {item}
              </T>
            </View>
          ))}
          <T size={15} line={1.45}>
            {AI_SHARING.copies}
          </T>
          <PrivacyPolicyLink testID="ai-consent-privacy" />
        </View>
      ) : (
        <View style={styles.more}>
          <TextLink label={AI_CONSENT.more} testID="ai-consent-more" onPress={() => setMore(true)} />
        </View>
      )}
      <Note>{AI_CONSENT.without}</Note>
      {wrong ? (
        <T size={15} weight={700} c="stop" accessibilityLiveRegion="polite" style={styles.body}>
          {wrong}
        </T>
      ) : null}
      <View style={styles.pair}>
        <View style={styles.half}>
          <Action
            quiet
            testID="ai-permission-allow"
            label={allowed ? 'Keep it on' : AI_CONSENT.allow}
            disabled={saving}
            onPress={answer(true)}
          />
        </View>
        <View style={styles.half}>
          <Action
            quiet
            testID="ai-permission-refuse"
            label={allowed ? 'Turn off' : 'Not now'}
            disabled={saving}
            onPress={answer(false)}
          />
        </View>
      </View>
    </View>
  );
}

/** In place of the conversation until the person allows it. It asks by itself once, when the chat first opens. */
export function AiOptional({
  asked,
  saving,
  onAnswer,
}: {
  asked: boolean;
  saving: boolean;
  onAnswer: (allowed: boolean) => Promise<unknown>;
}): React.JSX.Element {
  const { widthClass } = useTheme();
  const { focus, returnTo } = useFocusTargets();
  const showing = useIsFocused();
  const [open, setOpen] = React.useState(false);
  const offered = React.useRef(false);
  React.useEffect(() => {
    if (!showing || asked || offered.current) return;
    // iOS drops a sheet shown while the screen under it is still sliding in.
    const timer = setTimeout(() => {
      offered.current = true;
      setOpen(true);
    }, MODAL_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [showing, asked]);
  const close = () => {
    setOpen(false);
    returnTo('review');
  };
  return (
    <ScrollView contentContainerStyle={[styles.page, { paddingHorizontal: PAGE_GUTTER[widthClass] }]}>
      <View testID="ai-permission" style={styles.column}>
        <T size={17} c="muted" line={1.45}>
          {AI_CONSENT.offTitle}
        </T>
        <Action ref={focus('review')} quiet label={AI_CONSENT.review} testID="ai-permission-reconsider" onPress={() => setOpen(true)} />
      </View>
      <Sheet title={AI_CONSENT.title} open={open} onClose={close}>
        <AiConsent allowed={false} saving={saving} onAnswer={onAnswer} onClose={close} />
      </Sheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  body: { marginBottom: 12 },
  more: { marginBottom: 12, gap: 8 },
  item: { flexDirection: 'row', gap: 8 },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  half: { flexGrow: 1, flexBasis: 150 },
  page: { paddingVertical: 8 },
  column: { width: '100%', maxWidth: 760, alignSelf: 'center', gap: 20 },
});
