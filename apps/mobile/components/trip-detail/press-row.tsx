import React from 'react';
import { Pressable, type PressableProps, StyleSheet, View } from 'react-native';
import { useTheme } from '@/lib/theme';

/** How far the highlight reaches past the words, so they stay in line with the rest of the page. */
const REACH = 10;

/** What shows that a row is pressed: one rounded shape behind it, between its lines. */
export function PressTint(): React.JSX.Element {
  const c = useTheme().tokens.color;
  return <View pointerEvents="none" testID="press-tint" style={[styles.tint, { backgroundColor: c.ink }]} />;
}

/** A row someone can press, in a list with a line between its rows. Web twin: row.module.css. */
export function PressRow({
  children,
  ref,
  ...props
}: Omit<PressableProps, 'children' | 'onPressIn' | 'onPressOut'> & {
  children: React.ReactNode;
  ref?: React.Ref<React.ComponentRef<typeof View>>;
}): React.JSX.Element {
  const [pressed, setPressed] = React.useState(false);
  return (
    <Pressable {...props} ref={ref} onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}>
      {pressed ? <PressTint /> : null}
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tint: { position: 'absolute', top: 4, bottom: 4, left: -REACH, right: -REACH, borderRadius: 12, opacity: 0.06 },
});
