import React from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ChevronDown, ChevronUp } from '@/lib/icons';
import { SHEET_ORIENTATIONS } from '@/components/aurora/sheet-orientations';
import { airlineName, durationLabel, type HotelOffer } from '@/lib/aurora';
import {
  carrierNames,
  type LegOption,
  listNote,
  optionCarriers,
  optionPrice,
  pricingListText,
  type TripLegDetail,
  type TripTicketOut,
} from '@/lib/leg-board';
import { optionToKeep, type PlacedOption } from '@/lib/keep-place';
import { useTheme } from '@/lib/theme';
import {
  airportChange,
  breakfastLine,
  cheapestWaits,
  type ChipChoice,
  columnLabel,
  daySpan,
  type FlightSort,
  flightChips,
  flightName,
  formatFlightTime,
  formatPrice,
  forTravelers,
  hotelChips,
  hotelFacts,
  type HotelSort,
  isNarrowed,
  landsLater,
  legDay,
  NO_NARROWING,
  narrowFlights,
  narrowHotels,
  type Narrowing,
  stopsLine,
  toggleChip,
} from '@/lib/trip-board';
import { focusNode } from './focus';
import { OptionFlights } from './option-flights';
import { T } from './text';
import { useBoardLayout } from './use-board-layout';

type Node = React.ComponentRef<typeof View>;

interface Options {
  /** Remembers where an option's card is, and its button. */
  place: (key: string, at: { y: number; height: number } | null) => void;
  button: (key: string) => (node: Node | null) => void;
}

/**
 * The list's scrolling: to the saved pick on request, and back to the option being
 * looked at when the layout changes under it, as it does when a tablet is turned.
 */
function useKeepPlace(pickedKey: string | null, shownKeys: string[]) {
  const { width } = useWindowDimensions();
  const scroll = React.useRef<React.ComponentRef<typeof ScrollView>>(null);
  const view = React.useRef({ top: 0, height: 0, listTop: 0 });
  const places = React.useRef(new Map<string, { y: number; height: number }>());
  const buttons = React.useRef(new Map<string, Node>());
  const kept = React.useRef<{ key: string | null; width: number }>({ key: null, width });

  const note = () => {
    // A scroll the turn itself caused says nothing about what was being read.
    if (kept.current.width !== width) return;
    const { top, height, listTop } = view.current;
    const options = shownKeys.flatMap((key): PlacedOption[] => {
      const at = places.current.get(key);
      return at ? [{ key, top: listTop + at.y, bottom: listTop + at.y + at.height }] : [];
    });
    kept.current.key = optionToKeep(options, { top, bottom: top + height }, pickedKey);
  };
  const center = React.useCallback((key: string | null, animated: boolean) => {
    const at = key === null ? undefined : places.current.get(key);
    if (!at) return;
    const { listTop, height } = view.current;
    scroll.current?.scrollTo({ y: Math.max(0, listTop + at.y + at.height / 2 - height / 2), animated });
  }, []);

  React.useEffect(() => {
    if (kept.current.width === width) return;
    // Once the new layout has been measured.
    const timer = setTimeout(() => {
      center(kept.current.key, false);
      kept.current.width = width;
    }, 150);
    return () => clearTimeout(timer);
  }, [width, center]);

  return {
    scroll,
    onScroll: (top: number) => {
      view.current.top = top;
      note();
    },
    onView: (height: number) => {
      view.current.height = height;
      note();
    },
    onList: (top: number) => {
      view.current.listTop = top;
      note();
    },
    place: (key: string, at: { y: number; height: number } | null) => {
      if (at) places.current.set(key, at);
      else places.current.delete(key);
      note();
    },
    button: (key: string) => (node: Node | null) => {
      if (node) buttons.current.set(key, node);
      else buttons.current.delete(key);
    },
    jump: () => {
      center(pickedKey, true);
      if (pickedKey !== null) focusNode(buttons.current.get(pickedKey));
    },
  };
}

