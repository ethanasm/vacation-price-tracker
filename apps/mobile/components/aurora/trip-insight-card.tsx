import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AuroraCard } from './aurora-card';
import { Sparkline, type SparklineTone } from './sparkline';
import { StatusChip, type ChipKind } from './status-chip';
import { useTheme } from '@/lib/theme';
import type { TripInsight } from '@/lib/api/client';
import { actionTone, insightCardLabel, insightDates, sideLabel, type InsightTone, type SideInsight } from '@/lib/insights';

/** Chip look and sparkline colour per tone: good is go, warn is hold, neutral the soft chip and ink line. */
const TONE_LOOK: Record<InsightTone, { chip: ChipKind; spark: SparklineTone }> = {
  good: { chip: 'low', spark: 'go' },
  warn: { chip: 'above', spark: 'hold' },
  neutral: { chip: 'learn', spark: 'ink' },
};

/**
 * One trip's insight card on the home screen (wf.css `.icard`): name and
 * dates, the headline, then a buy-now-or-wait row per side. Every card
 * string comes from the API and is rendered verbatim; the client adds only
 * the row labels, chip tones and the sparkline. The card reads as one
 * element, so its accessibility label carries every row, sparkline included.
 * Pressing the card opens the trip (web twin:
 * components/insights/trip-insight-card.tsx).
 */
export function TripInsightCard({
  insight,
  onPress,
}: {
  insight: TripInsight;
  onPress: () => void;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const sides = [insight.flights, insight.hotels].filter((s): s is SideInsight => s != null);
  return (
    <Pressable
      testID={`insight-card-${insight.trip_id}`}
      accessibilityRole="button"
      accessibilityLabel={insightCardLabel(insight)}
      onPress={onPress}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
    >
      <AuroraCard style={styles.card}>
        <View style={styles.header}>
          <Text numberOfLines={1} style={[styles.name, { color: c.ink, fontFamily: tokens.font[800] }]}>
            {insight.name}
          </Text>
          <Text style={[styles.dates, { color: c.muted, fontFamily: tokens.font[600] }]}>
            {insightDates(insight.depart_date, insight.return_date)}
          </Text>
        </View>
        <Text style={[styles.headline, { color: c.blue, fontFamily: tokens.font[700] }]}>{insight.headline}</Text>
        {sides.map((side) => (
          <SideRow key={side.kind} side={side} tripId={insight.trip_id} />
        ))}
      </AuroraCard>
    </Pressable>
  );
}

/**
 * A trip's side rows on their own, for the compact trip row (trip-card.tsx),
 * which already shows the name, dates and total the card header and headline
 * repeat. Null when the trip has no side to read (everything booked). It
 * keeps the insight card's testID and its whole-card screen-reader label.
 */
export function TripInsightRows({
  insight,
  onPress,
}: {
  insight: TripInsight;
  onPress: () => void;
}): React.JSX.Element | null {
  const sides = [insight.flights, insight.hotels].filter((s): s is SideInsight => s != null);
  if (sides.length === 0) return null;
  return (
    <Pressable
      testID={`insight-card-${insight.trip_id}`}
      accessibilityRole="button"
      accessibilityLabel={insightCardLabel(insight)}
      onPress={onPress}
      style={({ pressed }) => [styles.rows, { opacity: pressed ? 0.7 : 1 }]}
    >
      {sides.map((side) => (
        <SideRow key={side.kind} side={side} tripId={insight.trip_id} />
      ))}
    </Pressable>
  );
}

function SideRow({ side, tripId }: { side: SideInsight; tripId: string }): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const look = TONE_LOOK[actionTone(side.action)];
  return (
    <View testID={`insight-side-${side.kind}-${tripId}`} style={[styles.side, { borderTopColor: c.bg }]}>
      <View style={styles.labelRow}>
        <Text style={[styles.label, { color: c.muted, fontFamily: tokens.font[700] }]}>{sideLabel(side.kind, side.picked)}</Text>
        {side.chip ? <StatusChip kind={look.chip} label={side.chip} /> : null}
      </View>
      <View style={styles.lineRow}>
        <View style={styles.lineText}>
          <Text style={[styles.line, { color: c.ink, fontFamily: tokens.font[700] }]}>{side.line}</Text>
          {side.detail ? (
            <Text style={[styles.detail, { color: c.muted, fontFamily: tokens.font[500] }]}>{side.detail}</Text>
          ) : null}
        </View>
        {side.spark_label ? (
          <Sparkline
            testID={`insight-sparkline-${side.kind}-${tripId}`}
            points={side.points}
            label={side.spark_label}
            tone={look.spark}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { paddingTop: 14, paddingHorizontal: 16, paddingBottom: 8 },
  header: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 },
  name: { flexShrink: 1, fontSize: 15 },
  // Never squeezed by a long name: the name truncates instead.
  dates: { flexShrink: 0, fontSize: 13 },
  rows: { marginTop: 10, marginBottom: -4 },
  headline: { fontSize: 14.5, marginTop: 2, marginBottom: 10 },
  side: { borderTopWidth: 2, paddingTop: 10, paddingBottom: 8, gap: 4 },
  labelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  label: { fontSize: 12.5 },
  lineRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  lineText: { flex: 1, minWidth: 0, gap: 2 },
  line: { fontSize: 14 },
  detail: { fontSize: 12.5, lineHeight: 17 },
});
