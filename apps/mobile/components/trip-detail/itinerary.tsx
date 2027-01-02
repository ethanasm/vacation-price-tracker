import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { ArrowRight, Bed, ChevronDown, ChevronRight, ChevronUp, type LucideIcon, Plane } from '@/lib/icons';
import { airlineName, durationLabel, type HotelOffer } from '@/lib/aurora';
import {
  carrierNames,
  groupingAction,
  optionCarriers,
  type TripLegDetail,
  type TripTicketOut,
} from '@/lib/leg-board';
import { formatShortDate } from '@/lib/pair-verdict';
import { useTheme } from '@/lib/theme';
import {
  breakfastLine,
  CANCELLATION_UNKNOWN,
  daySpan,
  formatPrice,
  hotelFacts,
  legView,
  type LegView,
  type PriceMove,
  quote,
  stopsLine,
  ticketTitle,
} from '@/lib/trip-board';
import type { FocusTarget } from './focus';
import { OptionFlights } from './option-flights';
import { T } from './text';
import { useBoardLayout } from './use-board-layout';

/** A side's or ticket's heading: what it is, its price, and how that moved. */
export function Group({
  title,
  icon: Icon,
  price,
  cents = false,
  paid,
  waiting = false,
  move = null,
  since = null,
  children,
}: {
  title: string;
  icon: LucideIcon;
  price: number | string | null;
  /** Show the price to the cent: it nearly equals the alert. */
  cents?: boolean;
  /** What a bought side cost, to the cent, in place of a price. */
  paid?: string;
  waiting?: boolean;
  move?: PriceMove | null;
  since?: string | null;
  children: React.ReactNode;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const { by } = useBoardLayout();
  const size = by(18.6, 19.5, 23.2, 23.4);
  const tile = by(26, 34, 34, 34);
  const moved = move !== null && !waiting && price !== null ? move : null;
  return (
    <View>
      <View style={[styles.head, { borderBottomColor: c.soft, paddingBottom: by(9, 15, 15, 15) }]}>
        <View style={[styles.inline, styles.shrink, { gap: by(8, 8, 8, 12) }]}>
          <View style={[styles.mode, { width: tile, height: tile, borderRadius: by(6, 8, 8, 8), backgroundColor: c.sign }]}>
            <Icon size={by(17, 21, 21, 21)} color={c.signInk} />
          </View>
          <T size={size} weight={800} line={1.2} tracking={-0.02} accessibilityRole="header" style={styles.shrink}>
            {title}
          </T>
        </View>
        <View
          accessible
          accessibilityLabel={
            waiting
              ? 'Checking'
              : [paid ?? quote(price, cents), moved ? `${moved.spoken}${since ? ` since ${since}` : ''}` : null]
                  .filter(Boolean)
                  .join(', ')
          }
          style={[styles.inline, styles.cost]}
        >
          {waiting ? (
            <Pill text="Checking" />
          ) : (
            <T size={size} weight={800} line={1.2} tracking={-0.02}>
              {paid ?? quote(price, cents)}
            </T>
          )}
          {moved ? <Pill text={moved.text} direction={moved.direction} /> : null}
        </View>
      </View>
      {children}
    </View>
  );
}

function Pill({ text, direction = 'flat' }: { text: string; direction?: PriceMove['direction'] }): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { by } = useBoardLayout();
  const [back, ink] = ({ up: ['holdBg', 'hold'], down: ['goBg', 'go'], flat: ['surfaceAlt', 'muted'] } as const)[direction];
  return (
    <View style={[styles.pill, { backgroundColor: c[back], paddingHorizontal: by(5, 8, 8, 8) }]}>
      <T size={by(13.4, 15, 15, 15)} weight={700} c={ink} line={1.2}>
        {text}
      </T>
    </View>
  );
}

