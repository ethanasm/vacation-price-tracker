import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { ArrowDown, ArrowUp, Clock, type LucideIcon } from '@/lib/icons';
import type { components } from '@/lib/api/types';
import { useTheme, formatUsd, type Tokens } from '@/lib/theme';
import { formatLocalShortDate, formatShortDate, routeLevelWord, verdictCopy, type PairVerdict } from '@/lib/pair-verdict';

type RouteInsights = components['schemas']['RouteInsights'];

const usd = (n: number | null): string => (n === null ? '—' : formatUsd(n));

function chipText(v: PairVerdict): string {
  switch (v.state) {
    case 'learning':
      return 'Still learning';
    case 'lowest':
      return `Lowest in ${v.daysTracked} days`;
    case 'near_low':
      return 'Near its low';
    case 'above':
      return 'Above usual';
  }
}

const ICON: Record<PairVerdict['state'], LucideIcon> = {
  learning: Clock,
  lowest: ArrowDown,
  near_low: ArrowDown,
  above: ArrowUp,
};

/**
 * Panel fill, text colour and ring per verdict (wf.css `.verdict`): lowest is
 * the go fill, above the hold fill (both with on-status text), learning soft
 * with ink, near its low the surface with a 3px go ring and ink text. Go and
 * hold never sit as text on soft.
 */
export function verdictLook(
  color: Tokens['color'],
  state: PairVerdict['state'],
): { bg: string; fg: string; ring: string | null } {
  switch (state) {
    case 'lowest':
      return { bg: color.go, fg: color.onStatus, ring: null };
    case 'above':
      return { bg: color.hold, fg: color.onStatus, ring: null };
    case 'near_low':
      return { bg: color.surface, fg: color.ink, ring: color.go };
    default:
      return { bg: color.soft, fg: color.ink, ring: null };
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
 * lowest tracked price? The web PairVerdictStrip's copy, states and
 * hidden-when rules as a Wayfinding verdict panel: kind (glyph and words),
 * headline, the pick's names, the low-to-high gauge, Google's route line and
 * the range footnote.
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
  const look = verdictLook(tokens.color, verdict.state);
  const names = [flightLabel, hotelLabel].filter(Boolean).join(' + ');
  // A null label is a side that isn't tracked (see pairLabels).
  const copy = verdictCopy({ trackFlights: flightLabel !== null, trackHotels: hotelLabel !== null });
  const showRoute = insights !== null && hasRouteContent(insights);
  const showGauge = verdict.state !== 'learning' && verdict.low !== null && verdict.high !== null;
  const Icon = ICON[verdict.state];
  const text = (weight: 500 | 600 | 700 | 800, size: number) => ({
    color: look.fg,
    fontFamily: tokens.font[weight],
    fontSize: size,
  });

  return (
    <View
      testID="pair-verdict-card"
      accessibilityLabel={copy.label}
      style={[
        styles.card,
        { backgroundColor: look.bg, borderRadius: tokens.radius.panel },
        look.ring ? { borderWidth: 3, borderColor: look.ring, padding: 15 } : null,
      ]}
    >
      <View style={styles.kindRow}>
        <View style={[styles.square, { backgroundColor: look.fg, borderRadius: tokens.radius.chip }]}>
          <Icon size={18} color={look.bg} strokeWidth={3} />
        </View>
        <Text style={text(800, 15)}>{chipText(verdict)}</Text>
      </View>

      <Text style={[styles.headline, text(800, tokens.type.verdictHeadline.fontSize)]}>
        {verdict.state === 'learning'
          ? verdict.countedDays === 0
            ? copy.waiting
            : copy.tracking(verdict.countedDays)
          : verdict.state === 'lowest'
            ? copy.goodTime
            : `${usd(verdict.aboveLow)} above its low of ${usd(verdict.low)}.`}
      </Text>
      {verdict.state === 'learning' ? (
        <Text style={text(600, 15)}>A verdict needs about 5 days of prices.</Text>
      ) : null}

      {names ? <Text style={[styles.small, text(600, 13)]}>{names}</Text> : null}
      {verdict.stale && verdict.lastCheckedAt ? (
        <Text style={[styles.small, text(600, 13)]}>{`Last checked ${formatLocalShortDate(verdict.lastCheckedAt)}`}</Text>
      ) : null}

      {showGauge ? <Gauge verdict={verdict} fg={look.fg} /> : null}

      {insights && showRoute ? <RouteLine insights={insights} fg={look.fg} /> : null}

      <Text style={[styles.footnote, text(500, 12.5)]}>
        {showRoute ? `${copy.range} · route fares via Google Flights` : copy.range}
      </Text>
    </View>
  );
}

const MARK_W = 10;

function Gauge({ verdict, fg }: { verdict: PairVerdict; fg: string }): React.JSX.Element {
  const { tokens } = useTheme();
  const { current, low, high, firstDay } = verdict;
  const span = (high ?? 0) - (low ?? 0);
  const pct = span > 0 && current !== null && low !== null ? (current - low) / span : 0;
  const clamped = Math.min(1, Math.max(0, pct));
  const [w, setW] = React.useState(0);
  const endText = { color: fg, fontFamily: tokens.font[700], fontSize: 13.5 };
  return (
    <View testID="verdict-gauge" style={styles.gaugeWrap}>
      <View
        accessible
        accessibilityLabel={`Now ${usd(current)}`}
        style={styles.gaugeHit}
        onLayout={(e) => setW(e.nativeEvent.layout.width)}
      >
        <View style={[styles.track, { backgroundColor: fg }]} />
        <View style={[styles.mark, { backgroundColor: fg, left: clamped * Math.max(w - MARK_W, 0) }]} />
      </View>
      <View style={styles.ends}>
        <Text style={endText}>{`Low ${usd(low)}`}</Text>
        {firstDay ? <Text style={endText}>{`since ${formatShortDate(firstDay)}`}</Text> : null}
        <Text style={endText}>{`High ${usd(high)}`}</Text>
      </View>
    </View>
  );
}

function RouteLine({ insights, fg }: { insights: RouteInsights; fg: string }): React.JSX.Element {
  const { tokens } = useTheme();
  const level = routeLevelWord(insights);
  const { typical_low: lo, typical_high: hi } = insights;
  const hasRange = lo != null && hi != null;
  return (
    <View testID="route-line" style={[styles.route, { borderTopColor: fg }]}>
      <Text style={{ color: fg, fontFamily: tokens.font[500], fontSize: 14, lineHeight: 20 }}>
        {level ? (
          <>
            {'Route fares are '}
            <Text style={{ fontFamily: tokens.font[800] }}>{level}</Text>
            {' right now'}
          </>
        ) : null}
        {level && hasRange ? ' · ' : null}
        {hasRange ? `usually ${formatUsd(lo)}–${hi.toLocaleString('en-US')}` : null}
        {' · via Google'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 18, gap: 4 },
  kindRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  square: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  headline: { marginTop: 8, lineHeight: 28 },
  small: { marginTop: 2 },
  footnote: { marginTop: 8 },
  gaugeWrap: { marginTop: 12 },
  gaugeHit: { height: 24, justifyContent: 'center' },
  track: { height: 6 },
  mark: { position: 'absolute', top: 0, width: MARK_W, height: 24, borderRadius: 2 },
  ends: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginTop: 8 },
  route: { marginTop: 12, paddingTop: 12, borderTopWidth: 2 },
});
