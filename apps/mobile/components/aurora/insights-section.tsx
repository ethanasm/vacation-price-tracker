import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { CircleAlert, RefreshCw } from '@/lib/icons';
import { AuroraCard } from './aurora-card';
import { Button } from './button';
import { Pictogram } from './pictogram';
import { useTheme } from '@/lib/theme';
import type { ApiClient } from '@/lib/api/client';
import {
  INSIGHTS_ERROR,
  INSIGHTS_FOOTNOTE,
  INSIGHTS_RETRY,
  hasInsightCards,
  reportInsightsLoadFailed,
  summaryKicker,
} from '@/lib/insights';
import { INSIGHTS_KEY, insightsSummaryKey } from '@/lib/trip-queries';

export type InsightsApi = Pick<ApiClient, 'getInsights' | 'getInsightsSummary'>;

/**
 * The summary across the trips, above the list. Each trip's own verdict is on
 * its card (trip-verdict.tsx), so this is the only insight that isn't about
 * one trip (web twin: components/insights/insights-summary.tsx).
 *
 * The verdicts load first; the summary is requested only once they have, so
 * they never wait on the LLM. A failed summary is hidden. Failed verdicts show
 * an inline message with Try again and log `insights.load_failed`. With no
 * active trip there is no section at all.
 */
export function InsightsSection({ api }: { api: InsightsApi }): React.JSX.Element | null {
  const { tokens } = useTheme();
  const c = tokens.color;
  const cards = useQuery({ queryKey: INSIGHTS_KEY, queryFn: () => api.getInsights() });
  const showCards = hasInsightCards(cards.data);
  const summary = useQuery({
    // Keyed on the verdicts' load so it refetches after them; the old text stays up meanwhile.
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

  function body(): React.ReactNode {
    // Only with nothing to show: a failed background refetch keeps the
    // verdicts it already has.
    if (cards.isError && !cards.data) {
      return (
        <AuroraCard style={styles.error}>
          <Pictogram icon={CircleAlert} tone="stop" />
          <Text style={[styles.errorText, { color: c.ink, fontFamily: tokens.font[600] }]}>{INSIGHTS_ERROR}</Text>
          <Button
            label={INSIGHTS_RETRY}
            variant="secondary"
            icon={RefreshCw}
            testID="insights-retry"
            onPress={() => void cards.refetch()}
          />
        </AuroraCard>
      );
    }
    if (summary.isPending) return <SummarySkeleton />;
    if (!summary.isSuccess) return null;
    return (
      // wf.css `.sum`: the inverse panel, ink in light and sign in dark (`primary`).
      // Kicker in `onPrimary`; body in `surface` (white on ink, near-ink on sign).
      <View
        testID="insights-summary"
        style={[styles.summary, { backgroundColor: c.primary, borderRadius: tokens.radius.panel }]}
      >
        <Text style={[styles.kicker, { color: c.onPrimary, fontFamily: tokens.font[800] }]}>
          {summaryKicker(summary.data.source)}
        </Text>
        <Text style={[styles.summaryText, { color: c.surface, fontFamily: tokens.font[500] }]}>
          {summary.data.text}
        </Text>
      </View>
    );
  }

  if (cards.data && !showCards) return null;
  const content = body();
  // The summary failed: nothing to show, so no empty gap.
  return content ? (
    <View testID="insights" style={styles.section}>
      {content}
    </View>
  ) : null;
}

/** Where the verdicts come from, under the trip list. */
export function InsightsFootnote(): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <Text style={[styles.footnote, { color: tokens.color.muted, fontFamily: tokens.font[600] }]}>
      {INSIGHTS_FOOTNOTE}
    </Text>
  );
}

function SummarySkeleton(): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <View
      testID="insights-loading"
      style={[styles.summary, { backgroundColor: tokens.color.surface, borderRadius: tokens.radius.panel }]}
    >
      <SkeletonLine width="92%" height={12} />
      <SkeletonLine width="64%" height={12} top={6} />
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
  return <View style={{ width, height, marginTop: top, borderRadius: 6, backgroundColor: tokens.color.soft }} />;
}

const styles = StyleSheet.create({
  section: { marginBottom: 12 },
  summary: { paddingVertical: 14, paddingHorizontal: 16, gap: 2 },
  kicker: { fontSize: 12.5 },
  summaryText: { fontSize: 14.5, lineHeight: 21 },
  footnote: { fontSize: 12.5, lineHeight: 17, marginHorizontal: 2 },
  error: { alignItems: 'center', gap: 10, paddingVertical: 24 },
  errorText: { fontSize: 15, textAlign: 'center' },
});
