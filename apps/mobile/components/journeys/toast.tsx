import React from 'react';
import { AccessibilityInfo, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MODAL_CLOSE_MS } from '@/components/trip-detail/focus';
import { T } from '@/components/trip-detail/text';
import { useTheme } from '@/lib/theme';

const SHOWN_MS = 7_000;
const ABOVE_TABS = 70;

let show: ((words: string) => void) | null = null;

/** Says what just happened, over whichever screen is open then. */
export function say(words: string): void {
  show?.(words);
}

/** One message at a time, above the tabs. It stands over the screens, so it outlives the one that said it. */
export function Toasts(): React.JSX.Element | null {
  const c = useTheme().tokens.color;
  const insets = useSafeAreaInsets();
  const [said, setSaid] = React.useState<{ words: string } | null>(null);
  React.useEffect(() => {
    show = (words) => setSaid({ words });
    return () => {
      show = null;
    };
  }, []);
  React.useEffect(() => {
    if (!said) return;
    // iOS drops an announcement made while a screen or sheet is still moving.
    const tell = setTimeout(
      () => Platform.OS === 'ios' && AccessibilityInfo.announceForAccessibility(said.words),
      MODAL_CLOSE_MS * 2,
    );
    const clear = setTimeout(() => setSaid(null), SHOWN_MS);
    return () => {
      clearTimeout(tell);
      clearTimeout(clear);
    };
  }, [said]);
  if (!said) return null;
  return (
    <View pointerEvents="box-none" style={[styles.row, { bottom: insets.bottom + ABOVE_TABS }]}>
      <Pressable
        testID="toast"
        accessibilityRole="button"
        accessibilityHint="Closes this message"
        accessibilityLiveRegion="polite"
        onPress={() => setSaid(null)}
        style={[styles.toast, { backgroundColor: c.ink }]}
      >
        <T size={15} weight={600} line={1.4} c="page">
          {said.words}
        </T>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { position: 'absolute', left: 0, right: 0, alignItems: 'center', paddingHorizontal: 16 },
  toast: { maxWidth: 520, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 11 },
});