interface FrameProps<Sort extends string> {
  title: string;
  subtitle: string;
  kind: 'flights' | 'hotels';
  total: number;
  saved: { lead: string; rest?: string };
  /** The saved pick's key; null while the cheapest is tracked. */
  pickedKey: string | null;
  /** The keys on screen, in order, after search and filters. */
  shownKeys: string[];
  narrowing: Narrowing;
  onNarrow: (next: Narrowing) => void;
  chips: ChipChoice[];
  search: string;
  sort: Sort;
  sorts: { id: Sort; label: string }[];
  onSort: (sort: Sort) => void;
  note: string;
  column: string;
  busy: boolean;
  onCheapest: () => void;
  onClose: () => void;
  children: (options: Options) => React.ReactNode;
}

/** Full screen on a phone, a tall card over an upright tablet, and a side panel on wider screens. */
function Frame<Sort extends string>(props: FrameProps<Sort>): React.JSX.Element {
  const { kind, total, pickedKey, shownKeys, narrowing, onNarrow, chips, busy, onClose } = props;
  const { tokens } = useTheme();
  const c = tokens.color;
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const { shape, roomy, picker, by } = useBoardLayout();
  const { scroll, jump, place, button, onScroll, onView, onList } = useKeepPlace(pickedKey, shownKeys);
  const [sorting, setSorting] = React.useState(false);
  const narrowed = isNarrowed(narrowing);
  const pickShown = pickedKey !== null && shownKeys.includes(pickedKey);
  const waits = narrowed && shownKeys.length > 0;
  const phone = shape === 'phone';
  const side = roomy ? 16 : 12;
  const sortLabel = props.sorts.find(({ id }) => id === props.sort)?.label ?? '';
  const box = { borderColor: c.soft, backgroundColor: c.surfaceAlt };
  // Only a panel against the screen's edge, or a full screen, reaches under its cut-outs.
  const edges = phone
    ? { paddingLeft: insets.left, paddingRight: insets.right }
    : roomy
      ? { paddingRight: insets.right }
      : null;

  const head = (
    <View style={{ backgroundColor: c.surface }}>
      <View
        style={[styles.saved, { marginHorizontal: side, backgroundColor: c.signTint, borderLeftColor: c.sign, paddingVertical: roomy ? 8 : 5 }]}
      >
        <T size={14} line={1.3} testID="picker-saved" style={styles.savedText}>
          <T size={14} line={1.3} weight={800}>
            {props.saved.lead}
          </T>
          {props.saved.rest ? ` ${props.saved.rest}` : ''}
        </T>
        <View style={styles.savedButtons}>
          {pickShown ? (
            <Pressable
              testID="jump-to-pick"
              accessibilityRole="button"
              onPress={jump}
              style={[styles.jump, box]}
            >
              <T size={14} weight={700}>
                Jump to pick
              </T>
            </Pressable>
          ) : null}
          {pickedKey !== null ? (
            <Pressable
              testID="track-cheapest"
              accessibilityRole="button"
              accessibilityState={{ disabled: narrowed || busy }}
              accessibilityHint={waits ? cheapestWaits(total, kind) : undefined}
              disabled={narrowed || busy}
              onPress={props.onCheapest}
              style={styles.link}
            >
              <T
                size={14}
                weight={700}
                c={narrowed || busy ? 'muted' : 'blue'}
                style={narrowed || busy ? null : styles.underline}
              >
                Track cheapest
              </T>
            </Pressable>
          ) : null}
        </View>
      </View>
      <View style={[styles.controls, { paddingHorizontal: side, borderBottomColor: c.soft }]}>
        <View style={styles.searchRow}>
          <TextInput
            testID="picker-search"
            accessibilityLabel={`Filter ${kind}`}
            placeholder={props.search}
            placeholderTextColor={c.muted}
            value={narrowing.query}
            onChangeText={(query) => onNarrow({ ...narrowing, query })}
            autoCapitalize="none"
            autoCorrect={false}
            clearButtonMode="while-editing"
            returnKeyType="done"
            style={[styles.search, box, { color: c.ink, fontFamily: tokens.font[500] }]}
          />
          <Pressable
            testID="picker-sort"
            accessibilityRole="button"
            accessibilityLabel={`Sort ${kind}: ${sortLabel}`}
            accessibilityState={{ expanded: sorting }}
            onPress={() => setSorting(!sorting)}
            style={[styles.sort, box]}
          >
            <T size={13.8} weight={700}>{`Sort: ${sortLabel}`}</T>
            {sorting ? <ChevronUp size={14} color={c.ink} /> : <ChevronDown size={14} color={c.ink} />}
          </Pressable>
        </View>
        {sorting ? (
          <View accessibilityRole="radiogroup" accessibilityLabel={`Sort ${kind} by`} style={styles.sorts}>
            {props.sorts.map(({ id, label }) => (
              <Chip
                key={id}
                label={label}
                role="radio"
                on={id === props.sort}
                onPress={() => {
                  props.onSort(id);
                  setSorting(false);
                }}
              />
            ))}
          </View>
        ) : null}
        {chips.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.chips}
          >
            {chips.map(({ id, label }) => (
              <Chip
                key={id}
                label={label}
                role="checkbox"
                on={narrowing.chips.includes(id)}
                onPress={() => onNarrow({ ...narrowing, chips: toggleChip(narrowing.chips, id) })}
              />
            ))}
          </ScrollView>
        ) : null}
      </View>
      {waits ? (
        <View testID="narrowed" style={[styles.waits, { paddingHorizontal: side, borderBottomColor: c.soft }]}>
          <T size={13.8} style={styles.waitsText} accessibilityLiveRegion="polite">
            {`${shownKeys.length} of ${total} shown.${pickedKey !== null ? ` ${cheapestWaits(total, kind)}` : ''}`}
          </T>
          <Pressable
            testID="clear-filters"
            accessibilityRole="button"
            onPress={() => onNarrow(NO_NARROWING)}
            style={styles.link}
          >
            <T size={14} weight={700} c="blue" style={styles.underline}>
              Clear filters
            </T>
          </Pressable>
        </View>
      ) : null}
      <View style={[styles.note, { paddingHorizontal: side, borderBottomColor: c.soft, backgroundColor: c.surfaceAlt }]}>
        <T size={12.8} c="muted" style={styles.shrink}>
          {props.note}
        </T>
        <T size={12.8} weight={800}>
          {props.column}
        </T>
      </View>
    </View>
  );

  return (
    <Modal visible transparent animationType="fade" supportedOrientations={SHEET_ORIENTATIONS} onRequestClose={onClose}>
      <View style={[styles.stage, phone ? null : { alignItems: roomy ? 'flex-end' : 'center', justifyContent: 'center' }]}>
        {phone ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={onClose}
            style={[StyleSheet.absoluteFill, { backgroundColor: c.veil }]}
          />
        )}
        <View
          testID="compare-picker"
          accessibilityViewIsModal
          style={[
            styles.card,
            edges,
            { backgroundColor: c.surface },
            phone ? styles.fill : { width: picker, height: roomy ? '100%' : height * 0.96, borderRadius: roomy ? 0 : 18 },
          ]}
        >
          <View
            style={[
              styles.top,
              {
                borderBottomColor: c.soft,
                borderBottomWidth: roomy ? 0 : 1,
                paddingHorizontal: side,
                paddingTop: phone || roomy ? Math.max(roomy ? 12 : 6, insets.top) : 6,
              },
            ]}
          >
            <Pressable
              testID="picker-back"
              accessibilityRole="button"
              accessibilityLabel="Back"
              onPress={onClose}
              style={[styles.back, { borderColor: c.soft }]}
            >
              <ArrowLeft size={16} color={c.ink} />
              <T size={14.4} weight={700}>
                Back
              </T>
            </Pressable>
            <View style={styles.flex}>
              <T size={by(16, 17.6, 17.6, 17.6)} weight={800} line={1.2} tracking={-0.02} accessibilityRole="header">
                {props.title}
              </T>
              <T size={14} c="muted">
                {props.subtitle}
              </T>
            </View>
          </View>
          {roomy ? head : null}
          <ScrollView
            ref={scroll}
            testID="picker-list"
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            scrollEventThrottle={32}
            onScroll={(event) => onScroll(event.nativeEvent.contentOffset.y)}
            onLayout={(event) => onView(event.nativeEvent.layout.height)}
            style={[styles.flex, { backgroundColor: c.surfaceAlt }]}
          >
            {roomy ? null : head}
            <View
              accessibilityLabel={props.title}
              onLayout={(event) => onList(event.nativeEvent.layout.y)}
              style={[
                styles.options,
                { paddingHorizontal: phone ? 12 : 16, paddingBottom: phone || roomy ? Math.max(32, insets.bottom) : 32 },
              ]}
            >
              {shownKeys.length === 0 ? (
                <View
                  accessibilityLiveRegion="polite"
                  style={[styles.empty, { borderColor: c.soft, backgroundColor: c.surface }]}
                >
                  <T size={16} weight={800} style={styles.centered}>
                    {total === 0 ? `No ${kind} listed today` : `No ${kind} match your filters`}
                  </T>
                  {narrowed ? (
                    <>
                      <T size={14.4} c="muted" style={styles.centered}>
                        {`All ${total} are still here without them. Your pick hasn’t changed.`}
                      </T>
                      <Pressable
                        testID="clear-all-filters"
                        accessibilityRole="button"
                        onPress={() => onNarrow(NO_NARROWING)}
                        style={[styles.clear, { backgroundColor: c.sign }]}
                      >
                        <T size={16} weight={700} c="signInk">
                          Clear all filters
                        </T>
                      </Pressable>
                    </>
                  ) : null}
                </View>
              ) : (
                props.children({ place, button })
              )}
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function Chip({
  label,
  on,
  role,
  onPress,
}: {
  label: string;
  on: boolean;
  role: 'checkbox' | 'radio';
  onPress: () => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={{ checked: on }}
      onPress={onPress}
      style={[styles.chip, { borderColor: on ? c.primary : c.soft, backgroundColor: on ? c.primary : c.surface }]}
    >
      <T size={14} weight={700} c={on ? 'onPrimary' : 'ink'}>
        {label}
      </T>
    </Pressable>
  );
}

