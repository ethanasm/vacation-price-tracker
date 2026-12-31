import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useLargeText } from '@/lib/layout/text-size';

/** The buttons that end a form or sheet, sharing one line. At the accessibility text sizes each gets its own. */
export function ButtonRow({ children }: { children: React.ReactNode }): React.JSX.Element {
  const largeText = useLargeText();
  return (
    <View testID="button-row" style={largeText ? styles.stack : styles.row}>
      {React.Children.map(children, (button) => (button ? <View style={largeText ? null : styles.share}>{button}</View> : null))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 12 },
  stack: { gap: 12 },
  share: { flex: 1, minWidth: 0 },
});