/** One flight or stay: press it for its rules, or Compare for the others. */
function Row({
  id,
  name,
  spoken,
  title,
  children,
  compare,
  details,
  last,
  compareOnTop = false,
  focus,
  onOpened,
}: {
  id: string;
  /** The row in words, for the Compare button: "SFO to MUC, Sep 18". */
  name: string;
  /** All of the row in words. */
  spoken: string;
  title: (chevron: React.ReactNode, top: object) => React.ReactNode;
  children: React.ReactNode;
  compare: { label: string; count: number | null; waiting: boolean; onOpen: (opener: string) => void } | null;
  details: React.ReactNode;
  last: boolean;
  /** On a phone, Compare shares the title's line so the facts get the full width. */
  compareOnTop?: boolean;
  focus: FocusTarget;
  /** The details opened: bring the row into view. */
  onOpened: (row: React.ComponentRef<typeof View> | null) => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { by, shape, stackedRows } = useBoardLayout();
  const [open, setOpen] = React.useState(false);
  const segment = React.useRef<React.ComponentRef<typeof View>>(null);
  const phone = shape === 'phone';
  const onTop = compareOnTop && phone && !stackedRows;
  const Chevron = open ? ChevronUp : ChevronDown;
  const opener = `compare-${id}`;
  const words = compare ? `${compare.label}${compare.count !== null ? ` ${compare.count}` : ''}` : '';
  return (
    <View ref={segment} style={last ? null : [styles.segment, { borderBottomColor: c.soft }]}>
      <View style={stackedRows ? null : [styles.row, { gap: by(4, 8, 8, 8) }]}>
        <Pressable
          testID={`row-${id}`}
          accessibilityRole="button"
          accessibilityLabel={spoken}
          accessibilityState={{ expanded: open }}
          onPress={() => {
            setOpen(!open);
            // Once the details have been laid out.
            if (!open) setTimeout(() => onOpened(segment.current), 60);
          }}
          style={({ pressed }) => [
            stackedRows ? null : styles.flex,
            {
              paddingTop: stackedRows ? 14 : by(12, 22, 22, 22),
              paddingBottom: stackedRows ? 4 : by(12, 22, 22, 22),
              opacity: pressed ? 0.7 : 1,
            },
          ]}
        >
          {title(<Chevron size={16} color={c.muted} />, onTop ? styles.underCompare : {})}
          {children}
        </Pressable>
        {compare ? (
          <Pressable
            ref={focus(opener)}
            testID={opener}
            accessibilityRole="button"
            accessibilityLabel={`${words}, ${name}`}
            accessibilityState={{ disabled: compare.waiting }}
            disabled={compare.waiting}
            onPress={() => compare.onOpen(opener)}
            style={({ pressed }) => [
              styles.compare,
              phone ? null : [styles.boxed, { borderColor: c.soft, paddingHorizontal: by(0, 8, 12, 13) }],
              onTop ? styles.onTop : null,
              stackedRows ? styles.under : null,
              { opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <T size={by(14, 14, 16, 15.4)} weight={700} c={compare.waiting ? 'muted' : 'blue'}>
              {words}
            </T>
            {phone || compare.waiting ? null : <ChevronRight size={15} color={c.blue} />}
          </Pressable>
        ) : null}
      </View>
      {open ? (
        <View
          testID={`details-${id}`}
          style={[
            styles.reveal,
            {
              backgroundColor: c.surfaceAlt,
              marginBottom: by(15, 20, 20, 20),
              paddingVertical: by(15, 17, 17, 17),
              paddingHorizontal: by(15, 20, 20, 20),
            },
          ]}
        >
          {details}
        </View>
      ) : null}
    </View>
  );
}

/** A label and its figure at either end of a line. */
export function Pair({
  label,
  value,
  size = 15.4,
  bold = false,
  sum = false,
  testID,
}: {
  label: string;
  value: string | null;
  size?: number;
  bold?: boolean;
  sum?: boolean;
  testID?: string;
}): React.JSX.Element {
  return (
    <View accessible testID={testID} style={styles.pair}>
      <T size={size} line={1.5} weight={bold || sum ? 800 : 500} style={styles.shrink}>
        {label}
      </T>
      {value ? (
        <T size={size} line={1.5} weight={800}>
          {value}
        </T>
      ) : null}
    </View>
  );
}

function Body(props: { children: React.ReactNode; testID?: string }): React.JSX.Element {
  return <T size={15.4} line={1.55} {...props} />;
}

function Quiet({
  label,
  disabled = false,
  onPress,
}: {
  label: string;
  disabled?: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.quiet, { opacity: disabled ? 0.5 : 1 }]}
    >
      <T size={15} weight={700} c="blue">
        {label}
      </T>
    </Pressable>
  );
}

function Warn({ children }: { children: string }): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <View style={[styles.warn, { backgroundColor: c.holdBg }]}>
      <T size={14.5} weight={700} c="hold">
        {children}
      </T>
    </View>
  );
}

