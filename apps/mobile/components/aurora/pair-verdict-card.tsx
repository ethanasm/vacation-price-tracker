import React from 'react';
import { ActivityIndicator, Pressable, View, Text, StyleSheet } from 'react-native';
import { ArrowDown, ArrowUp, Clock, Minus, type LucideIcon } from '@/lib/icons';
import { displayLineHeight, useTheme, formatUsd, type Tokens } from '@/lib/theme';
import { parsePrice } from '@/lib/aurora';
import type { SideAction, SideInsight } from '@/lib/insights';
import { formatLocalShortDate } from '@/lib/pair-verdict';

const ICON: Record<SideAction, LucideIcon> = {
  buy_now: ArrowDown,
  good_price: ArrowDown,
  wait: ArrowUp,
  above_low: ArrowUp,
  typical: Minus,
  learning: Clock,
  booked: Clock,
};

/**
 * Panel fill, text colour and ring per verdict (wf.css `.verdict`): buy now is
 * the go fill, wait and above its low the hold fill (all with on-status text),
 * a good price the surface with a 3px go ring, the rest soft with ink. Go and
 * hold never sit as text on soft.
 */
export function verdictLook(
  color: Tokens['color'],
  action: SideAction,
): { bg: string; fg: string; ring: string | null } {
  switch (action) {
    case 'buy_now':
      return { bg: color.go, fg: color.onStatus, ring: null };
    case 'wait':
    case 'above_low':
      return { bg: color.hold, fg: color.onStatus, ring: null };
    case 'good_price':
      return { bg: color.surface, fg: color.ink, ring: color.go };
    default:
      return { bg: color.soft, fg: color.ink, ring: null };
  }
}

/**
 * The trip's verdict: the same words the Trips list shows, from the API
 * (`trip.verdict`), then what it is about and where today's price sits
 * between the lowest and highest tracked. `updating` is a new pick whose
 * price is still on its way. Web twin: components/aurora/pair-verdict-strip.tsx.
 */
export function PairVerdictCard({
  verdict,
  flightLabel,
  hotelLabel,
  updating = false,
  asks = [],
}: {
  verdict: SideInsight | null;
  flightLabel: string | null;
  hotelLabel: string | null;
  updating?: boolean;
  /** Questions for the assistant, under the numbers. */
  asks?: { label: string; onPress: () => void }[];
}): React.JSX.Element {
  const { tokens } = useTheme();
  const shown = updating ? null : verdict;
  const action = shown?.action ?? 'learning';
  const look = verdictLook(tokens.color, action);
  const names = [flightLabel, hotelLabel].filter(Boolean).join(' + ');
  const Icon = ICON[action] ?? Clock;
  const headlineSize = tokens.type.verdictHeadline.fontSize;
  const text = (weight: 500 | 600 | 700 | 800, size: number) => ({
    color: look.fg,
    fontFamily: tokens.font[weight],
    fontSize: size,
  });

  return (
    <View
      testID="pair-verdict-card"
      accessibilityLabel="Price verdict"
      style={[
        styles.card,
        { backgroundColor: look.bg, borderRadius: tokens.radius.panel },
        look.ring ? { borderWidth: 3, borderColor: look.ring, padding: 15 } : null,
      ]}
    >
      {/* The same lines a verdict has, so the card keeps its height when one lands. */}
      {updating ? (
        <View style={styles.kindRow}>
          <View style={[styles.square, { backgroundColor: look.fg, borderRadius: tokens.radius.chip }]}>
            <ActivityIndicator size="small" color={look.bg} />
          </View>
          <Text style={text(800, 15)}>Updating</Text>
        </View>
      ) : null}
      {shown?.chip ? (
        <View style={styles.kindRow}>
          <View style={[styles.square, { backgroundColor: look.fg, borderRadius: tokens.radius.chip }]}>
            <Icon size={18} color={look.bg} strokeWidth={3} />
          </View>
          <Text testID="verdict-chip" style={text(800, 15)}>
            {shown.chip}
          </Text>
        </View>
      ) : null}
      <Text style={[styles.headline, text(800, headlineSize), { fontSize: headlineSize, lineHeight: displayLineHeight(headlineSize) }]}>
        {shown?.line ?? (updating ? "Checking these flights' price" : 'Waiting for the next check')}
      </Text>
      {names ? <Text style={[styles.small, text(600, 13)]}>{names}</Text> : null}
      {shown ? <Gauge verdict={shown} fg={look.fg} /> : null}
      {shown?.detail ? <Text style={[styles.footnote, text(500, 13)]}>{shown.detail}</Text> : null}
      {updating ? <Text style={[styles.footnote, text(500, 13)]}>This usually takes under 30 seconds.</Text> : null}
      {asks.length > 0 ? (
        <View style={styles.asks}>
          {asks.map(({ label, onPress }) => (
            <Pressable
              key={label}
              accessibilityRole="button"
              accessibilityLabel={label}
              onPress={onPress}
              style={({ pressed }) => [
                styles.ask,
                { borderColor: look.fg, borderRadius: tokens.radius.control, opacity: pressed ? 0.7 : 1 },
              ]}
            >
              <Text style={text(700, 14.5)}>{label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const MARK_W = 10;

/** Where today's price sits between the lowest and highest tracked. Nothing until those differ. */
function Gauge({ verdict, fg }: { verdict: SideInsight; fg: string }): React.JSX.Element | null {
  const { tokens } = useTheme();
  const [w, setW] = React.useState(0);
  const current = parsePrice(verdict.current);
  const low = parsePrice(verdict.low);
  const high = parsePrice(verdict.high);
  if (current === null || low === null || high === null || high <= low) return null;
  const share = Math.min(1, Math.max(0, (current - low) / (high - low)));
  const endText = { color: fg, fontFamily: tokens.font[700], fontSize: 13.5 };
  return (
    <View testID="verdict-gauge" style={styles.gaugeWrap}>
      <View
        accessible
        accessibilityLabel={`Now ${formatUsd(current)}`}
        style={styles.gaugeHit}
        onLayout={(e) => setW(e.nativeEvent.layout.width)}
      >
        <View style={[styles.track, { backgroundColor: fg }]} />
        <View style={[styles.mark, { backgroundColor: fg, left: share * Math.max(w - MARK_W, 0) }]} />
      </View>
      <View style={styles.ends}>
        <Text style={endText}>{`Low ${formatUsd(low)}`}</Text>
        {verdict.since ? <Text style={endText}>{`since ${formatLocalShortDate(verdict.since)}`}</Text> : null}
        <Text style={endText}>{`High ${formatUsd(high)}`}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 18, gap: 4 },
  kindRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  square: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  headline: { marginTop: 8 },
  small: { marginTop: 2 },
  footnote: { marginTop: 8, fontSize: 13, lineHeight: 18 },
  gaugeWrap: { marginTop: 12 },
  gaugeHit: { height: 24, justifyContent: 'center' },
  track: { height: 6 },
  mark: { position: 'absolute', top: 0, width: MARK_W, height: 24, borderRadius: 2 },
  ends: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 8, marginTop: 8 },
  asks: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  ask: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderWidth: 2 },
});
