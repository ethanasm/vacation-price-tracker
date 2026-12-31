import React from 'react';
import { ActivityIndicator, View, Text, StyleSheet } from 'react-native';
import { RotateCw } from '@/lib/icons';
import { displayLineHeight, useTheme } from '@/lib/theme';
import { firstCheckCopy } from '@/lib/first-check';
import { Button } from './button';

/** The whole page of a trip that has no price yet (web's FirstCheck): what is happening, and what comes next. */
export function FirstCheckPanel({
  trip,
  history,
  trackFlights,
  checking,
  lastCheckAt,
  onRetry,
}: {
  trip: Parameters<typeof firstCheckCopy>[0];
  history: Parameters<typeof firstCheckCopy>[1];
  trackFlights: boolean;
  checking: boolean;
  /** When this page last had a check start, 0 if it hasn't. */
  lastCheckAt: number;
  onRetry: () => void;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const { title, lines, canRetry } = firstCheckCopy(trip, history, { trackFlights, checking, lastCheckAt });
  return (
    <View
      testID={checking ? 'initial-fetch-indicator' : 'first-check-empty'}
      style={[styles.panel, { backgroundColor: c.surface, borderRadius: tokens.radius.panel }]}
    >
      {checking ? <ActivityIndicator color={c.ink} size="large" style={styles.spinner} /> : null}
      <Text
        accessibilityRole="header"
        accessibilityLiveRegion="polite"
        style={[styles.title, { color: c.ink, fontFamily: tokens.font[900] }]}
      >
        {title}
      </Text>
      {lines.map((line) => (
        <Text key={line} style={[styles.line, { color: c.muted, fontFamily: tokens.font[500] }]}>
          {line}
        </Text>
      ))}
      {canRetry ? (
        <View style={styles.retry}>
          <Button label="Check again" icon={RotateCw} onPress={onRetry} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { padding: 20 },
  spinner: { alignSelf: 'flex-start', marginBottom: 14 },
  title: { fontSize: 26, lineHeight: displayLineHeight(26), marginBottom: 8 },
  line: { fontSize: 15.5, lineHeight: 22, marginTop: 4 },
  retry: { marginTop: 18, alignSelf: 'flex-start' },
});
