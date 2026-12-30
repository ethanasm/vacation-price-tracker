import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { ArrowRight, ChevronDown } from '@/lib/icons';
import { useTheme } from '@/lib/theme';
import { airlineName, clockLabel, durationLabel, formatMoneyString } from '@/lib/aurora';
import { formatShortDate } from '@/lib/pair-verdict';
import {
  arrivalDays,
  carrierNames,
  fareText,
  listNote,
  groupingAction,
  itinerarySteps,
  layoverText,
  legRowState,
  otherDay,
  optionCarriers,
  boardLoadText,
  compareText,
  ONE_WAY_LOADING_TEXT,
  pricingListText,
  separateFare,
  optionGroups,
  priceOnRow,
  providerTag,
  rowSummary,
  shownOption,
  ticketHeading,
  ticketPriceShown,
  TRACK_TWO_TICKETS_TEXT,
  twoTicketNote,
  type FlightSegment,
  type LegOption,
  type LegRowState,
  type TripLegDetail,
  type TripTicketOut,
} from '@/lib/leg-board';
import { AirlineChip, AirlineChipPair } from './airline-chip';
import { OfferRadio, PickTag } from './offer-row-parts';

export interface LegRowsTrip {
  legs?: TripLegDetail[];
  tickets?: TripTicketOut[];
  purchases?: { kind: string }[];
}

