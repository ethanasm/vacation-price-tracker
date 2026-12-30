import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Sparkline, type SparklineTone } from './sparkline';
import { StatusChip, type ChipKind } from './status-chip';
import { useTheme } from '@/lib/theme';
import { actionTone, verdictSpoken, type InsightTone, type SideInsight } from '@/lib/insights';

/** Chip look and sparkline colour per tone: good is go, warn is hold, neutral the soft chip and ink line. */
const TONE_LOOK: Record<InsightTone, { chip: ChipKind; spark: SparklineTone }> = {
  good: { chip: 'low', spark: 'go' },
  warn: { chip: 'above', spark: 'hold' },
  neutral: { chip: 'learn', spark: 'ink' },
};

/**
 * A trip's verdict on its card: the words the trip page shows (the API writes
 * them) and the total's recent path. It reads as one element, sparkline
 * included, and pressing it opens the trip (web twin:
 * components/trips/verdict-line.tsx).
 */
export function TripVerdict({
  verdict,
  tripId,
  onPress,
}: {
  verdict: SideInsight;
  tripId: string;
  onPress: () => void;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const look = TONE_LOOK[actionTone(verdict.action)];
  return (
    <Pressable
      testID={`trip-verdict-${tripId}`}
      accessibilityRole="button"
      accessibilityLabel={verdictSpoken(verdict)}
      onPress={onPress}
      style={({ pressed }) => [styles.verdict, { borderTopColor: c.bg, opacity: pressed ? 0.7 : 1 }]}
    >
      {verdict.chip || verdict.spark_label ? (
        <View style={styles.topRow}>
          {verdict.chip ? <StatusChip kind={look.chip} label={verdict.chip} /> : <View />}
          {verdict.spark_label ? (
            <Sparkline
              testID={`trip-sparkline-${tripId}`}
              points={verdict.points}
              label={verdict.spark_label}
              tone={look.spark}
            />
          ) : null}
        </View>
      ) : null}
      <Text style={[styles.line, { color: c.ink, fontFamily: tokens.font[700] }]}>{verdict.line}</Text>
      {verdict.detail ? (
        <Text style={[styles.detail, { color: c.muted, fontFamily: tokens.font[500] }]}>{verdict.detail}</Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  verdict: { borderTopWidth: 2, marginTop: 10, paddingTop: 10, gap: 3 },
  topRow: { minHeight: 30, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  line: { fontSize: 14.5, lineHeight: 20 },
  detail: { fontSize: 13, lineHeight: 18 },
});
