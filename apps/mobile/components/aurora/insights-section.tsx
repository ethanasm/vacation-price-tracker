import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { CircleAlert, RefreshCw } from 'lucide-react-native';
import { AuroraCard } from './aurora-card';
import { Button } from './button';
import { Pictogram } from './pictogram';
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
 * The home screen's insights (wf.css `.ins`): a summary across the trips,
 * then one card per active trip, then the footnote (web twin:
 * components/insights/insights-column.tsx). The screen places it: the trip
 * list's header below expanded, a 300 column beside the list from expanded (and in a big medium window, lib/layout/trips-layout).
 * `columns` pairs the cards up (medium). On a phone (`cards={false}`) each
 * trip row carries its own reads (trip-card.tsx), so the section is only the
 * summary, with no heading, cards or footnote; `InsightsFootnote` goes under
 * the list instead.
 *
 * The cards load first; the summary is requested only once they have, so the
 * cards never wait on the LLM. A failed summary is hidden and the cards stay.
 * A failed cards load shows an inline message with Try again and logs
 * `insights.load_failed`. With no cards there is no section at all.
 */
export function InsightsSection({
  api,
  onOpenTrip,
  columns = 1,
  cards: withCards = true,
}: {
  api: InsightsApi;
  onOpenTrip: (tripId: string) => void;
  columns?: 1 | 2;
  /** False when the trip rows show the reads themselves: summary only. */
  cards?: boolean;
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

  function body(): React.ReactNode {
    // Only with nothing to show: a failed background refetch keeps the
    // cards it already has.
    if (cards.isError && !cards.data) {
      return (
        <AuroraCard style={styles.error}>
          <Pictogram icon={CircleAlert} tone="stop" />
          <Text style={[styles.errorText, { color: c.ink, fontFamily: tokens.font[700] }]}>{INSIGHTS_ERROR}</Text>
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
    if (!cards.data) {
      // Summary only: hold the summary's place rather than a card's.
      if (!withCards) return <SummarySkeleton testID="insights-loading" />;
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
          <SummarySkeleton testID="insights-summary-loading" />
        ) : summary.isSuccess ? (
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
        ) : null}
        {withCards ? (
          <>
            <View style={columns === 2 ? styles.cardsPaired : styles.cards}>
              {cards.data?.trips.map((insight) => (
                <View key={insight.trip_id} style={columns === 2 ? styles.cardPaired : null}>
                  <TripInsightCard insight={insight} onPress={() => onOpenTrip(insight.trip_id)} />
                </View>
              ))}
            </View>
            <InsightsFootnote />
          </>
        ) : null}
      </>
    );
  }

  // Summary only, and the summary failed: nothing to show, so no empty gap.
  if (!withCards && cards.data && !summary.isPending && !summary.isSuccess) return null;

  return (
    <View testID="insights" style={withCards ? styles.section : styles.sectionSummary}>
      {withCards ? (
        <Text accessibilityRole="header" style={[styles.heading, { color: c.ink, fontFamily: tokens.font[800] }]}>
          {INSIGHTS_HEADING}
        </Text>
      ) : null}
      {body()}
    </View>
  );
}

/** Where the reads come from. Under the cards, or under the trip list on a phone. */
export function InsightsFootnote(): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <Text style={[styles.footnote, { color: tokens.color.muted, fontFamily: tokens.font[600] }]}>
      {INSIGHTS_FOOTNOTE}
    </Text>
  );
}

function SummarySkeleton({ testID }: { testID: string }): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <View
      testID={testID}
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
  section: { gap: 10, marginBottom: 20 },
  sectionSummary: { marginBottom: 12 },
  heading: { fontSize: 18, lineHeight: 24 },
  summary: { paddingVertical: 14, paddingHorizontal: 16, gap: 2 },
  kicker: { fontSize: 12.5 },
  summaryText: { fontSize: 14.5, lineHeight: 21 },
  cards: { gap: 10 },
  cardsPaired: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  // Two per row; an odd last card takes the full row.
  cardPaired: { flexGrow: 1, flexBasis: '40%', minWidth: 0 },
  footnote: { fontSize: 12.5, lineHeight: 17, marginHorizontal: 2 },
  error: { alignItems: 'center', gap: 10, paddingVertical: 24 },
  errorText: { fontSize: 15, textAlign: 'center' },
});
