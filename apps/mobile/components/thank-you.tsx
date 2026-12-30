import React from 'react';
import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '@/lib/api/provider';
import type { CurrentUser } from '@/lib/api/client';
import { useAuth } from '@/lib/auth';
import { thankYou, type Plan } from '@/lib/plan';
import { followLock, type Lock } from '@/lib/thanks';
import { useTheme } from '@/lib/theme';
import { Button } from './aurora';
import { GlassSurface } from './aurora/glass-surface';
import { SHEET_ORIENTATIONS } from './aurora/sheet-orientations';

/** Shown once, when subscribing opens a locked account. Web twin: components/billing/thank-you.tsx. */
export function ThankYou(): React.JSX.Element | null {
  const { tokens } = useTheme();
  const c = tokens.color;
  const insets = useSafeAreaInsets();
  const api = useApiClient();
  const { user } = useAuth();
  const [thanked, setThanked] = React.useState<{ userId: string; now: number } | null>(null);
  const lock = React.useRef<Lock | null>(null);
  const waiting = thanked !== null && thanked.userId === user?.id;
  // Only listens: app/_layout.tsx and the locked screen do the asking.
  const { data: me } = useQuery<CurrentUser>({ queryKey: ['me'], queryFn: () => api.getMe(), enabled: false });
  const { data: plan } = useQuery<Plan>({ queryKey: ['plan'], queryFn: () => api.getPlan(), enabled: waiting });

  React.useEffect(() => {
    const next = followLock(lock.current, user?.id, me?.locked, plan);
    lock.current = next.lock;
    if (next.forget) setThanked(null);
    else if (next.thank && user) setThanked({ userId: user.id, now: Date.now() });
  }, [user, me?.locked, plan]);

  // Until the plan has been read again it still says locked, and there is nothing to show.
  const text = waiting && plan ? thankYou(plan, thanked.now) : null;
  const done = () => setThanked(null);
  if (!text) return null;
  return (
    <Modal visible transparent animationType="fade" supportedOrientations={SHEET_ORIENTATIONS} onRequestClose={done}>
      <View
        style={[
          styles.fill,
          { backgroundColor: c.scrim, paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 },
        ]}
      >
        <GlassSurface
          testID="thank-you"
          style={[styles.dialog, { borderColor: c.ink, borderRadius: tokens.radius.panel }]}
        >
          {/* The largest text sizes don't fit on the screen, and Done has to. */}
          <ScrollView style={styles.scroll} contentContainerStyle={styles.words}>
            <Text accessibilityRole="header" style={{ color: c.ink, fontFamily: tokens.font[800], fontSize: 22 }}>
              {text.title}
            </Text>
            <Text style={[styles.text, { color: c.ink, fontFamily: tokens.font[500] }]}>{text.next}</Text>
            <Text style={[styles.text, { color: c.muted, fontFamily: tokens.font[500] }]}>{text.where}</Text>
          </ScrollView>
          <Button label="Done" onPress={done} testID="thank-you-done" />
        </GlassSurface>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 24 },
  dialog: { width: '100%', maxWidth: 420, maxHeight: '100%', borderWidth: 2, padding: 20, gap: 12 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  words: { gap: 12 },
  text: { fontSize: 15, lineHeight: 21.5 },
});