export interface LegRowsProps {
  trip: LegRowsTrip;
  /** The leg whose pick or grouping is being saved: every option is locked until it is. */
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
  /** Tickets whose legs' one-way fares are being listed, by ticket id. */
  oneWayLoading?: Readonly<Record<string, boolean>>;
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

/** The arrival time, with "+1" when it lands on another day. */
function arrivalText(departure: string, arrival: string): string {
  return [clockLabel(arrival), arrivalDays(departure, arrival)].filter(Boolean).join(' ');
}

function timesText(option: Pick<LegOption, 'departure_time' | 'arrival_time'>): string | null {
  if (!option.departure_time || !option.arrival_time) return null;
  return `${clockLabel(option.departure_time)} to ${arrivalText(option.departure_time, option.arrival_time)}`;
}

/** Keeps a piece of the flight line whole: the line wraps between pieces, never inside a time. */
const keepWhole = (text: string): string => text.replaceAll(' ', '\u00A0');

/** The shown flight's times and stops, after its name on the row's one line. */
/**
 * The row's logos come from the flight it describes. A stale return's summary
 * names the outbound it is updating for, and a bought row with no pick names no
 * flight, so neither shows a flight's logos or details.
 */
function showsFlight(leg: TripLegDetail, state: LegRowState): boolean {
  if (state === 'bought') return Boolean(leg.picked_key);
  return !['pending', 'no_price', 'no_fare', 'failed', 'pick_not_listed', 'not_on_one_ticket', 'stale_return'].includes(state);
}

function detailParts(leg: TripLegDetail, state: LegRowState): string[] {
  if (!showsFlight(leg, state) || state === 'bought') return [];
  const shown = shownOption(leg);
  if (!shown) return [];
  return [timesText(shown), stopsText(shown.stops, shown.stop_airports ?? [])].filter((part): part is string => Boolean(part));
}

/** The carriers' logos: one tile, or two overlapped (smaller) for a mixed itinerary. */
function Carriers({ codes, size }: Readonly<{ codes: string[]; size: number }>): React.JSX.Element | null {
  if (codes.length === 0) return null;
  return codes.length > 1 ? (
    <AirlineChipPair codes={codes} size={Math.round(size * 0.8)} />
  ) : (
    <AirlineChip code={codes[0]} size={size} />
  );
}

/** A price, or "Pricing" in its place while the ticket is being priced. */
function priceText(shown: 'price' | 'pricing' | null, price: string | null | undefined): string | null {
  if (shown === 'pricing') return 'Pricing';
  if (shown !== 'price' || price == null) return null;
  return formatMoneyString(price);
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

/** One end of a flight: "MUC 4:45p Sat", from what is known of it. */
function segmentEnd(airport: string | null | undefined, time: string | null | undefined, legDate: string): string {
  return [airport, time ? clockLabel(time) : null, otherDay(time, legDate)].filter(Boolean).join(' ');
}

/** The route of one flight, shown and spoken, or null when neither end is known. */
function segmentRoute(segment: FlightSegment, legDate: string): { shown: string; spoken: string } | null {
  const from = segmentEnd(segment.departure_airport, segment.departure_time, legDate);
  const to = segmentEnd(segment.arrival_airport, segment.arrival_time, legDate);
  if (from && to) return { shown: `${keepWhole(from)} → ${keepWhole(to)}`, spoken: `${from} to ${to}` };
  const one = from ? `From ${from}` : to ? `To ${to}` : null;
  return one ? { shown: keepWhole(one), spoken: one } : null;
}

/**
 * An option's flights, one quiet line each, with the layover between them. The flight
 * numbers keep one column and the layover sits under the route.
 */
function OptionFlights({
  option,
  legDate,
  testID,
}: Readonly<{ option: LegOption; legDate: string; testID: string }>): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  return (
    <View testID={testID} style={styles.flights}>
      {itinerarySteps(option).map((step, i) => {
        if (step.kind === 'layover') {
          return (
            <Text key={`layover-${i}`} style={[styles.small, styles.layover, { color: c.muted, fontFamily: tokens.font[500] }]}>
              {layoverText(step)}
            </Text>
          );
        }
        const seg = step.segment;
        const flight = seg.flight_number ?? seg.carrier_code ?? '';
        const route = segmentRoute(seg, legDate);
        return (
          <View
            key={`flight-${i}`}
            accessible
            accessibilityLabel={route ? `${flight}, ${route.spoken}` : flight}
            style={styles.flight}
          >
            <Text style={[styles.small, styles.flightNumber, { color: c.ink, fontFamily: tokens.font[700] }]}>{flight}</Text>
            {route ? (
              <Text style={[styles.small, styles.flex, { color: c.ink, fontFamily: tokens.font[500] }]}>{route.shown}</Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/** One row per flight; opening a row shows its options to pick from, inline, each with its flights on request. */
export function LegRows({
  trip,
  busyLegId,
  onPick,
  onGrouping,
  onRetry,
  boardLoads = {},
  onOpenLeg,
  onRetryBoard,
  oneWayLoading = {},
}: Readonly<LegRowsProps>): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const [openLegId, setOpenLegId] = React.useState<string | null>(null);
  // The one option showing its flights, as "<leg id>:<option key>". Options start collapsed.
  const [flightsOf, setFlightsOf] = React.useState<string | null>(null);
  const legs = trip.legs ?? [];
  const tickets = trip.tickets ?? [];
  const flightsBought = (trip.purchases ?? []).some((p) => p.kind === 'flight');
  const muted = { color: c.muted, fontFamily: tokens.font[500] };
  const strong = { color: c.ink, fontFamily: tokens.font[800] };
  const stateOf = (leg: TripLegDetail) =>
    legRowState(
      leg,
      tickets.find((t) => t.id === leg.ticket_id),
      flightsBought,
    );
  // A ticket for several flights is one price: it is shown once, over the rows.
  // The heading stays without a price, so the legs still read as booked together.
  const shared = flightsBought
    ? []
    : tickets
        .filter((ticket) => !priceOnRow(ticket))
        .map((ticket) => {
          const ticketLegs = legs.filter((leg) => leg.ticket_id === ticket.id);
          return { ticket, price: priceText(ticketPriceShown(ticket, ticketLegs.map(stateOf)), ticket.price) };
        });

  return (
    <View testID="leg-rows" style={styles.list}>
      {shared.map(({ ticket, price }) => {
        const heading = ticketHeading(ticket, legs);
        const tag = price && price !== 'Pricing' ? providerTag(ticket) : null;
        const two = twoTicketNote(ticket, formatMoneyString, airlineName);
        const fare = fareText(ticket, formatMoneyString);
        return (
          <View key={ticket.id} style={styles.list}>
            <View
              testID={`ticket-price-${ticket.position}`}
              accessible
              accessibilityLabel={[heading, price, fare, tag].filter(Boolean).join(', ')}
              style={styles.ticket}
            >
              <View style={styles.flex}>
                <Text style={[styles.small, muted]}>{heading}</Text>
                {fare ? (
                  <Text testID={`ticket-fare-${ticket.position}`} style={[styles.small, muted]}>
                    {fare}
                  </Text>
                ) : null}
              </View>
              {price ? (
                <View style={styles.ticketPrice}>
                  <Text style={[styles.amount, price === 'Pricing' ? muted : strong]}>{price}</Text>
                  {tag ? <Text style={[styles.small, muted]}>{tag}</Text> : null}
                </View>
              ) : null}
            </View>
            {two ? (
              <View
                testID={`two-tickets-${ticket.position}`}
                style={[
                  styles.frame,
                  styles.twoTickets,
                  { borderColor: c.line, borderRadius: tokens.radius.panel, backgroundColor: c.surface },
                ]}
              >
                <View accessible accessibilityLabel={`${two.headline}. ${two.detail}`}>
                  <Text style={[styles.body, strong]}>{two.headline}</Text>
                  <Text style={[styles.small, muted]}>{two.detail}</Text>
                </View>
                <LinkButton
                  testID={`track-two-tickets-${ticket.position}`}
                  label={TRACK_TWO_TICKETS_TEXT}
                  disabled={busyLegId !== null}
                  onPress={() => onGrouping(two.legId, true)}
                />
              </View>
            ) : null}
          </View>
        );
      })}
      {legs.map((leg) => {
        const ticket = tickets.find((t) => t.id === leg.ticket_id);
        const state = stateOf(leg);
        const ticketLegs = ticket?.leg_ids ?? [];
        const outbound =
          ticketLegs.length === 2 && ticketLegs[1] === leg.id ? legs.find((l) => l.id === ticketLegs[0]) : undefined;
        const carriers = showsFlight(leg, state) ? optionCarriers(shownOption(leg)) : [];
        const summary = rowSummary(leg, state, outbound?.picked_label, carrierNames(carriers, airlineName));
        const detail = detailParts(leg, state);
        const price = !flightsBought && priceOnRow(ticket) ? priceText(ticketPriceShown(ticket, [state]), ticket?.price) : null;
        const fare = !flightsBought && priceOnRow(ticket) ? fareText(ticket, formatMoneyString) : null;
        const note = listNote(ticket);
        const canOpen = state !== 'bought';
        const open = canOpen && openLegId === leg.id;
        const options = leg.board?.options ?? [];
        const groups = ticket ? optionGroups(ticket, leg, leg.board ?? null) : [{ label: '', priceLabel: '', separate: false, options }];
        // The one-way search has listed this leg's flights; only the one-ticket prices are still coming.
        const listed = groups.some((group) => group.separate);
        // One save at a time: two answers could land out of order.
        const busy = busyLegId !== null;
        const grouping = groupingAction(ticket);
        const date = formatShortDate(leg.depart_date);
        const boardLoad = boardLoads[leg.id];
        // This list was priced for another pick: it is the old one until the new prices land.
        const updating = pricingListText(leg, ticket, outbound?.picked_label);
        const findingSeparate = Boolean(ticket && oneWayLoading[ticket.id]) && !leg.board?.one_way_listed;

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
              accessibilityLabel={`${weekday(leg.depart_date)} ${date}, ${leg.origin} to ${leg.destination}. ${[summary, ...detail].join(', ')}${price ? `. ${price}` : ''}${fare ? `. ${fare}` : ''}`}
              accessibilityState={{ expanded: open, disabled: !canOpen }}
              onPress={() => {
                if (!canOpen) return;
                setOpenLegId(open ? null : leg.id);
                if (!open) onOpenLeg?.(leg.id);
              }}
              style={styles.row}
            >
              <View style={styles.main}>
                <View style={styles.when}>
                  <Carriers codes={carriers} size={20} />
                  <Text style={[styles.small, muted]}>
                    {weekday(leg.depart_date)}, <Text style={strong}>{date}</Text>
                  </Text>
                </View>
                <View style={styles.codes}>
                  <Text style={[styles.code, { color: c.ink, fontFamily: tokens.font[900] }]}>{leg.origin}</Text>
                  <ArrowRight size={16} strokeWidth={3} color={c.ink} />
                  <Text style={[styles.code, { color: c.ink, fontFamily: tokens.font[900] }]}>{leg.destination}</Text>
                </View>
                <Text testID={`leg-flight-${leg.position}`} style={[styles.small, muted]}>
                  <Text style={{ color: c.ink, fontFamily: tokens.font[600] }}>{summary}</Text>
                  {detail.map((part) => `, ${keepWhole(part)}`).join('')}
                </Text>
                {fare ? (
                  <Text testID={`leg-fare-${leg.position}`} style={[styles.small, muted]}>
                    {fare}
                  </Text>
                ) : null}
              </View>
              {price ? <Text style={[styles.body, price === 'Pricing' ? muted : strong]}>{price}</Text> : null}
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
                <LinkButton label={state === 'pending' ? 'Check now' : 'Try again'} onPress={onRetry} />
              </View>
            ) : null}
            {state === 'not_on_one_ticket' && grouping === 'split' && !ticket?.two_tickets ? (
              <View style={[styles.footer, { borderTopColor: c.line }]}>
                <View style={styles.flex} />
                <LinkButton
                  testID={`leg-book-alone-${leg.position}`}
                  label="Book it separately"
                  disabled={busy}
                  onPress={() => onGrouping(leg.id, true)}
                />
              </View>
            ) : null}

            {open ? (
              <View style={[styles.board, { borderTopColor: c.line }]}>
                <View
                  accessibilityRole="radiogroup"
                  accessibilityLabel={`Flights from ${leg.origin} to ${leg.destination} on ${date}`}
                >
                  {boardLoad === 'loading' ? (
                    <View testID={`leg-board-loading-${leg.position}`} accessibilityLiveRegion="polite" style={styles.loading}>
                      <ActivityIndicator color={c.ink} />
                      <Text style={[styles.small, styles.flex, muted]}>{boardLoadText('loading', listed)}</Text>
                    </View>
                  ) : null}
                  {!boardLoad && (updating || findingSeparate) ? (
                    <View testID={`leg-board-updating-${leg.position}`} accessibilityLiveRegion="polite" style={styles.loading}>
                      <ActivityIndicator color={c.ink} />
                      <Text style={[styles.small, styles.flex, muted]}>{updating ?? ONE_WAY_LOADING_TEXT}</Text>
                    </View>
                  ) : null}
                  {boardLoad === 'timed_out' ? (
                    <View
                      testID={`leg-board-failed-${leg.position}`}
                      accessible
                      accessibilityLabel={`${boardLoadText('failed', listed)} Try again`}
                      style={styles.loading}
                    >
                      <Text style={[styles.small, muted]}>{boardLoadText('failed', listed)}</Text>
                      <LinkButton label="Try again" onPress={() => onRetryBoard?.(leg.id)} />
                    </View>
                  ) : null}
                  {note && options.length > 0 ? <Text style={[styles.small, styles.empty, muted]}>{note}</Text> : null}
                  {groups.map((group) => (
                    <View
                      key={group.label}
                      testID={`leg-board-group-${leg.position}-${group.separate ? 'separate' : 'ticket'}`}
                      role="group"
                      accessibilityLabel={group.label}
                      accessibilityState={{ busy: updating !== null }}
                      style={updating ? styles.dim : null}
                    >
                      <View style={styles.boardHead}>
                        <Text style={[styles.small, muted]}>{group.label}</Text>
                        {ticket ? <Text style={[styles.small, muted]}>{group.priceLabel}</Text> : null}
                      </View>
                      {group.options.length === 0 && !boardLoad ? (
                        <Text style={[styles.small, styles.empty, muted]}>Checking prices</Text>
                      ) : null}
                      {group.options.map((option, groupIndex) => {
                        const index = options.indexOf(option);
                        const picked = option.key === leg.picked_key;
                        const codes = optionCarriers(option);
                        const airline = carrierNames(codes, airlineName);
                        const meta = [
                          option.label,
                          stopsText(option.stops, option.stop_airports ?? []),
                          option.duration_minutes ? durationLabel(option.duration_minutes) : null,
                        ]
                          .filter((part): part is string => Boolean(part))
                          .map(keepWhole)
                          .join(', ');
                        const flightsKey = `${leg.id}:${option.key}`;
                        // A nonstop's one flight is already the option itself, so only connections open.
                        const hasFlights = (option.segments ?? []).length > 1;
                        const showFlights = hasFlights && flightsOf === flightsKey;
                        const pick = () => {
                          if (!busy && !picked) onPick(leg.id, option.key);
                        };
                        const two = group.separate && ticket ? separateFare(option, ticket) : null;
                        const shownPrice = formatMoneyString(two ? String(two.total) : option.price);
                        const twoLine = two
                          ? `${formatMoneyString(option.price)} plus ${formatMoneyString(String(two.otherFare))} for your other flight${
                              two.difference != null
                                ? `. ${compareText(two.difference, formatMoneyString(String(Math.abs(two.difference))))}`
                                : ''
                            }`
                          : null;
                        const kindText = group.separate ? (two ? ' for both flights on two tickets' : ' one way, sold separately') : '';
                        return (
                          <View key={option.key} style={groupIndex > 0 ? { borderTopWidth: 2, borderTopColor: c.line } : null}>
                          <View style={styles.optionRow}>
                          <Pressable
                            testID={`leg-option-${leg.position}-${index}`}
                            accessibilityRole="radio"
                            accessibilityLabel={`${timesText(option) ?? option.label}, ${airline ? `${airline} ` : ''}${meta}, ${shownPrice}${kindText}${twoLine ? `. ${twoLine}` : ''}`}
                            accessibilityState={{ checked: picked, disabled: busy }}
                            onPress={pick}
                            style={styles.option}
                          >
                            <OfferRadio selected={picked} />
                            <View style={styles.optionLogo}>
                              <Carriers codes={codes} size={32} />
                            </View>
                            <View style={styles.flex}>
                              <View style={styles.optionTop}>
                                <Text style={[styles.body, strong]}>
                                  {option.departure_time && option.arrival_time
                                    ? `${keepWhole(clockLabel(option.departure_time))} to ${keepWhole(arrivalText(option.departure_time, option.arrival_time))}`
                                    : option.label}
                                </Text>
                                {picked ? <PickTag /> : null}
                              </View>
                              <Text testID={`leg-option-meta-${leg.position}-${index}`} style={[styles.small, muted]}>
                                {airline ? <Text style={{ color: c.ink, fontFamily: tokens.font[600] }}>{`${airline} `}</Text> : null}
                                {meta}
                              </Text>
                              {twoLine ? (
                                <Text testID={`leg-option-two-tickets-${leg.position}-${index}`} style={[styles.small, muted]}>
                                  {twoLine}
                                </Text>
                              ) : null}
                            </View>
                          </Pressable>
                          <View style={styles.optionEnd}>
                            {/* The radio already says the price; this copy is a wider target for a tap. */}
                            <Text
                              accessible={false}
                              importantForAccessibility="no"
                              onPress={pick}
                              style={[styles.amount, { color: c.ink, fontFamily: tokens.font[800] }]}
                            >
                              {shownPrice}
                            </Text>
                            {hasFlights ? (
                              <Pressable
                                testID={`leg-option-flights-toggle-${leg.position}-${index}`}
                                accessibilityRole="button"
                                accessibilityLabel={`${showFlights ? 'Hide' : 'Show'} flights of ${option.label}`}
                                accessibilityState={{ expanded: showFlights }}
                                onPress={() => setFlightsOf(showFlights ? null : flightsKey)}
                                hitSlop={10}
                                style={styles.flightsToggle}
                              >
                                <View style={showFlights ? styles.flip : null}>
                                  <ChevronDown size={18} color={c.muted} />
                                </View>
                              </Pressable>
                            ) : null}
                          </View>
                          </View>
                          {showFlights ? (
                            <OptionFlights
                              option={option}
                              legDate={leg.depart_date}
                              testID={`leg-option-flights-${leg.position}-${index}`}
                            />
                          ) : null}
                          </View>
                        );
                      })}
                    </View>
                  ))}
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
  main: { flex: 1, gap: 2 },
  codes: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  code: { fontSize: 22, lineHeight: 27, letterSpacing: -0.2 },
  when: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  optionLogo: { width: 52 },
  ticket: { flexDirection: 'row', alignItems: 'baseline', gap: 16, paddingHorizontal: 2 },
  ticketPrice: { alignItems: 'flex-end' },
  twoTickets: { alignItems: 'flex-start', gap: 8, paddingHorizontal: 14, paddingVertical: 12 },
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
  optionRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  option: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, minHeight: 48 },
  optionEnd: { alignItems: 'flex-end' },
  flightsToggle: { width: 28, height: 24, alignItems: 'center', justifyContent: 'center', marginRight: -5 },
  optionTop: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  // Under the logo: past the radio (22) and its gap (10). The flight numbers keep one column.
  flights: { gap: 4, paddingLeft: 32, paddingBottom: 12 },
  flight: { flexDirection: 'row', gap: 10 },
  flightNumber: { width: 58 },
  layover: { paddingLeft: 68 },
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
