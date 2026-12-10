import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import type { components } from '@/lib/api/types';
import { useTheme, formatUsd } from '@/lib/theme';
import { formatShortDate, routeLevelWord, type PairVerdict } from '@/lib/pair-verdict';

type RouteInsights = components['schemas']['RouteInsights'];

const usd = (n: number | null): string => (n === null ? '—' : formatUsd(n));

function chipText(v: PairVerdict): string {
  switch (v.state) {
    case 'learning':
      return '◌ Still learning';
    case 'lowest':
      return `● Lowest in ${v.daysTracked} days`;
    case 'near_low':
      return '● Near its low';
    case 'above':
      return '▲ Above usual';
  }
}

function hasRouteContent(insights: RouteInsights): boolean {
  return (
    routeLevelWord(insights) !== null ||
    (insights.typical_low != null && insights.typical_high != null)
  );
}

/**
 * The pair verdict: is the picked flight + hotel pair at, near, or above its
 * lowest tracked price? Stacked layout of the web PairVerdictStrip (same copy,
 * states and hidden-when rules), shown under the trip total.
 */
export function PairVerdictCard({
  verdict,
  insights,
  flightLabel,
  hotelLabel,
}: {
  verdict: PairVerdict;
  insights: RouteInsights | null;
  flightLabel: string | null;
  hotelLabel: string | null;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const names = [flightLabel, hotelLabel].filter(Boolean).join(' + ');
  const showRoute = insights !== null && hasRouteContent(insights);
  const showGauge = verdict.state !== 'learning' && verdict.low !== null && verdict.high !== null;
  const good = verdict.state === 'lowest' || verdict.state === 'near_low';
  const tone =
    verdict.state === 'learning'
      ? { bg: c.chipBg, fg: c.textMuted }
      : good
        ? { bg: c.successBg, fg: c.success }
        : { bg: c.warningBg, fg: c.warning };
  const faint = [styles.src, { color: c.textMuted, fontFamily: tokens.font[600] }];

  return (
    <View
      testID="pair-verdict-card"
      accessibilityLabel="Pair price verdict"
      style={[
        styles.card,
        tokens.shadow.cardOnCanvas,
        { backgroundColor: c.card, borderRadius: tokens.radius.card },
      ]}
    >
      <View style={styles.kickerRow}>
        <Text style={[styles.kicker, { color: c.textMuted, fontFamily: tokens.font[700] }]}>
          YOUR PICK RIGHT NOW
        </Text>
        <View style={[styles.chip, { backgroundColor: tone.bg }]}>
          <Text style={[styles.chipText, { color: tone.fg, fontFamily: tokens.font[700] }]}>
            {chipText(verdict)}
          </Text>
        </View>
      </View>

      {verdict.state === 'learning' ? (
        <>
          <Text style={[styles.headline, { color: c.textStrong, fontFamily: tokens.font[800] }]}>
            {verdict.countedDays === 0
              ? 'Waiting for the first full check of this pair.'
              : `Tracking this pair for ${verdict.countedDays} ${verdict.countedDays === 1 ? 'day' : 'days'}.`}
          </Text>
          <Text style={[styles.sub, { color: c.textBodyAlt, fontFamily: tokens.font[600] }]}>
            A verdict needs about 5 days of prices.
          </Text>
        </>
      ) : verdict.state === 'lowest' ? (
        <Text style={[styles.headline, { color: c.textStrong, fontFamily: tokens.font[800] }]}>
          A good time to book this pair.
        </Text>
      ) : (
        <Text style={[styles.headline, { color: c.textStrong, fontFamily: tokens.font[800] }]}>
          {`${usd(verdict.aboveLow)} above its low of ${usd(verdict.low)}.`}
        </Text>
      )}

      {names ? <Text style={faint}>{names}</Text> : null}
      {verdict.stale && verdict.lastCheckedAt ? (
        <Text style={faint}>{`Last checked ${formatShortDate(verdict.lastCheckedAt)}`}</Text>
      ) : null}

      {showGauge ? <Gauge verdict={verdict} /> : null}

      {insights && showRoute ? <RouteLine insights={insights} /> : null}

      <Text style={[faint, styles.footnote]}>
        {showRoute
          ? 'Pair range from your tracking · route fares via Google Flights'
          : 'Pair range from your tracking'}
      </Text>
    </View>
  );
}

function Gauge({ verdict }: { verdict: PairVerdict }): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const { current, low, high, firstDay } = verdict;
  const span = (high ?? 0) - (low ?? 0);
  const pct = span > 0 && current !== null && low !== null ? ((current - low) / span) * 100 : 0;
  const clamped = Math.min(100, Math.max(0, pct));
  const endText = [styles.endText, { color: c.textMuted, fontFamily: tokens.font[600] }];
  return (
    <View testID="verdict-gauge" style={styles.gaugeWrap}>
      <View accessible accessibilityLabel={`Now ${usd(current)}`} style={styles.gaugeHit}>
        <LinearGradient
          colors={[`${c.success}59`, c.chipBg, c.chipBg, `${c.warning}73`]}
          locations={[0, 0.3, 0.7, 1]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={styles.gauge}
        />
        <View
          style={[styles.dot, { left: `${clamped}%`, backgroundColor: c.primary, borderColor: c.card }]}
        />
      </View>
      <View style={styles.ends}>
        <Text style={endText}>{`Low ${usd(low)}`}</Text>
        {firstDay ? <Text style={endText}>{`since ${formatShortDate(firstDay)}`}</Text> : null}
        <Text style={endText}>{`High ${usd(high)}`}</Text>
      </View>
    </View>
  );
}

function RouteLine({ insights }: { insights: RouteInsights }): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const level = routeLevelWord(insights);
  const { typical_low: lo, typical_high: hi } = insights;
  const hasRange = lo != null && hi != null;
  return (
    <View
      testID="route-line"
      style={[styles.route, { backgroundColor: c.surfaceAlt, borderRadius: tokens.radius.inner }]}
    >
      <Text importantForAccessibility="no" accessibilityElementsHidden style={{ color: c.textBodyAlt }}>
        ✈
      </Text>
      <Text style={[styles.routeText, { color: c.textBodyAlt, fontFamily: tokens.font[600] }]}>
        {level ? (
          <>
            {'Route fares are '}
            <Text style={{ color: c.primaryDeep, fontFamily: tokens.font[800] }}>{level}</Text>
            {' right now'}
          </>
        ) : null}
        {level && hasRange ? ' · ' : null}
        {hasRange ? `usually ${formatUsd(lo)}–${hi.toLocaleString('en-US')}` : null}
        {' · '}
        <Text style={[styles.src, { color: c.textMuted }]}>via Google</Text>
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 14, gap: 4 },
  kickerRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  kicker: { fontSize: 11, letterSpacing: 0.5 },
  chip: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  chipText: { fontSize: 12 },
  headline: { marginTop: 4, fontSize: 17, letterSpacing: -0.3 },
  sub: { fontSize: 13 },
  src: { fontSize: 10.5 },
  footnote: { marginTop: 4 },
  gaugeWrap: { marginTop: 6 },
  gaugeHit: { height: 24, justifyContent: 'center' },
  gauge: { height: 8, borderRadius: 999 },
  dot: {
    position: 'absolute',
    top: 4,
    width: 16,
    height: 16,
    marginLeft: -8,
    borderRadius: 8,
    borderWidth: 3,
    shadowColor: '#7C3AED',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.45,
    shadowRadius: 8,
    elevation: 3,
  },
  ends: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  endText: { fontSize: 11 },
  route: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginTop: 6,
  },
  routeText: { flex: 1, fontSize: 12.5 },
});
