import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { BoardFill } from '@/components/trip-detail/gradients';
import { Flaps } from '@/components/trip-detail/price-board';
import type { FocusTarget } from '@/components/trip-detail/focus';
import { T } from '@/components/trip-detail/text';
import { Bed, Check, ChevronRight, Plane, Star, type LucideIcon } from '@/lib/icons';
import {
  bestDays,
  type ComparisonSearch,
  coversText,
  type DayView,
  dayNote,
  partyText,
  type Saving,
  stateText,
} from '@/lib/compare';
import { cardPadding, type CompareLayout } from '@/lib/layout/compare-layout';
import { formatShortDate } from '@/lib/pair-verdict';
import { useTheme } from '@/lib/theme';
import { daySpan, formatPrice } from '@/lib/trip-board';
import { Action, Head, Hint, TextLink } from './parts';

const SAVING_COLOR = { less: 'boardGo', more: 'boardUp', same: 'boardMuted' } as const;

/** The selected dates on the dark board: their price, what it holds, and what can be done with them. */
export function WeekCard({
  day,
  search,
  running,
  saving,
  savedTrip,
  tracking,
  action,
  layout,
  focus,
  onDetails,
  onTrack,
  onOpenTrip,
}: {
  day: DayView;
  search: ComparisonSearch;
  running: boolean;
  saving: Saving | null;
  /** The trip these dates already are. */
  savedTrip: string | null;
  tracking: boolean;
  /** What to do from dates that can't be tracked. */
  action: React.ReactNode;
  layout: CompareLayout;
  focus: FocusTarget;
  onDetails: () => void;
  onTrack: () => void;
  onOpenTrip: (id: string) => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { state, total, week } = day;
  const verified = state === 'verified';
  const dates = daySpan(day.depart, day.back);
  const price = total === null ? null : formatPrice(total);
  const amount = layout.amount(price ?? '');
  const body = layout.folds ? 15 : 16;
  return (
    <View
      testID="week-card"
      style={[
        styles.board,
        {
          backgroundColor: c.board,
          borderColor: c.boardLine,
          borderRadius: layout.folds ? 15 : 18,
          paddingHorizontal: cardPadding(layout) - 1,
        },
      ]}
    >
      <BoardFill />
      <View style={styles.spread}>
        <T size={layout.folds ? 21.6 : 25.6} weight={800} c="boardInk" line={1.2} tracking={-0.025} accessibilityRole="header">
          {dates}
        </T>
        <View style={styles.state}>
          {verified ? <Check size={17} color={c.boardGo} /> : null}
          <T size={14.7} weight={700} c={verified ? 'boardGo' : 'boardSign'}>
            {stateText(state)}
          </T>
        </View>
      </View>
      {price === null ? (
        <T size={25.6} weight={800} c="boardInk" style={styles.noPrice}>
          {state === 'waiting' ? 'Checking…' : 'Price unavailable'}
        </T>
      ) : (
        <View accessible accessibilityLabel={price} testID="week-price" style={[styles.amount, { gap: amount * 0.064 }]}>
          <T size={amount * 0.74} weight={800} c="boardSign" allowFontScaling={false}>
            $
          </T>
          <Flaps text={price.slice(1)} size={amount} />
        </View>
      )}
      <T size={body} weight={600} c="boardMuted">
        {`${coversText(search, state)} · ${partyText(search.adults)} · USD`}
      </T>
      {saving ? (
        <T size={body} weight={600} c={SAVING_COLOR[saving.tone]} line={1.45} style={styles.saving}>
          {saving.text}
        </T>
      ) : null}
      {verified && week ? (
        <>
          <View style={[styles.sums, { borderTopColor: c.boardLine }]}>
            <Sum icon={Plane} size={body} label="Round trip" value={week.flights ?? null} />
            {week.hotel ? (
              <Sum
                icon={Bed}
                size={body}
                label={`Check-in ${formatShortDate(week.hotel.check_in)} · ${week.hotel.nights} ${week.hotel.nights === 1 ? 'night' : 'nights'}`}
                value={week.hotel.total}
              />
            ) : null}
          </View>
          <View style={styles.spread}>
            <TextLink
              ref={focus('open-details')}
              testID="open-details"
              label="Price details"
              c="boardSign"
              size={body}
              after={ChevronRight}
              onPress={onDetails}
            />
            {savedTrip ? (
              <Action testID="open-saved-trip" label="View saved trip" icon={ChevronRight} onPress={() => onOpenTrip(savedTrip)} />
            ) : (
              <Action
                ref={focus('track-week')}
                testID="track-week"
                label={tracking ? 'Saving…' : `Track ${dates}`}
                disabled={tracking}
                onPress={onTrack}
              />
            )}
          </View>
        </>
      ) : (
        <>
          <T size={body} c="boardInk" line={1.45} style={styles.note}>
            {dayNote(day, running)}
          </T>
          {action}
        </>
      )}
    </View>
  );
}

function Sum({
  icon: Icon,
  label,
  value,
  size,
}: {
  icon: LucideIcon;
  label: string;
  value: string | null;
  size: number;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <View accessible style={styles.sum}>
      <Icon size={18} color={c.boardMuted} />
      <T size={size} c="boardInk" style={styles.grow}>
        {label}
      </T>
      <T size={size} weight={700} c="boardInk">
        {formatPrice(value)}
      </T>
    </View>
  );
}

/** The few dates looked at closely, cheapest first. */
export function TopOptions({
  days,
  running,
  outcome,
  selected,
  layout,
  onPick,
}: {
  days: DayView[];
  running: boolean;
  /** Why there are none, or fewer than usual. */
  outcome: string | null;
  selected: string;
  layout: CompareLayout;
  onPick: (depart: string) => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const best = bestDays(days, running);
  const hint = layout.folds ? 14 : 15;
  return (
    <View testID="top-options">
      <View style={[styles.optionsHead, { borderBottomColor: c.soft }]}>
        <Head
          icon={Star}
          size={layout.folds ? 19.2 : 22.4}
          tile={layout.folds ? 28 : 34}
          right={<Hint size={hint}>{running ? 'Estimates' : `${best.length} verified`}</Hint>}
        >
          {running ? 'Checking options' : 'Top options'}
        </Head>
      </View>
      <View accessibilityRole="radiogroup">
        {best.map((day, index) => {
          const on = day.depart === selected;
          const lowest = index === 0 && !running;
          const dates = daySpan(day.depart, day.back);
          return (
            <Pressable
              key={day.depart}
              testID={`option-${day.depart}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={[dates, lowest ? 'Lowest' : null, formatPrice(day.total)].filter(Boolean).join(', ')}
              onPress={() => onPick(day.depart)}
              style={({ pressed }) => [
                styles.option,
                { borderBottomColor: c.soft, backgroundColor: pressed ? c.surfaceAlt : 'transparent' },
              ]}
            >
              <View style={[styles.radio, { borderColor: on ? c.ink : c.muted }]}>
                {on ? <View style={[styles.dot, { backgroundColor: c.ink }]} /> : null}
              </View>
              <T size={layout.folds ? 16 : 17} weight={700} style={styles.grow}>
                {dates}
              </T>
              {lowest ? (
                <View style={[styles.badge, { backgroundColor: c.goBg }]}>
                  <T size={13.3} weight={700} c="go">
                    Lowest
                  </T>
                </View>
              ) : null}
              <T size={18.4} weight={800}>
                {formatPrice(day.total)}
              </T>
            </Pressable>
          );
        })}
      </View>
      {running && best.length === 0 ? (
        <View style={styles.after}>
          <Hint size={hint}>Looking up prices for every departure. You can leave this page; it goes on.</Hint>
        </View>
      ) : null}
      {outcome ? (
        <View style={styles.after}>
          <Hint size={hint}>{outcome}</Hint>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  board: { overflow: 'hidden', borderWidth: 1, paddingTop: 17, paddingBottom: 18 },
  spread: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    rowGap: 4,
  },
  state: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  amount: { flexDirection: 'row', alignItems: 'center', marginTop: 12, marginBottom: 9 },
  noPrice: { marginVertical: 14 },
  saving: { marginTop: 6 },
  note: { marginVertical: 14 },
  sums: { marginVertical: 12, paddingTop: 8, borderTopWidth: 1 },
  sum: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  grow: { flex: 1 },
  optionsHead: { paddingBottom: 9, borderBottomWidth: 1 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, paddingVertical: 8, borderBottomWidth: 1 },
  radio: { width: 19, height: 19, borderRadius: 10, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  badge: { paddingVertical: 3, paddingHorizontal: 8, borderRadius: 6 },
  after: { marginTop: 12 },
});
