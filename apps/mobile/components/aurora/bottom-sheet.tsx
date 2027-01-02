import React from 'react';
import {
  Animated,
  Easing,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
} from 'react-native';
import { useTheme } from '@/lib/theme';
import { SHEET_ORIENTATIONS } from './sheet-orientations';

const SLIDE_MS = 300;

/**
 * Slides its children up from below the screen once, when it mounts. A Modal
 * unmounts its content when it closes, so each opening slides again.
 */
function SlideUp({ centered, tall, children }: { centered: boolean; tall: boolean; children: React.ReactNode }): React.JSX.Element {
  const { height: windowHeight } = useWindowDimensions();
  // Off screen until the card's own height is known.
  const [offset] = React.useState(() => new Animated.Value(windowHeight));
  const started = React.useRef(false);

  function onLayout(event: LayoutChangeEvent): void {
    if (started.current) return;
    started.current = true;
    offset.setValue(event.nativeEvent.layout.height);
    Animated.timing(offset, {
      toValue: 0,
      duration: SLIDE_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }

  return (
    <Animated.View
      onLayout={onLayout}
      pointerEvents="box-none"
      style={[styles.slot, centered && tall ? styles.slotTall : null, centered ? styles.slotCentered : { transform: [{ translateY: offset }] }]}
    >
      {children}
    </Animated.View>
  );
}

/**
 * The Modal behind every card that comes up from the bottom. The Modal only
 * fades, so the scrim fades in over the whole screen and stays put, and the
 * card alone slides. (A Modal with `animationType="slide"` moves the scrim
 * too, as a dark block with a hard top edge.) `centered` shows the card in the
 * middle instead, without the slide.
 *
 * The card is `children`: give it `flexShrink: 1` when it can be taller than
 * the screen.
 */
export function BottomSheet({
  open,
  onClose,
  closeLabel,
  backdropTestID,
  centered = false,
  avoidKeyboard = false,
  veil = false,
  tall = false,
  children,
}: {
  open: boolean;
  /** A tap outside the card, or Android's back button. */
  onClose: () => void;
  /** Names the area outside the card for screen readers. */
  closeLabel: string;
  backdropTestID?: string;
  centered?: boolean;
  /** Keep the card above the keyboard on iOS. */
  avoidKeyboard?: boolean;
  /** Darken the page more, for a card without a border of its own. */
  veil?: boolean;
  /** Let a centred card use the whole height, for a form that is long on a turned tablet. */
  tall?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const fill = [styles.fill, centered ? styles.fillCentered : null];
  const content = (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={closeLabel}
        style={[styles.backdrop, { backgroundColor: veil ? tokens.color.veil : tokens.color.scrim }]}
        onPress={onClose}
        testID={backdropTestID}
      />
      <SlideUp centered={centered} tall={tall}>{children}</SlideUp>
    </>
  );
  return (
    <Modal
      visible={open}
      transparent
      animationType="fade"
      supportedOrientations={SHEET_ORIENTATIONS}
      onRequestClose={onClose}
    >
      {avoidKeyboard ? (
        <KeyboardAvoidingView style={fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          {content}
        </KeyboardAvoidingView>
      ) : (
        <View style={fill}>{content}</View>
      )}
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: 'flex-end' },
  fillCentered: { justifyContent: 'center', alignItems: 'center', padding: 24 },
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  // A card taller than the slot spills over the top, so its buttons stay on screen.
  slot: { maxHeight: '90%', justifyContent: 'flex-end' },
  slotTall: { maxHeight: '100%' },
  slotCentered: { width: '100%', alignItems: 'center', justifyContent: 'center' },
});
