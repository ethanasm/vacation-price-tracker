import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AuroraCard } from './aurora-card';
import { Sparkline } from './sparkline';
import { useTheme } from '@/lib/theme';
import type { TripInsight } from '@/lib/api/client';
import { actionTone, insightCardLabel, insightDates, sideLabel, type InsightTone, type SideInsight } from '@/lib/insights';

/**
 * One trip's insight card on the home screen: name, dates and headline, then
 * a buy-now-or-wait row per side. Every card string comes from the API and is
 * rendered verbatim; the client adds only the row labels, chip tones and the
 * sparkline. The card reads as one element, so its accessibility label
 * carries every row, sparkline included. Pressing the card opens the trip (web twin:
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
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <AuroraCard style={styles.card}>
        <View style={styles.header}>
          <Text numberOfLines={1} style={[styles.name, { color: c.textStrong, fontFamily: tokens.font[700] }]}>
            {insight.name}
          </Text>
          <Text style={[styles.dates, { color: c.textMuted, fontFamily: tokens.font[600] }]}>
            {insightDates(insight.depart_date, insight.return_date)}
          </Text>
        </View>
        <Text style={[styles.headline, { color: c.primary, fontFamily: tokens.font[800] }]}>
          {insight.headline}
        </Text>
        {sides.map((side) => (
          <SideRow key={side.kind} side={side} tripId={insight.trip_id} />
        ))}
      </AuroraCard>
    </Pressable>
  );
}

function SideRow({ side, tripId }: { side: SideInsight; tripId: string }): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const tones: Record<InsightTone, { bg: string; fg: string }> = {
    good: { bg: c.successBg, fg: c.success },
    warn: { bg: c.warningBg, fg: c.warning },
    neutral: { bg: c.chipBg, fg: c.textMuted },
  };
  const tone = tones[actionTone(side.action)];
  return (
    <View
      testID={`insight-side-${side.kind}-${tripId}`}
      style={[styles.side, { borderTopColor: c.surfaceAlt }]}
    >
      <View style={styles.sideText}>
        <View style={styles.labelRow}>
          <Text style={[styles.label, { color: c.textMuted, fontFamily: tokens.font[700] }]}>
            {sideLabel(side.kind)}
          </Text>
          {side.chip ? (
            <View style={[styles.chip, { backgroundColor: tone.bg }]}>
              <Text style={[styles.chipText, { color: tone.fg, fontFamily: tokens.font[700] }]}>{side.chip}</Text>
            </View>
          ) : null}
        </View>
        <Text style={[styles.line, { color: c.textStrong, fontFamily: tokens.font[700] }]}>{side.line}</Text>
        {side.detail ? (
          <Text style={[styles.detail, { color: c.textBodyAlt, fontFamily: tokens.font[500] }]}>{side.detail}</Text>
        ) : null}
      </View>
      {side.spark_label ? (
        <Sparkline
          testID={`insight-sparkline-${side.kind}-${tripId}`}
          points={side.points}
          label={side.spark_label}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 14 },
  header: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
  name: { flexShrink: 1, fontSize: 15 },
  dates: { fontSize: 12 },
  headline: { fontSize: 14, marginTop: 2 },
  side: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
  },
  sideText: { flex: 1, gap: 2 },
  labelRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  label: { fontSize: 12 },
  chip: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  chipText: { fontSize: 11 },
  line: { fontSize: 13.5 },
  detail: { fontSize: 12, lineHeight: 16 },
});