export interface FlightGroupsProps {
  legs: TripLegDetail[];
  tickets: TripTicketOut[];
  cents?: boolean;
  /** The flights' change since the last check. Only one ticket can carry it. */
  move: PriceMove | null;
  since: string | null;
  /** A pick is being saved: its ticket's price is still the last pick's. */
  busyLegId: string | null;
  /** Under the last flight. */
  after?: React.ReactNode;
  focus: FocusTarget;
  onOpened: (row: React.ComponentRef<typeof View> | null) => void;
  onCompare: (legId: string, opener: string) => void;
  onGrouping: (legId: string, separate: boolean) => void;
  onRetry: () => void;
}

export function FlightGroups({
  legs,
  tickets,
  cents = false,
  move,
  since,
  busyLegId,
  after,
  focus,
  onOpened,
  onCompare,
  onGrouping,
  onRetry,
}: FlightGroupsProps): React.JSX.Element {
  const { by } = useBoardLayout();
  return (
    <>
      {tickets.map((ticket, index) => {
        const own = legs.filter((leg) => leg.ticket_id === ticket.id);
        const waiting =
          own.some((leg) => leg.id === busyLegId) || (ticket.status === 'pricing' && ticket.price == null);
        const priced = ticket.status === 'ok' || ticket.status === 'pricing';
        const grouping = groupingAction(ticket);
        return (
          <Group
            key={ticket.id}
            title={ticketTitle(ticket, index, tickets.length)}
            icon={Plane}
            price={priced ? (ticket.price ?? null) : null}
            cents={cents}
            waiting={waiting}
            move={tickets.length === 1 ? move : null}
            since={since}
          >
            {own.map((leg, place) => {
              const view = legView(leg, ticket, airlineName);
              const date = formatShortDate(leg.depart_date);
              const name = `${view.from} to ${view.to}, ${date}`;
              const option = view.option;
              const airline = option ? carrierNames(optionCarriers(option), airlineName) : null;
              const times = view.times;
              return (
                <Row
                  key={leg.id}
                  id={leg.id}
                  last={place === own.length - 1}
                  focus={focus}
                  onOpened={onOpened}
                  name={name}
                  spoken={[
                    name,
                    view.waiting,
                    view.problem,
                    times ? `${times.departs} to ${times.arrives}${times.later ? ` ${times.later}` : ''}` : null,
                    view.facts,
                    view.airportChange ? `Change airports, ${view.airportChange.replace('→', 'to')}` : null,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  title={(chevron) => <Route view={view} date={date} chevron={chevron} />}
                  compare={
                    view.action
                      ? {
                          label: view.action,
                          count: view.actionCount,
                          waiting: busyLegId !== null,
                          onOpen: (opener) => onCompare(leg.id, opener),
                        }
                      : view.state === 'stale_return'
                        ? { label: 'Updating', count: null, waiting: true, onOpen: () => {} }
                        : null
                  }
                  details={
                    <>
                      {option ? (
                        <>
                          <Pair
                            bold
                            label={airline ?? view.facts ?? ''}
                            value={option.duration_minutes ? durationLabel(option.duration_minutes) : null}
                          />
                          <Body>
                            {stopsLine(option)}
                            {times?.later && option.arrival_time ? ` · Arrives ${formatShortDate(option.arrival_time)}` : ''}
                          </Body>
                          {(option.segments ?? []).length > 1 ? (
                            <OptionFlights option={option} legDate={leg.depart_date} />
                          ) : null}
                        </>
                      ) : null}
                      {view.fare ? (
                        <>
                          {option ? <Rule /> : null}
                          <Pair
                            bold
                            label={own.length > 1 ? 'One ticket for these flights' : 'One-way ticket'}
                            value={priced && !waiting ? quote(ticket.price ?? null, cents) : null}
                          />
                          <Body testID={`fare-${leg.id}`}>{view.fare}</Body>
                        </>
                      ) : null}
                      {!option && !view.fare ? (
                        <Body>{view.waiting ?? 'Compare the flights listed to choose another.'}</Body>
                      ) : null}
                      {view.state === 'pending' ? <Quiet label="Check now" onPress={onRetry} /> : null}
                      {grouping ? (
                        <Quiet
                          label={grouping === 'split' ? 'Book this flight separately' : 'Book with the other flights'}
                          disabled={busyLegId !== null}
                          onPress={() => onGrouping(leg.id, grouping === 'split')}
                        />
                      ) : null}
                    </>
                  }
                >
                  {view.waiting ? <Facts>{view.waiting}</Facts> : null}
                  {view.problem ? <Warn>{view.problem}</Warn> : null}
                  {times ? (
                    <View style={[styles.times, { gap: by(5, 7, 7, 7), marginTop: by(3, 6, 6, 6) }]}>
                      <Time>{times.departs}</Time>
                      <Path />
                      <Time>{times.arrives}</Time>
                      {times.later ? (
                        <T size={by(12.9, 14, 16.5, 16.5)} weight={600} c="muted" style={styles.later}>
                          {times.later}
                        </T>
                      ) : null}
                    </View>
                  ) : null}
                  {view.facts ? <Facts>{view.facts}</Facts> : null}
                  {view.airportChange ? <Warn>{`Change airports · ${view.airportChange}`}</Warn> : null}
                </Row>
              );
            })}
            {index === tickets.length - 1 ? after : null}
          </Group>
        );
      })}
    </>
  );
}

function Route({ view, date, chevron }: { view: LegView; date: string; chevron: React.ReactNode }): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { by } = useBoardLayout();
  const size = by(16.6, 17.3, 19.8, 18.2);
  return (
    <View style={[styles.wrap, { columnGap: by(5, 7, 7, 7) }]}>
      <T size={size} weight={800} line={1.29} tracking={-0.015}>
        {view.from}
      </T>
      <ArrowRight size={18} color={c.muted} />
      <T size={size} weight={800} line={1.29} tracking={-0.015}>
        {view.to}
      </T>
      <View style={[styles.legDate, { borderLeftColor: c.soft }]}>
        <T size={by(14.6, 15.4, 16.8, 15.8)} c="muted" weight={600}>
          {date}
        </T>
      </View>
      {chevron}
    </View>
  );
}

function Time({ children }: { children: string }): React.JSX.Element {
  const { by } = useBoardLayout();
  return (
    <T size={by(16.5, 18, 21.1, 21.1)} weight={700} line={1.4} tracking={-0.022}>
      {children}
    </T>
  );
}

function Path(): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { by } = useBoardLayout();
  const line = <View style={[styles.pathLine, { backgroundColor: c.muted }]} />;
  return (
    <View style={[styles.path, { width: by(38, 48, 86, 74) }]}>
      {line}
      <View style={styles.plane}>
        <Plane size={15} color={c.muted} fill={c.muted} />
      </View>
      {line}
    </View>
  );
}

