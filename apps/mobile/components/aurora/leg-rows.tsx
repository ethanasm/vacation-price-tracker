import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { ArrowRight, ChevronDown } from '@/lib/icons';
import { useTheme } from '@/lib/theme';
import { clockLabel, durationLabel, formatMoneyString } from '@/lib/aurora';
import { formatShortDate } from '@/lib/pair-verdict';
import {
  BOARD_LOAD_FAILED,
  FINDING_FLIGHTS,
  groupingAction,
  legRowState,
  priceColumnLabel,
  providerTag,
  rowSummary,
  type LegOption,
  type LegRowState,
  type TripLegDetail,
  type TripTicketOut,
} from '@/lib/leg-board';
import { OfferRadio, PickTag } from './offer-row-parts';

export interface LegRowsTrip {
  legs?: TripLegDetail[];
  tickets?: TripTicketOut[];
  purchases?: { kind: string }[];
}

export interface LegRowsProps {
  trip: LegRowsTrip;
  /** The leg whose pick or grouping is being saved: its options are locked. */
  busyLegId: string | null;
  onPick: (legId: string, key: string | null) => void;
  onGrouping: (legId: string, separate: boolean) => void;
  onRetry: () => void;
  /** Multi-city legs whose board is loading or timed out, by leg id. */
  boardLoads?: Readonly<Record<string, 'loading' | 'timed_out'>>;
  /** A row was opened: the screen loads a multi-city leg's board if it needs one. */
  onOpenLeg?: (legId: string) => void;
  /** "Try again" after a board load timed out. */
  onRetryBoard?: (legId: string) => void;
}

const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });

function weekday(isoDate: string): string {
  return WEEKDAY.format(new Date(`${isoDate}T00:00:00Z`));
}

function stopsText(stops: number, airports: string[] = []): string {
  if (stops <= 0) return 'nonstop';
  const where = airports.length > 0 ? ` in ${airports.join(', ')}` : '';
  return `${stops} stop${stops === 1 ? '' : 's'}${where}`;
}

function timesText(option: Pick<LegOption, 'departure_time' | 'arrival_time'>): string | null {
  if (!option.departure_time || !option.arrival_time) return null;
  return `${clockLabel(option.departure_time)} to ${clockLabel(option.arrival_time)}`;
}

/** The row's second line: the shown flight's times and stops. */
function detailText(leg: TripLegDetail, state: LegRowState): string | null {
  if (state === 'pending' || state === 'no_price' || state === 'failed' || state === 'pick_not_listed') return null;
  const options = leg.board?.options ?? [];
  const shown = leg.picked_key ? options.find((o) => o.key === leg.picked_key) : options[0];
  if (!shown) return null;
  return [timesText(shown), stopsText(shown.stops, shown.stop_airports ?? [])].filter(Boolean).join(', ');
}

/** The row's price: the leg's ticket price, or a status word where it goes. */
function rowPrice(ticket: TripTicketOut | undefined, state: LegRowState): string | null {
  if (state === 'pricing') return 'Pricing';
  if (state !== 'picked' && state !== 'cheapest' && state !== 'stale_return') return null;
  return ticket?.price != null ? formatMoneyString(ticket.price) : null;
}

function LinkButton({
  label,
  onPress,
  disabled,
  testID,
}: Readonly<{ label: string; onPress: () => void; disabled?: boolean; testID?: string }>): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={8}
      style={disabled ? styles.dim : null}
    >
      <Text style={[styles.link, { color: tokens.color.ink, fontFamily: tokens.font[800] }]}>{label}</Text>
    </Pressable>
  );
}

