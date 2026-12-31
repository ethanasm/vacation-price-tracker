import React from 'react';
import { Animated, Keyboard, Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import type { LayoutChangeEvent, ScrollViewInstance, ScrollViewProps, ViewProps } from 'react-native';
import { revealOffset } from '@/lib/layout/keyboard-reveal';

type Box = Pick<React.ComponentRef<typeof View>, 'measureInWindow'>;

const RevealContext = React.createContext<{ reveal: (box: Box) => void; room: number } | null>(null);

/**
 * How far down the display a screen shown as a sheet (`presentation: 'modal'`)
 * starts. React Native measures inside the sheet, but places the keyboard on
 * the display. Put `onLayout` on the screen's outermost view. It takes the sheet
 * to reach the bottom of the display; a gap below one on an iPad counts too, and
 * only leaves that much extra room above the keyboard.
 */
export function useSheetTop(): { sheetTop: number; onLayout: (e: LayoutChangeEvent) => void } {
  const { height } = useWindowDimensions();
  const [screenHeight, setScreenHeight] = React.useState<number | null>(null);
  return {
    sheetTop: Platform.OS === 'ios' && screenHeight !== null ? Math.max(0, height - screenHeight) : 0,
    onLayout: (e) => setScreenHeight(e.nativeEvent.layout.height),
  };
}

/**
 * Room to add under the page on Android, where `automaticallyAdjustKeyboardInsets`
 * does nothing and the window keeps its full height behind the keyboard. The
 * height leaves out the navigation bar, so a page that runs to the bottom of the
 * window needs its own bottom padding to clear that bar.
 */
function useAndroidKeyboardRoom(): number {
  const [room, setRoom] = React.useState(0);
  React.useEffect(() => {
    if (Platform.OS !== 'android') return;
    const shown = Keyboard.addListener('keyboardDidShow', (e) => setRoom(e.endCoordinates.height));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setRoom(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return room;
}

/**
 * The ScrollView for every screen with a typing box. The keyboard covers the
 * bottom of a screen: this makes room to scroll past it and brings the focused
 * box into view. A tap on a button works while the keyboard is up.
 */
export function KeyboardScrollView({
  ref,
  sheetTop = 0,
  automaticallyAdjustKeyboardInsets = true,
  contentContainerStyle,
  children,
  ...props
}: ScrollViewProps & {
  ref?: React.RefObject<ScrollViewInstance | null>;
  /** From useSheetTop, on a screen shown as a sheet. */
  sheetTop?: number;
}): React.JSX.Element {
  const own = React.useRef<ScrollViewInstance>(null);
  const scrollRef = ref ?? own;
  const androidRoom = useAndroidKeyboardRoom();
  const room = automaticallyAdjustKeyboardInsets ? androidRoom : 0;
  const reveal = React.useCallback(
    (box: Box) => {
      const scroll = scrollRef.current;
      const content = scroll?.getInnerViewRef();
      const keyboard = Keyboard.metrics();
      if (!scroll || !content || !keyboard?.height) return;
      box.measureInWindow((_x, boxTop, _w, boxHeight) =>
        scroll.measureInWindow((_sx, scrollTop, _sw, scrollHeight) =>
          content.measureInWindow((_cx, contentTop) => {
            const y = revealOffset({
              boxTop,
              boxHeight,
              scrollTop,
              contentTop,
              // Buttons under the scroll view can hide a box before the keyboard does.
              keyboardTop: Math.min(keyboard.screenY - sheetTop, scrollTop + scrollHeight),
            });
            if (y !== null) scroll.scrollTo({ y, animated: true });
          }),
        ),
      );
    },
    [scrollRef, sheetTop],
  );
  const context = React.useMemo(() => ({ reveal, room }), [reveal, room]);
  const { paddingBottom, paddingVertical, padding } = StyleSheet.flatten(contentContainerStyle) ?? {};
  const ownPadding = paddingBottom ?? paddingVertical ?? padding;
  return (
    <RevealContext.Provider value={context}>
      <Animated.ScrollView
        automaticallyAdjustKeyboardInsets={automaticallyAdjustKeyboardInsets}
        // Padding, not a view: a row layout would put a view beside the page.
        contentContainerStyle={[
          contentContainerStyle,
          room > 0 ? { paddingBottom: (typeof ownPadding === 'number' ? ownPadding : 0) + room } : null,
        ]}
        keyboardShouldPersistTaps="handled"
        {...props}
        ref={scrollRef}
      >
        {children}
      </Animated.ScrollView>
    </RevealContext.Provider>
  );
}

/**
 * Wraps a typing box with what must stay in view while typing in it, such as
 * its button or its list of matches. Every FormField is one; inside another, only
 * the outer one scrolls.
 */
export function KeepAboveKeyboard({ children, ...props }: Omit<ViewProps, 'onFocus' | 'onBlur' | 'onLayout'>): React.JSX.Element {
  const { reveal, room = 0 } = React.useContext(RevealContext) ?? {};
  const box = React.useRef<React.ComponentRef<typeof View>>(null);
  const focused = React.useRef(false);
  const height = React.useRef(0);

  const show = React.useCallback(() => {
    if (focused.current && box.current) reveal?.(box.current);
  }, [reveal]);

  const showIfOpen = React.useCallback(() => {
    if (Keyboard.isVisible()) show();
  }, [show]);

  React.useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', show);
    return () => shown.remove();
  }, [show]);

  // A scroll sent before the room was there stops at the old end of the page.
  React.useEffect(() => {
    if (room > 0) showIfOpen();
  }, [room, showIfOpen]);

  return (
    <View
      collapsable={false}
      {...props}
      ref={box}
      // A TextInput's focus and blur reach the views around it.
      onFocus={() => {
        focused.current = true;
        showIfOpen();
      }}
      onBlur={() => {
        focused.current = false;
      }}
      // Matches or an error appeared under the box. A move alone is not a reason to scroll.
      onLayout={(e) => {
        const grew = e.nativeEvent.layout.height > height.current;
        height.current = e.nativeEvent.layout.height;
        if (grew) showIfOpen();
      }}
    >
      <RevealContext.Provider value={null}>{children}</RevealContext.Provider>
    </View>
  );
}
