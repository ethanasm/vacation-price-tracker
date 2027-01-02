import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { ArrowRight, Bed, Check, ChevronRight, Plane } from '@/lib/icons';
import type { Purchase, PurchaseKind, TripDetail } from '@/lib/api/client';
import { sideFacts, soldName } from '@/lib/bought';
import { channelWords, deadlineLines, NO_CHANNEL } from '@/lib/cancellation';
import { formatShortDate } from '@/lib/pair-verdict';
import { BOUGHT_COPY, boughtChip, formatMoney } from '@/lib/purchases';
import { useTheme } from '@/lib/theme';
import type { FocusTarget } from './focus';
import { Group } from './itinerary';
import { DEADLINE_BUTTON_ID, purchaseButtonId } from './purchase-sheet';
import { T } from './text';
import { useBoardLayout } from './use-board-layout';
import { useNow } from './use-now';

function Link({
  id,
  label,
  spoken = label,
  arrow = false,
  end = false,
  focus,
  onPress,
}: {
  id: string;
  label: string;
  spoken?: string;
  arrow?: boolean;
  /** At the end of its line. */
  end?: boolean;
  focus: FocusTarget;
  onPress: () => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <Pressable
      ref={focus(id)}
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      onPress={onPress}
      style={({ pressed }) => [styles.link, end ? styles.end : null, { opacity: pressed ? 0.6 : 1 }]}
    >
      <T size={15} weight={700} c="blue">
        {label}
      </T>
      {arrow ? <ChevronRight size={17} color={c.blue} /> : null}
    </Pressable>
  );
}

/** Under a side that is still tracked: say it was bought. */
export function MarkBoughtLink({
  kind,
  focus,
  onPress,
}: {
  kind: PurchaseKind;
  focus: FocusTarget;
  onPress: () => void;
}): React.JSX.Element {
  return <Link arrow id={purchaseButtonId(kind)} label={BOUGHT_COPY[kind].open} focus={focus} onPress={onPress} />;
}

/** A bought side in the itinerary: its receipt, and for a hotel until when it can be cancelled. */
export function BoughtGroup({
  trip,
  purchase,
  deadlines,
  focus,
  onUndo,
  onDeadline,
}: {
  trip: TripDetail;
  purchase: Purchase;
  /** Whether a new deadline can be saved. One already saved shows either way. */
  deadlines: boolean;
  focus: FocusTarget;
  onUndo: () => void;
  onDeadline: () => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { by } = useBoardLayout();
  const now = useNow();
  const hotel = purchase.kind === 'hotel';
  const legs = hotel ? [] : (trip.legs ?? []);
  const flights = trip.is_round_trip && legs.length <= 2 ? 'Round-trip flights' : 'Flights';
  const saved = hotel ? (trip.hotel_cancellation ?? null) : null;
  const lines = saved && deadlineLines(saved, now);
  const unreachable =
    saved?.remind &&
    saved.reminders.some((each) => each.status === 'pending') &&
    channelWords(trip.reminder_channels) === null;
  const name = by(16.8, 17.6, 17.6, 17.6);
  const facts = { size: 14.7, line: 1.45, c: 'muted' } as const;
  return (
    <Group title={hotel ? 'Hotel' : flights} icon={hotel ? Bed : Plane} price={null} paid={formatMoney(purchase.price)}>
      <View testID={`bought-${purchase.kind}`} style={styles.bought}>
        {legs.map((leg) => {
          const date = formatShortDate(leg.depart_date);
          return (
            <View key={leg.id} accessible accessibilityLabel={`${leg.origin} to ${leg.destination}, ${date}`} style={styles.leg}>
              <T size={name} weight={800}>
                {leg.origin}
              </T>
              <ArrowRight size={17} color={c.ink} />
              <T size={name} weight={800}>{`${leg.destination} · ${date}`}</T>
            </View>
          );
        })}
        {legs.length === 0 ? (
          <T size={name} weight={800}>
            {soldName(purchase.kind, purchase.label)}
          </T>
        ) : null}
        <T {...facts}>{legs.length > 0 ? soldName('flight', purchase.label) : sideFacts(trip, purchase.kind)}</T>
        <View style={styles.receipt}>
          <View style={[styles.chip, { backgroundColor: c.goBg }]}>
            <Check size={17} color={c.go} strokeWidth={2.6} />
            <T size={15.4} weight={700} c="go" style={styles.shrink}>
              {boughtChip(purchase)}
            </T>
          </View>
          <Link
            end
            id={purchaseButtonId(purchase.kind)}
            label="Undo"
            spoken={`Undo ${hotel ? 'hotel' : 'flights'} purchase`}
            focus={focus}
            onPress={onUndo}
          />
        </View>
        {hotel && (lines || deadlines) ? (
          <View testID="deadline" style={[styles.deadline, { borderTopColor: c.soft }]}>
            {lines ? (
              <>
                <T size={16} weight={700}>
                  {lines.headline}
                </T>
                <T {...facts}>{lines.detail}</T>
                {unreachable ? (
                  <T size={14.7} weight={700} line={1.45} c="hold">
                    {NO_CHANNEL}
                  </T>
                ) : null}
              </>
            ) : null}
            <Link
              id={DEADLINE_BUTTON_ID}
              label={lines ? 'Edit deadline & reminders' : 'Add cancellation deadline'}
              focus={focus}
              onPress={onDeadline}
            />
          </View>
        ) : null}
      </View>
    </Group>
  );
}

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  link: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 7, minWidth: 44, minHeight: 44 },
  end: { justifyContent: 'flex-end' },
  bought: { paddingTop: 14 },
  leg: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 5, marginBottom: 4 },
  receipt: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    rowGap: 4,
    marginTop: 4,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    gap: 5,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 6,
  },
  deadline: { marginTop: 10, paddingTop: 13, borderTopWidth: 1 },
});