function Facts({ children }: { children: string }): React.JSX.Element {
  const { by } = useBoardLayout();
  return (
    <T size={by(13.8, 15, 16, 15)} line={1.45} c="muted" style={{ marginTop: by(2, 3, 3, 3) }}>
      {children}
    </T>
  );
}

export function Rule(): React.JSX.Element {
  const c = useTheme().tokens.color;
  return <View style={[styles.rule, { backgroundColor: c.soft }]} />;
}

export interface HotelGroupProps {
  hotel: HotelOffer | null;
  /** The saved pick's name, for when the last check didn't list it. */
  pickedName: string | null;
  picked: boolean;
  count: number;
  price: number | null;
  cents?: boolean;
  nights: number;
  stay: { from: string; to: string } | null;
  move: PriceMove | null;
  since: string | null;
  /** Prices for a changed stay are on their way. */
  checking: boolean;
  saving: boolean;
  isRemoving: boolean;
  /** Under the stay. */
  after?: React.ReactNode;
  focus: FocusTarget;
  onOpened: (row: React.ComponentRef<typeof View> | null) => void;
  onCompare: (opener: string) => void;
  /** Null where a hotel can't be taken off the list. */
  onRemove: ((offerKey: string) => void) | null;
}

export function HotelGroup(props: HotelGroupProps): React.JSX.Element {
  const { hotel, pickedName, picked, count, price, cents, nights, stay, move, since, checking, saving, isRemoving } = props;
  const { by } = useBoardLayout();
  const nightsText = `${nights} ${nights === 1 ? 'night' : 'nights'}`;
  const { onRemove } = props;
  const name = hotel?.name ?? pickedName ?? 'Hotel';
  const missing = !hotel && !checking;
  const dates = [
    stay && nights > 0 ? `${daySpan(stay.from, stay.to)} · ${nightsText}` : null,
    price !== null && nights > 0 ? `≈${formatPrice(price / nights)}/night` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const problem = missing ? (count > 0 ? 'Unavailable · Choose another hotel' : 'No hotel price today') : null;
  const facts = hotel ? [hotelFacts(hotel), picked ? null : 'Cheapest'].filter(Boolean).join(' · ') : null;
  const key = hotel?.stable_key;
  return (
    <Group title="Hotel" icon={Bed} price={price} cents={cents} waiting={checking} move={move} since={since}>
      <Row
        id="hotel"
        name="hotels"
        last
        compareOnTop
        focus={props.focus}
        onOpened={props.onOpened}
        spoken={[name, dates, problem, facts].filter(Boolean).join(', ')}
        title={(chevron, top) => (
          <View style={[styles.hotelName, top]}>
            <T size={by(16.6, 20.5, 20.5, 20.5)} weight={800} line={1.29} tracking={-0.015} style={styles.shrink}>
              {name}
            </T>
            {chevron}
          </View>
        )}
        compare={
          count > 0
            ? {
                label: missing ? 'Choose hotel' : 'Compare',
                count: missing ? null : count,
                waiting: saving,
                onOpen: props.onCompare,
              }
            : null
        }
        details={
          hotel ? (
            <>
              <Pair
                bold
                label={hotel.rating ? `${hotel.rating}-star hotel` : 'Stay details'}
                value={nights > 0 ? nightsText : null}
              />
              <Body>{breakfastLine(hotel)}</Body>
              {hotel.description ? <Body>{hotel.description}</Body> : null}
              <Body>{CANCELLATION_UNKNOWN}</Body>
              <Body>Stay total includes taxes and fees.</Body>
              {key && onRemove ? (
                <Quiet label="Stop tracking this hotel" disabled={isRemoving} onPress={() => onRemove(key)} />
              ) : null}
            </>
          ) : (
            <Body>
              {checking ? 'Checking hotel prices for your changes.' : 'Choose another hotel for a trip total.'}
            </Body>
          )
        }
      >
        {dates ? (
          <T size={by(14.6, 16, 16, 16)} line={1.4} style={{ marginTop: by(3, 6, 6, 6) }}>
            {dates}
          </T>
        ) : null}
        {problem ? <Warn>{problem}</Warn> : null}
        {facts ? <Facts>{facts}</Facts> : null}
      </Row>
      {props.after}
    </Group>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  inline: { flexDirection: 'row', alignItems: 'center' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  head: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    rowGap: 6,
    borderBottomWidth: 1,
  },
  cost: { gap: 6, marginLeft: 'auto' },
  mode: { alignItems: 'center', justifyContent: 'center' },
  pill: { paddingTop: 4, paddingBottom: 2, borderRadius: 6 },
  segment: { borderBottomWidth: 1 },
  row: { flexDirection: 'row', alignItems: 'center' },
  hotelName: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  underCompare: { paddingRight: 90 },
  legDate: { marginLeft: 4, paddingLeft: 9, borderLeftWidth: 1 },
  times: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  path: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  pathLine: { flex: 1, height: 1, opacity: 0.55 },
  plane: { transform: [{ rotate: '45deg' }] },
  later: { alignSelf: 'flex-start' },
  warn: { alignSelf: 'flex-start', marginTop: 6, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 4 },
  compare: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    minWidth: 60,
    minHeight: 46,
  },
  boxed: { borderWidth: 1, borderRadius: 9 },
  onTop: { position: 'absolute', top: 0, right: 0 },
  under: { alignSelf: 'flex-start', justifyContent: 'flex-start', marginBottom: 4 },
  reveal: { borderRadius: 11 },
  pair: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    columnGap: 12,
    rowGap: 2,
  },
  quiet: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  rule: { height: 1, marginVertical: 13 },
});
