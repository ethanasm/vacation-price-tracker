import React from 'react';
import { Animated, Keyboard, Platform, View, useWindowDimensions } from 'react-native';
import type { LayoutChangeEvent, ScrollViewInstance, ScrollViewProps, ViewProps } from 'react-native';
import { revealOffset } from '@/lib/layout/keyboard-reveal';

type Box = Pick<React.ComponentRef<typeof View>, 'measureInWindow'>;

const RevealContext = React.createContext<((box: Box) => void) | null>(null);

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
 * The ScrollView for every screen with a typing box. On iOS the keyboard covers
 * the bottom of a screen: this makes room to scroll past it and brings the
 * focused box into view. A tap on a button works while the keyboard is up.
 */
export function KeyboardScrollView({
  ref,
  sheetTop = 0,
  children,
  ...props
}: ScrollViewProps & {
  ref?: React.RefObject<ScrollViewInstance | null>;
  /** From useSheetTop, on a screen shown as a sheet. */
  sheetTop?: number;
}): React.JSX.Element {
  const own = React.useRef<ScrollViewInstance>(null);
  const scrollRef = ref ?? own;
  const reveal = React.useCallback(
    (box: Box) => {
      const scroll = scrollRef.current;
      const content = scroll?.getInnerViewRef();
      const keyboard = Keyboard.metrics();
      if (Platform.OS !== 'ios' || !scroll || !content || !keyboard?.height) return;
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
  return (
    <RevealContext.Provider value={reveal}>
      <Animated.ScrollView
        automaticallyAdjustKeyboardInsets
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
  const reveal = React.useContext(RevealContext);
  const box = React.useRef<React.ComponentRef<typeof View>>(null);
  const focused = React.useRef(false);
  const height = React.useRef(0);

  const show = React.useCallback(() => {
    if (focused.current && box.current) reveal?.(box.current);
  }, [reveal]);

  React.useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', show);
    return () => shown.remove();
  }, [show]);

  const showIfOpen = (): void => {
    if (Keyboard.isVisible()) show();
  };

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
