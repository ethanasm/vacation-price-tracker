import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AuroraCard } from './aurora-card';
import { TripInsightCard } from './trip-insight-card';
import { useTheme } from '@/lib/theme';
import type { ApiClient } from '@/lib/api/client';
import {
  INSIGHTS_ERROR,
  INSIGHTS_FOOTNOTE,
  INSIGHTS_HEADING,
  INSIGHTS_RETRY,
  hasInsightCards,
  reportInsightsLoadFailed,
  summaryKicker,
} from '@/lib/insights';
import { INSIGHTS_KEY, insightsSummaryKey } from '@/lib/trip-queries';

export type InsightsApi = Pick<ApiClient, 'getInsights' | 'getInsightsSummary'>;

/**
 * The home screen's insights, the trip list's header: a summary across the
 * trips, then one card per active trip, then the footnote (web twin:
 * components/insights/insights-column.tsx).
 *
 * The cards load first; the summary is requested only once they have, so the
 * cards never wait on the LLM. A failed summary is hidden and the cards stay.
 * A failed cards load shows an inline message with Try again and logs
 * `insights.load_failed`. With no cards there is no section at all.
 */
export function InsightsSection({
  api,
  onOpenTrip,
}: {
  api: InsightsApi;
  onOpenTrip: (tripId: string) => void;
}): React.JSX.Element | null {
  const { tokens } = useTheme();
  const c = tokens.color;
  const cards = useQuery({ queryKey: INSIGHTS_KEY, queryFn: () => api.getInsights() });
  const showCards = hasInsightCards(cards.data);
  const summary = useQuery({
    // Keyed on the cards' load so it refetches after them; the old text stays up meanwhile.
    queryKey: insightsSummaryKey(cards.dataUpdatedAt),
    queryFn: () => api.getInsightsSummary(),
    enabled: showCards,
    placeholderData: keepPreviousData,
    // A garnish: one quick retry, then hide it rather than hold a skeleton.
    retry: 1,
  });

  const { isError, error, errorUpdatedAt } = cards;
  React.useEffect(() => {
    if (isError) reportInsightsLoadFailed(error);
  }, [isError, error, errorUpdatedAt]);

  if (cards.data && !showCards) return null;

  const muted = { color: c.textMuted, fontFamily: tokens.font[600] };

  function body(): React.ReactNode {
    // Only with nothing to show: a failed background refetch keeps the
    // cards it already has.
    if (cards.isError && !cards.data) {
      return (
        <View style={[styles.error, { backgroundColor: c.surfaceAlt, borderRadius: tokens.radius.inner }]}>
          <Text style={[styles.errorText, { color: c.textBodyAlt, fontFamily: tokens.font[600] }]}>
            {INSIGHTS_ERROR}
          </Text>
          <Pressable
            testID="insights-retry"
            accessibilityRole="button"
            accessibilityLabel={INSIGHTS_RETRY}
            onPress={() => void cards.refetch()}
            hitSlop={8}
          >
            <Text style={[styles.retry, { color: c.primary, fontFamily: tokens.font[700] }]}>{INSIGHTS_RETRY}</Text>
          </Pressable>
        </View>
      );
    }
    if (!cards.data) {
      return (
        <View testID="insights-loading">
          <AuroraCard>
            <SkeletonLine width="45%" height={14} />
            <SkeletonLine width="70%" height={12} top={10} />
            <SkeletonLine width="60%" height={12} top={6} />
          </AuroraCard>
        </View>
      );
    }
    return (
      <>
        {summary.isPending ? (
          <View testID="insights-summary-loading" style={styles.summary}>
            <SkeletonLine width="92%" height={12} />
            <SkeletonLine width="64%" height={12} top={6} />
          </View>
        ) : summary.isSuccess ? (
          <View testID="insights-summary" style={styles.summary}>
            <Text style={[styles.kicker, { color: c.textMuted, fontFamily: tokens.font[700] }]}>
              {summaryKicker(summary.data.source)}
            </Text>
            <Text style={[styles.summaryText, { color: c.textBody, fontFamily: tokens.font[500] }]}>
              {summary.data.text}
            </Text>
          </View>
        ) : null}
        {cards.data?.trips.map((insight) => (
          <TripInsightCard key={insight.trip_id} insight={insight} onPress={() => onOpenTrip(insight.trip_id)} />
        ))}
        <Text style={[styles.footnote, muted]}>{INSIGHTS_FOOTNOTE}</Text>
      </>
    );
  }

  return (
    <View testID="insights" style={styles.section}>
      <Text accessibilityRole="header" style={[styles.heading, { color: c.textStrong, fontFamily: tokens.font[800] }]}>
        {INSIGHTS_HEADING}
      </Text>
      {body()}
    </View>
  );
}

function SkeletonLine({
  width,
  height,
  top = 0,
}: {
  width: `${number}%`;
  height: number;
  top?: number;
}): React.JSX.Element {
  const { tokens } = useTheme();
  return <View style={{ width, height, marginTop: top, borderRadius: 6, backgroundColor: tokens.color.surface }} />;
}

const styles = StyleSheet.create({
  section: { gap: 12, marginBottom: 20 },
  heading: { fontSize: 17, letterSpacing: -0.3 },
  summary: { gap: 4 },
  kicker: { fontSize: 11, letterSpacing: 0.3 },
  summaryText: { fontSize: 14, lineHeight: 20 },
  footnote: { fontSize: 11, lineHeight: 15 },
  error: { padding: 12, gap: 6, alignItems: 'flex-start' },
  errorText: { fontSize: 13 },
  retry: { fontSize: 13 },
});