function OptionCard({
  optionKey,
  options,
  picked,
  busy,
  code,
  title,
  lead,
  facts,
  warning,
  kind,
  price,
  nightly,
  onSelect,
  children,
}: {
  optionKey: string;
  options: Options;
  picked: boolean;
  busy: boolean;
  code?: string;
  title: string;
  /** The facts' first, heavier words: the airline. */
  lead?: string | null;
  facts: string;
  warning?: string | null;
  kind?: string;
  price: string;
  nightly?: string | null;
  onSelect: () => void;
  children?: React.ReactNode;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { shape, stackedOptions } = useBoardLayout();
  const { place } = options;
  const placeRef = React.useRef(place);
  React.useEffect(() => {
    placeRef.current = place;
  });
  React.useEffect(() => () => placeRef.current(optionKey, null), [optionKey]);
  return (
    <View
      onLayout={({ nativeEvent: { layout } }) => place(optionKey, { y: layout.y, height: layout.height })}
      style={[
        styles.option,
        {
          backgroundColor: c.surface,
          borderColor: picked ? c.ink : c.soft,
          borderWidth: picked ? 2 : 1,
          opacity: busy ? 0.6 : 1,
        },
      ]}
    >
      {picked ? <View style={[styles.mark, { backgroundColor: c.sign }]} /> : null}
      <Pressable
        ref={options.button(optionKey)}
        testID={`option-${optionKey}`}
        accessibilityRole="button"
        accessibilityLabel={[
          title,
          lead,
          facts,
          warning?.replace('→', 'to'),
          [kind, formatPrice(price)].filter(Boolean).join(' '),
          nightly,
          picked ? 'Your pick' : null,
        ]
          .filter(Boolean)
          .join(', ')
          .replace('→', 'to')}
        accessibilityState={{ selected: picked, disabled: busy }}
        disabled={busy}
        onPress={onSelect}
        style={({ pressed }) => [
          styles.select,
          stackedOptions ? styles.selectStacked : null,
          { backgroundColor: pressed ? c.surfaceAlt : 'transparent' },
        ]}
      >
        {code && shape !== 'phone' && !stackedOptions ? (
          <View style={[styles.code, { backgroundColor: c.soft }]}>
            <T size={11.8} weight={900}>
              {code}
            </T>
          </View>
        ) : null}
        <View style={stackedOptions ? null : styles.flex}>
          <View style={styles.optionTitle}>
            <T size={16} weight={800} line={1.25} tracking={-0.012} style={styles.shrink}>
              {title}
            </T>
            {picked ? (
              <View style={[styles.yours, { backgroundColor: c.sign }]}>
                <T size={11.8} weight={800} c="signInk">
                  Your pick
                </T>
              </View>
            ) : null}
          </View>
          <T size={14} line={1.42} c="muted" style={styles.optionFacts}>
            {lead ? (
              <T size={14} line={1.42} c="muted" weight={700}>
                {lead}
              </T>
            ) : null}
            {lead ? ` · ${facts}` : facts}
          </T>
          {warning ? (
            <View style={[styles.warn, { backgroundColor: c.holdBg }]}>
              <T size={14.5} weight={700} c="hold">
                {warning}
              </T>
            </View>
          ) : null}
        </View>
        <View style={stackedOptions ? styles.priceRow : styles.priceCol}>
          {kind ? (
            <T size={12.2} weight={600} c="muted" line={1.17}>
              {kind}
            </T>
          ) : null}
          <T size={18.9} weight={800} line={1.17}>
            {formatPrice(price)}
          </T>
          {nightly ? (
            <T size={12.2} weight={600} c="muted" line={1.17}>
              {nightly}
            </T>
          ) : null}
          <T size={13.1} weight={800} c={picked ? 'go' : 'blue'} line={1.17}>
            {picked ? 'Selected ✓' : 'Select ›'}
          </T>
        </View>
      </Pressable>
      {children}
    </View>
  );
}

const FLIGHT_SORTS: { id: FlightSort; label: string }[] = [
  { id: 'price', label: 'Price' },
  { id: 'departure', label: 'Depart' },
  { id: 'duration', label: 'Shortest' },
];

/** Every flight the last check listed for one leg. */
export function FlightPicker({
  leg,
  ticket,
  adults,
  outboundLabel,
  busy,
  onPick,
  onClose,
}: {
  leg: TripLegDetail;
  ticket: TripTicketOut;
  adults: number;
  /** The round trip's outbound pick, which this leg's list may still be updating for. */
  outboundLabel: string | null;
  busy: boolean;
  onPick: (key: string | null) => void;
  onClose: () => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const [narrowing, setNarrowing] = React.useState<Narrowing>(NO_NARROWING);
  const [sort, setSort] = React.useState<FlightSort>('price');
  const [flightsOf, setFlightsOf] = React.useState<string | null>(null);
  const all = leg.board?.options ?? [];
  const priced = (option: LegOption) => optionPrice(option, leg, ticket, busy);
  const priceOf = (option: LegOption) => Number(priced(option).price);
  const shown = narrowFlights(all, narrowing, sort, priceOf, airlineName);
  const updating = pricingListText(leg, ticket, outboundLabel ? flightName(outboundLabel) : null);
  const waiting = busy || updating !== null;
  const named = (option: LegOption) =>
    [carrierNames(optionCarriers(option), airlineName), flightName(option.label)].filter(Boolean).join(' ');
  const pick = all.find((option) => option.key === leg.picked_key);
  const cheapest = narrowFlights(all, NO_NARROWING, 'price', priceOf, airlineName)[0];
  const role =
    ticket.kind === 'round_trip' ? ((ticket.leg_ids ?? [])[1] === leg.id ? 'Return' : 'Outbound') : null;
  let saved: { lead: string; rest?: string } = { lead: 'No flights listed today' };
  if (pick) saved = { lead: 'Tracking', rest: named(pick) };
  else if (leg.picked_key) saved = { lead: 'Unavailable:', rest: flightName(leg.picked_label ?? leg.picked_key) };
  else if (cheapest) saved = { lead: 'Tracking the cheapest:', rest: named(cheapest) };

  return (
    <Frame<FlightSort>
      title={`${leg.origin} → ${leg.destination} · ${legDay(leg.depart_date)}`}
      subtitle={[`${all.length} ${all.length === 1 ? 'flight' : 'flights'}`, role].filter(Boolean).join(' · ')}
      kind="flights"
      total={all.length}
      saved={saved}
      pickedKey={leg.picked_key ?? null}
      shownKeys={shown.map((option) => option.key)}
      narrowing={narrowing}
      onNarrow={setNarrowing}
      chips={flightChips(all, airlineName)}
      search="Filter airline, # or hub…"
      sort={sort}
      sorts={FLIGHT_SORTS}
      onSort={setSort}
      note={updating ?? listNote(leg, ticket, busy) ?? forTravelers(adults)}
      column={columnLabel(leg, ticket)}
      busy={waiting}
      onCheapest={() => onPick(null)}
      onClose={onClose}
    >
      {(options) =>
        shown.map((option) => {
          const { price, from } = priced(option);
          const connects = (option.segments ?? []).length > 1;
          const open = connects && flightsOf === option.key;
          const change = airportChange(option);
          const Chevron = open ? ChevronUp : ChevronDown;
          return (
            <OptionCard
              key={option.key}
              optionKey={option.key}
              options={options}
              picked={option.key === leg.picked_key}
              busy={waiting}
              code={optionCarriers(option).slice(0, 2).join('/')}
              title={
                option.departure_time && option.arrival_time
                  ? [
                      `${formatFlightTime(option.departure_time)} → ${formatFlightTime(option.arrival_time)}`,
                      landsLater(option),
                    ]
                      .filter(Boolean)
                      .join(' ')
                  : flightName(option.label)
              }
              lead={carrierNames(optionCarriers(option), airlineName)}
              facts={[
                flightName(option.label),
                stopsLine(option),
                option.duration_minutes ? durationLabel(option.duration_minutes) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
              warning={change ? `Change airports · ${change}` : null}
              kind={from ? 'from' : 'confirmed'}
              price={price}
              onSelect={() => onPick(option.key)}
            >
              {connects ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${open ? 'Hide' : 'Show'} connection details for ${flightName(option.label)}`}
                  accessibilityState={{ expanded: open }}
                  onPress={() => setFlightsOf(open ? null : option.key)}
                  style={[styles.connection, { borderTopColor: c.soft }]}
                >
                  <T size={13.8} weight={600} c="blue" style={styles.shrink}>
                    {`${open ? 'Hide' : 'Show'} connection details`}
                  </T>
                  <Chevron size={16} color={c.blue} />
                </Pressable>
              ) : null}
              {open ? (
                <View style={styles.connectionFlights}>
                  <OptionFlights option={option} legDate={leg.depart_date} />
                </View>
              ) : null}
            </OptionCard>
          );
        })
      }
    </Frame>
  );
}

const HOTEL_SORTS: { id: HotelSort; label: string }[] = [
  { id: 'price', label: 'Price' },
  { id: 'rating', label: 'Rating' },
];

/** Every hotel the last check listed. */
export function HotelPicker({
  hotels,
  city,
  nights,
  stay,
  pickedKey,
  pickedName,
  busy,
  onPick,
  onClose,
}: {
  hotels: HotelOffer[];
  city: string | null;
  nights: number;
  stay: { from: string; to: string } | null;
  pickedKey: string | null;
  pickedName: string | null;
  busy: boolean;
  onPick: (hotel: HotelOffer | null) => void;
  onClose: () => void;
}): React.JSX.Element {
  const [narrowing, setNarrowing] = React.useState<Narrowing>(NO_NARROWING);
  const [sort, setSort] = React.useState<HotelSort>('price');
  const shown = narrowHotels(hotels, narrowing, sort);
  const keyOf = (hotel: HotelOffer) => hotel.stable_key ?? hotel.id;
  const pick = pickedKey === null ? undefined : hotels.find((hotel) => hotel.stable_key === pickedKey);
  const cheapest = narrowHotels(hotels, NO_NARROWING, 'price')[0];
  const nightsText = nights > 0 ? `${nights} ${nights === 1 ? 'night' : 'nights'}` : null;
  let saved: { lead: string; rest?: string } = { lead: 'No hotels listed today' };
  if (pick) saved = { lead: 'Tracking', rest: `${pick.name} (${formatPrice(pick.price)})` };
  else if (pickedKey) saved = { lead: 'Unavailable:', rest: pickedName ?? 'your hotel' };
  else if (cheapest)
    saved = { lead: 'Tracking the cheapest:', rest: `${cheapest.name} (${formatPrice(cheapest.price)})` };

  return (
    <Frame<HotelSort>
      title={[city ? `${city} hotels` : 'Hotels', nightsText].filter(Boolean).join(' · ')}
      subtitle={`${hotels.length} ${hotels.length === 1 ? 'hotel' : 'hotels'}`}
      kind="hotels"
      total={hotels.length}
      saved={saved}
      pickedKey={pickedKey}
      shownKeys={shown.map(keyOf)}
      narrowing={narrowing}
      onNarrow={setNarrowing}
      chips={hotelChips(hotels)}
      search="Filter hotel or area…"
      sort={sort}
      sorts={HOTEL_SORTS}
      onSort={setSort}
      note={[stay ? daySpan(stay.from, stay.to) : null, nightsText].filter(Boolean).join(' · ')}
      column="Full stay"
      busy={busy}
      onCheapest={() => onPick(null)}
      onClose={onClose}
    >
      {(options) =>
        shown.map((hotel) => (
          <OptionCard
            key={keyOf(hotel)}
            optionKey={keyOf(hotel)}
            options={options}
            picked={pick === hotel}
            busy={busy || !hotel.stable_key}
            title={hotel.name}
            facts={[hotelFacts(hotel), breakfastLine(hotel)].filter(Boolean).join(' · ')}
            price={hotel.price}
            nightly={nights > 0 ? `${formatPrice(Number(hotel.price) / nights)}/night` : null}
            onSelect={() => onPick(hotel)}
          />
        ))
      }
    </Frame>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  centered: { textAlign: 'center' },
  underline: { textDecorationLine: 'underline' },
  stage: { flex: 1 },
  card: { overflow: 'hidden' },
  top: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 6 },
  back: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 44,
    paddingLeft: 9,
    paddingRight: 12,
    borderWidth: 1,
    borderRadius: 8,
  },
  saved: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    rowGap: 2,
    marginVertical: 6,
    paddingHorizontal: 8,
    borderLeftWidth: 4,
    borderRadius: 4,
  },
  savedText: { flexGrow: 1, flexShrink: 1, flexBasis: 140 },
  savedButtons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 2 },
  jump: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 10, borderWidth: 1, borderRadius: 8 },
  link: { minHeight: 44, justifyContent: 'center' },
  controls: { gap: 6, paddingTop: 5, paddingBottom: 6, borderBottomWidth: 1 },
  searchRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  search: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 140,
    minWidth: 0,
    minHeight: 44,
    paddingHorizontal: 10,
    paddingVertical: 0,
    borderWidth: 1.5,
    borderRadius: 8,
    fontSize: 16,
  },
  sort: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 10,
    borderWidth: 1.5,
    borderRadius: 8,
  },
  sorts: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chips: { gap: 6 },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 11, borderWidth: 1.5, borderRadius: 22 },
  waits: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    paddingVertical: 2,
    borderBottomWidth: 1,
  },
  waitsText: { flexGrow: 1, flexShrink: 1, flexBasis: 200 },
  note: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    columnGap: 10,
    rowGap: 2,
    paddingVertical: 5,
    borderBottomWidth: 1,
  },
  options: { gap: 12, paddingTop: 10 },
  option: { overflow: 'hidden', borderRadius: 12 },
  mark: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 3 },
  select: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 60,
    paddingVertical: 14,
    paddingHorizontal: 12,
  },
  selectStacked: { flexDirection: 'column', alignItems: 'stretch', gap: 8 },
  code: {
    alignSelf: 'flex-start',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 34,
    minHeight: 30,
    paddingHorizontal: 5,
    borderRadius: 6,
  },
  optionTitle: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 7, rowGap: 4 },
  yours: { paddingTop: 3, paddingBottom: 1, paddingHorizontal: 7, borderRadius: 5 },
  optionFacts: { marginTop: 2 },
  warn: { alignSelf: 'flex-start', marginTop: 6, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 4 },
  priceCol: { alignItems: 'flex-end', gap: 3 },
  priceRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', columnGap: 10, rowGap: 4 },
  connection: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 13,
    borderTopWidth: 1,
  },
  connectionFlights: { paddingHorizontal: 13, paddingBottom: 13 },
  empty: { alignItems: 'center', gap: 10, paddingVertical: 32, paddingHorizontal: 20, borderWidth: 1.5, borderStyle: 'dashed', borderRadius: 12 },
  clear: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 8 },
});