/** One row per flight; opening a row shows its options to pick from, inline. */
export function LegRows({
  trip,
  busyLegId,
  onPick,
  onGrouping,
  onRetry,
  boardLoads = {},
  onOpenLeg,
  onRetryBoard,
}: Readonly<LegRowsProps>): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const [openLegId, setOpenLegId] = React.useState<string | null>(null);
  const legs = trip.legs ?? [];
  const tickets = trip.tickets ?? [];
  const flightsBought = (trip.purchases ?? []).some((p) => p.kind === 'flight');
  const muted = { color: c.muted, fontFamily: tokens.font[500] };
  const strong = { color: c.ink, fontFamily: tokens.font[800] };

  return (
    <View testID="leg-rows" style={styles.list}>
      {legs.map((leg) => {
        const ticket = tickets.find((t) => t.id === leg.ticket_id);
        const state = legRowState(leg, ticket, flightsBought);
        const ticketLegs = ticket?.leg_ids ?? [];
        const outbound =
          ticketLegs.length === 2 && ticketLegs[1] === leg.id ? legs.find((l) => l.id === ticketLegs[0]) : undefined;
        const summary = rowSummary(leg, state, outbound?.picked_label);
        const detail = detailText(leg, state);
        const price = rowPrice(ticket, state);
        const tag = ticket && state !== 'bought' ? providerTag(ticket) : null;
        const canOpen = state !== 'bought';
        const open = canOpen && openLegId === leg.id;
        const options = leg.board?.options ?? [];
        const busy = busyLegId === leg.id;
        const grouping = groupingAction(ticket);
        const date = formatShortDate(leg.depart_date);
        const boardLoad = boardLoads[leg.id];

        return (
          <View
            key={leg.id}
            style={[
              styles.frame,
              { borderColor: open ? c.ink : c.line, borderRadius: tokens.radius.panel, backgroundColor: c.surface },
            ]}
          >
            <Pressable
              testID={`leg-row-${leg.position}`}
              accessibilityRole="button"
              accessibilityLabel={`${weekday(leg.depart_date)} ${date}, ${leg.origin} to ${leg.destination}. ${summary}${price ? `, ${price}` : ''}`}
              accessibilityState={{ expanded: open, disabled: !canOpen }}
              onPress={() => {
                if (!canOpen) return;
                setOpenLegId(open ? null : leg.id);
                if (!open) onOpenLeg?.(leg.id);
              }}
              style={styles.row}
            >
              <View style={styles.when}>
                <Text style={[styles.small, muted]}>{weekday(leg.depart_date)}</Text>
                <Text style={[styles.body, strong]}>{date}</Text>
              </View>
              <View style={styles.main}>
                <View style={styles.codes}>
                  <Text style={[styles.code, { color: c.ink, fontFamily: tokens.font[900] }]}>{leg.origin}</Text>
                  <ArrowRight size={16} strokeWidth={3} color={c.ink} />
                  <Text style={[styles.code, { color: c.ink, fontFamily: tokens.font[900] }]}>{leg.destination}</Text>
                </View>
                <View style={styles.line}>
                  <Text style={[styles.body, styles.flex, strong]}>{summary}</Text>
                  {price ? <Text style={[styles.body, strong]}>{price}</Text> : null}
                </View>
                {detail || tag ? (
                  <View style={styles.line}>
                    <Text style={[styles.small, styles.flex, muted]}>{detail ?? ''}</Text>
                    {tag ? <Text style={[styles.small, muted]}>{tag}</Text> : null}
                  </View>
                ) : null}
              </View>
              {canOpen ? (
                <View style={open ? styles.flip : null}>
                  <ChevronDown size={20} color={open ? c.ink : c.muted} />
                </View>
              ) : (
                <View style={styles.chevronSpace} />
              )}
            </Pressable>

            {(state === 'failed' || state === 'pending') && ticketLegs[0] === leg.id ? (
              <View style={[styles.footer, { borderTopColor: c.line }]}>
                <View style={styles.flex} />
                <LinkButton label="Try again" onPress={onRetry} />
              </View>
            ) : null}

            {open ? (
              <View style={[styles.board, { borderTopColor: c.line }]}>
                <View
                  accessibilityRole="radiogroup"
                  accessibilityLabel={`Flights from ${leg.origin} to ${leg.destination} on ${date}`}
                >
                  <View style={styles.boardHead}>
                    <Text style={[styles.small, muted]}>
                      {options.length} {options.length === 1 ? 'flight' : 'flights'}
                    </Text>
                    {ticket ? <Text style={[styles.small, muted]}>{priceColumnLabel(ticket, leg, leg.board ?? null)}</Text> : null}
                  </View>
                  {boardLoad === 'loading' ? (
                    <View testID={`leg-board-loading-${leg.position}`} accessibilityLiveRegion="polite" style={styles.loading}>
                      <ActivityIndicator color={c.ink} />
                      <Text style={[styles.small, styles.flex, muted]}>{FINDING_FLIGHTS}</Text>
                    </View>
                  ) : null}
                  {boardLoad === 'timed_out' ? (
                    <View
                      testID={`leg-board-failed-${leg.position}`}
                      accessible
                      accessibilityLabel={BOARD_LOAD_FAILED}
                      style={styles.loading}
                    >
                      <Text style={[styles.small, muted]}>{"Couldn't load flights."}</Text>
                      <LinkButton label="Try again" onPress={() => onRetryBoard?.(leg.id)} />
                    </View>
                  ) : null}
                  {options.length === 0 && !boardLoad ? (
                    <Text style={[styles.small, styles.empty, muted]}>Checking prices</Text>
                  ) : null}
                  {options.map((option, index) => {
                    const picked = option.key === leg.picked_key;
                    const meta = [
                      option.label,
                      stopsText(option.stops, option.stop_airports ?? []),
                      option.duration_minutes ? durationLabel(option.duration_minutes) : null,
                    ]
                      .filter(Boolean)
                      .join(', ');
                    return (
                      <Pressable
                        key={option.key}
                        testID={`leg-option-${leg.position}-${index}`}
                        accessibilityRole="radio"
                        accessibilityLabel={`${timesText(option) ?? option.label}, ${meta}, ${formatMoneyString(option.price)}`}
                        accessibilityState={{ checked: picked, disabled: busy }}
                        onPress={() => {
                          if (!busy && !picked) onPick(leg.id, option.key);
                        }}
                        style={[
                          styles.option,
                          index > 0 ? { borderTopWidth: 2, borderTopColor: c.line } : null,
                          busy ? styles.dim : null,
                        ]}
                      >
                        <OfferRadio selected={picked} />
                        <View style={styles.flex}>
                          <View style={styles.optionTop}>
                            <Text style={[styles.body, strong]}>{timesText(option) ?? option.label}</Text>
                            {picked ? <PickTag /> : null}
                          </View>
                          <Text style={[styles.small, muted]}>{meta}</Text>
                        </View>
                        <Text style={[styles.amount, { color: c.ink, fontFamily: tokens.font[800] }]}>
                          {formatMoneyString(option.price)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                {leg.picked_key || grouping ? (
                  <View style={[styles.footer, styles.boardFooter, { borderTopColor: c.line }]}>
                    {leg.picked_key ? (
                      <LinkButton
                        testID={`leg-track-cheapest-${leg.position}`}
                        label="Track the cheapest"
                        disabled={busy}
                        onPress={() => onPick(leg.id, null)}
                      />
                    ) : (
                      <View />
                    )}
                    {grouping ? (
                      <LinkButton
                        testID={`leg-book-separately-${leg.position}`}
                        label={grouping === 'join' ? 'Book with the other flights' : 'Book this flight separately'}
                        disabled={busy}
                        onPress={() => onGrouping(leg.id, grouping === 'split')}
                      />
                    ) : null}
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 10 },
  frame: { borderWidth: 2, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12 },
  when: { width: 52 },
  main: { flex: 1, gap: 2 },
  codes: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  code: { fontSize: 22, letterSpacing: -0.2 },
  line: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  flex: { flex: 1 },
  body: { fontSize: 15, lineHeight: 20 },
  small: { fontSize: 13.5, lineHeight: 18 },
  amount: { fontSize: 17 },
  flip: { transform: [{ rotate: '180deg' }] },
  chevronSpace: { width: 20 },
  board: { borderTopWidth: 2, paddingHorizontal: 14, paddingTop: 4, paddingBottom: 12 },
  boardHead: { flexDirection: 'row', justifyContent: 'space-between', paddingTop: 8, paddingBottom: 2 },
  empty: { paddingVertical: 12 },
  loading: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, minHeight: 48 },
  optionTop: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  footer: { flexDirection: 'row', alignItems: 'center', borderTopWidth: 2, paddingHorizontal: 14, paddingVertical: 10 },
  boardFooter: {
    paddingHorizontal: 0,
    paddingBottom: 0,
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    columnGap: 16,
    rowGap: 8,
  },
  link: { fontSize: 14.5, textDecorationLine: 'underline' },
  dim: { opacity: 0.5 },
});
