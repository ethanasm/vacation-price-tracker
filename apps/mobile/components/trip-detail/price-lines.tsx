import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Text as SvgText } from 'react-native-svg';
import type { TripDetail } from '@/lib/api/client';
import {
  type ChartLine,
  choiceLabel,
  type ComparedSet,
  type CompareOptions,
  difference,
  FIRST_OPTIONS,
  legNames,
  LETTERS,
  linesShape,
  MAX_COMPARED,
  optionRows,
  priceOn,
  rowDetails,
  rowFacts,
  showAllLabel,
  spokenDay,
  unbroken,
} from '@/lib/compare-flights';
import { Check, ChevronDown, Plus, X } from '@/lib/icons';
import { localDayKey } from '@/lib/local-day';
import { useTheme } from '@/lib/theme';
import { formatPrice, nearestDot, targetLabel } from '@/lib/trip-board';
import { formatMoney } from '@/lib/typed-price';
import { focusNode, type Node } from './focus';
import { Sheet } from './sheets';
import { T } from './text';
import type { Reading } from './use-reading';

/** `right` is kept for the letters at the lines' ends. */
const BOX = { width: 342, height: 168, right: 24 };
const LINE = ['sign', 'boardA', 'boardB', 'boardC'] as const;
const colorOf = (slot: number) => LINE[slot + 1];
const GAP_COLOR = { up: 'boardUp', down: 'boardGo', flat: 'boardMuted' } as const;

export interface Compare {
  /** The tracked flights, then the compared ones. */
  lines: ChartLine[];
  sets: ComparedSet[];
  legs: NonNullable<TripDetail['legs']>;
  /** Each check's hotel price, when the trip's total has one: what a set is listed with. */
  hotels: ReadonlyMap<string, number> | null;
  /** The viewer's day of the newest check. */
  checkedDay: string;
  /** Changes when the list of flights to add may have. */
  version: string;
  /** What is being saved: a set's id, or the keys of one being added. */
  saving: string | null;
  load: (chosen: Record<string, string>) => Promise<CompareOptions>;
  onAdd: (keys: string[]) => Promise<boolean>;
  onRemove: (id: string) => Promise<boolean>;
  onTrack: (id: string) => Promise<boolean>;
}

/** The last 30 days of every set of flights, on one scale. */
export function LinesChart({
  lines,
  target,
  reading,
  open,
  gap,
}: {
  lines: ChartLine[];
  target: number | null;
  reading: Reading;
  open: string | null;
  gap: number;
}): React.JSX.Element | null {
  const { tokens } = useTheme();
  const c = tokens.color;
  const shape = linesShape(
    lines.map((line) => line.points),
    target,
    BOX,
  );
  const { days, targetY } = shape;
  if (days.length === 0) return null;
  const drawn = shape.lines.map((line) => line.dots.filter((dot) => dot !== null)).filter((dots) => dots.length > 0);
  const label = targetLabel(
    { dots: drawn[0], targetY },
    { width: BOX.width - BOX.right + 7, height: BOX.height },
    drawn.slice(1),
  );
  const last = days.length - 1;
  const found = days.findIndex(({ day }) => day === reading.day);
  const index = found === -1 ? last : found;
  const day = days[index];
  const edge = BOX.width - 9;
  const labelText = { ...label, fontSize: 13, fontFamily: tokens.font[600], textAnchor: label?.anchor };
  return (
    <View
      testID="price-history"
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Price history, last 30 days"
      accessibilityValue={{ text: spokenDay(lines, day) }}
      {...reading.touch(BOX.width, days, index, (x) => days[nearestDot(days, x)].day)}
    >
      <View pointerEvents="none" style={{ gap }}>
        <View style={{ width: '100%', aspectRatio: BOX.width / BOX.height }}>
          <Svg width="100%" height="100%" viewBox={`0 0 ${BOX.width} ${BOX.height}`}>
            {[8, 83.5, 159, 234.5, 310].map((x) => (
              <Line key={x} x1={x} x2={x} y1={0} y2={BOX.height} stroke={c.boardLine} strokeWidth={0.8} />
            ))}
            {targetY !== null ? (
              <Line
                x1={8}
                x2={BOX.width - BOX.right - 8}
                y1={targetY}
                y2={targetY}
                stroke={c.boardMuted}
                strokeWidth={1.2}
                strokeDasharray="4 5"
              />
            ) : null}
            {found !== -1 ? (
              <Line x1={day.x} x2={day.x} y1={0} y2={BOX.height} stroke={c.boardMuted} strokeWidth={1} />
            ) : null}
            {/* The tracked line goes on top. */}
            {lines
              .map((line, i) => ({ line, drawn: shape.lines[i] }))
              .reverse()
              .map(({ line, drawn: { solid, gap: missing, dots, start, end, badge } }) => {
                const dot = found === -1 ? null : dots[index];
                const color = c[colorOf(line.slot)];
                const stroke = { fill: 'none', stroke: color, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
                return end ? (
                  <G key={line.slot} opacity={open !== null && open !== (line.id ?? 'tracked') ? 0.28 : 1}>
                    {missing ? <Path {...stroke} d={missing} strokeWidth={2} strokeDasharray="2 5" /> : null}
                    <Path {...stroke} d={solid} strokeWidth={line.slot < 0 ? 3 : 2.4} />
                    {start ? <Circle cx={start.x} cy={start.y} r={4} fill={c.board} stroke={color} strokeWidth={2.4} /> : null}
                    <Circle cx={end.x} cy={end.y} r={4} fill={color} />
                    {dot ? <Circle cx={dot.x} cy={dot.y} r={5.5} fill={color} stroke={c.boardInk} strokeWidth={2.2} /> : null}
                    <Circle cx={edge} cy={badge} r={8.5} fill={color} />
                    {line.slot >= 0 ? (
                      <SvgText x={edge} y={badge + 4} textAnchor="middle" fill={c.board} fontSize={11.5} fontFamily={tokens.font[800]}>
                        {LETTERS[line.slot]}
                      </SvgText>
                    ) : null}
                  </G>
                ) : null;
              })}
            {label
              ? // First its outline, which clears it of the lines it may have to cross.
                [{ stroke: c.board, strokeWidth: 4 }, {}].map((outline, i) => (
                  <SvgText key={i} {...labelText} {...outline} fill={i ? c.boardInk : c.board}>
                    {`Target ${formatMoney(target ?? 0)}`}
                  </SvgText>
                ))
              : null}
          </Svg>
          {found !== -1 ? (
            <View style={styles.readingRow}>
              <View style={{ flex: day.x }} />
              <View testID="reading" style={[styles.reading, { backgroundColor: c.boardInk }]}>
                <T size={14} weight={700} c="board" maxFontSizeMultiplier={1.6}>
                  {day.label}
                </T>
              </View>
              <View style={{ flex: BOX.width - day.x }} />
            </View>
          ) : null}
        </View>
        <View style={styles.axis}>
          <T size={14} c="boardMuted">
            {days[0].label}
          </T>
          {last > 0 ? (
            <T size={14} c="boardMuted">
              {days[last].label}
            </T>
          ) : null}
        </View>
      </View>
    </View>
  );
}

interface RowsProps extends Compare {
  day: string | null;
  open: string | null;
  onOpen: (id: string | null) => void;
  /** Off while the tracked flights have no price of their own. */
  canAdd: boolean;
  /** The board's inset. */
  side: number;
}

/** Under the chart: each line's price, and the flights that can be added. */
export function CompareBoard(props: RowsProps): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { lines, sets, saving, canAdd, side } = props;
  const [adding, setAdding] = React.useState(false);
  const title = React.useRef<Node>(null);
  const add = React.useRef<Node>(null);
  // The button pressed is gone afterwards, so a screen reader goes to what took its place.
  const [refocus, setRefocus] = React.useState(0);
  React.useEffect(() => {
    if (refocus) focusNode(add.current ?? title.current);
  }, [refocus]);
  const full = sets.length >= MAX_COMPARED;
  const remove = async (id: string) => {
    if (saving !== null) return;
    if (await props.onRemove(id)) {
      props.onOpen(null);
      setRefocus((count) => count + 1);
    }
  };
  return (
    <>
      {lines.length > 1 ? <LineRows {...props} titleRef={title} onRemove={(id) => void remove(id)} /> : null}
      {!canAdd ? null : adding ? (
        <AddFlights
          {...props}
          onDone={() => {
            setAdding(false);
            setRefocus((count) => count + 1);
          }}
        />
      ) : full ? (
        <T size={14} c="boardMuted" style={{ paddingHorizontal: side, paddingTop: 8, paddingBottom: 14 }}>
          Remove one to add another.
        </T>
      ) : (
        <Pressable
          ref={add}
          testID="compare-add"
          accessibilityRole="button"
          onPress={() => setAdding(true)}
          style={({ pressed }) => [styles.addOpen, { marginHorizontal: side, opacity: pressed ? 0.7 : 1 }]}
        >
          <Plus size={22} color={c.boardSign} />
          <T size={15} weight={700} c="boardSign" style={styles.shrink}>
            {sets.length > 0 ? 'Add more flights' : 'Add flights to the chart'}
          </T>
        </Pressable>
      )}
    </>
  );
}

/** A line's letter on its color, as at the end of its line. Yellow without one for the tracked flights. */
function Badge({ slot }: { slot: number | null }): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <View
      style={[
        styles.badge,
        slot === null ? { borderWidth: 1.5, borderColor: c.boardMuted } : { backgroundColor: c[colorOf(slot)] },
      ]}
    >
      {slot === null ? (
        <Plus size={13} color={c.boardInk} strokeWidth={2.8} />
      ) : slot >= 0 ? (
        <T size={12.5} weight={800} c="board" allowFontScaling={false}>
          {LETTERS[slot]}
        </T>
      ) : null}
    </View>
  );
}

function Name({ name, facts }: { name: string; facts: string }): React.JSX.Element {
  return (
    <View style={styles.name}>
      <T size={15.5} weight={700} c="boardInk">
        {unbroken(name)}
      </T>
      {facts ? (
        <T size={13.5} c="boardMuted">
          {facts}
        </T>
      ) : null}
    </View>
  );
}

function LineRows({
  lines,
  legs,
  day,
  open,
  saving,
  side,
  titleRef,
  onOpen,
  onRemove,
  onTrack,
}: Omit<RowsProps, 'onRemove'> & { titleRef: React.Ref<Node>; onRemove: (id: string) => void }): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { days } = linesShape(
    lines.map((line) => line.points),
    null,
    BOX,
  );
  const read = days.find((each) => each.day === day);
  const shown = read ?? days.at(-1);
  const today = !read && (!shown || shown.day === localDayKey(new Date().toISOString()));
  const tracked = priceOn(lines[0], days, read?.day ?? null);
  const names = legNames(legs);
  return (
    <View testID="compared-flights" style={[styles.rows, { borderTopColor: c.boardLine }]}>
      <View ref={titleRef} accessible accessibilityRole="header" style={{ paddingHorizontal: side }}>
        <T size={13.5} weight={600} c="boardMuted">
          {today || !shown ? 'Prices today' : `Prices on ${shown.label}`}
        </T>
      </View>
      {lines.map((line) => {
        const { id } = line;
        const key = id ?? 'tracked';
        const isOpen = open === key;
        const price = priceOn(line, days, read?.day ?? null);
        const gap = id ? difference(price, tracked) : null;
        const facts = rowFacts(line, days);
        const paid = price === null ? 'No price' : formatPrice(price);
        return (
          <View
            key={key}
            style={[isOpen ? { backgroundColor: c.boardFlapLow } : null, id && saving === id ? styles.saving : null]}
          >
            <View style={styles.row}>
              <Pressable
                testID={`line-${id ? LETTERS[line.slot] : 'tracked'}`}
                accessibilityRole="button"
                accessibilityState={{ expanded: isOpen }}
                accessibilityLabel={[id ? LETTERS[line.slot] : null, line.name, facts, paid, gap?.text].filter(Boolean).join(', ')}
                onPress={() => onOpen(isOpen ? null : key)}
                style={[styles.toggle, { paddingLeft: side, paddingRight: id ? 0 : 44 }]}
              >
                <Badge slot={line.slot} />
                <Name name={line.name} facts={facts} />
                <View style={styles.price}>
                  <T size={price === null ? 15 : 16.6} weight={price === null ? 500 : 800} c={price === null ? 'boardMuted' : 'boardInk'}>
                    {paid}
                  </T>
                  {gap ? (
                    <T size={13.5} weight={600} c={GAP_COLOR[gap.direction]}>
                      {gap.text}
                    </T>
                  ) : null}
                </View>
              </Pressable>
              {id ? (
                <Pressable
                  testID={`remove-${LETTERS[line.slot]}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${line.name} from the chart`}
                  accessibilityState={{ disabled: saving !== null }}
                  onPress={() => onRemove(id)}
                  style={styles.remove}
                >
                  <X size={18} color={c.boardMuted} />
                </Pressable>
              ) : null}
              <View style={{ width: side - 13 }} />
            </View>
            {isOpen ? (
              <View style={{ paddingLeft: side + 33, paddingRight: side, paddingBottom: 8 }}>
                {rowDetails(line, names).map((detail, i) => (
                  <T key={`${i}-${detail}`} size={14} line={1.5} c="boardMuted">
                    {detail}
                  </T>
                ))}
                {id ? (
                  <BoardLink
                    testID="track-these"
                    label={saving === id ? 'Saving…' : 'Track these instead'}
                    disabled={saving !== null}
                    onPress={() => void onTrack(id).then((done) => done && onOpen(null))}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function BoardLink({
  label,
  disabled = false,
  testID,
  onPress,
}: {
  label: string;
  disabled?: boolean;
  testID?: string;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.link, { opacity: pressed ? 0.7 : 1 }]}
    >
      <T size={15} weight={700} c="boardSign">
        {label}
      </T>
    </Pressable>
  );
}

/** The flights that have a price, cheapest first. It opens in place, under the chart. */
function AddFlights({
  lines,
  sets,
  legs,
  hotels,
  checkedDay,
  version,
  saving,
  side,
  load,
  onAdd,
  onRemove,
  onDone,
}: RowsProps & { onDone: () => void }): React.JSX.Element {
  const c = useTheme().tokens.color;
  const [chosen, setChosen] = React.useState<Record<string, string>>({});
  const [found, setFound] = React.useState<CompareOptions | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const [all, setAll] = React.useState(false);
  // The leg outlives the sheet's closing, so its words stay while it fades.
  const [choosing, setChoosing] = React.useState<{ leg: number; open: boolean }>({ leg: 0, open: false });
  const title = React.useRef<Node>(null);
  React.useEffect(() => focusNode(title.current), []);
  // A new check (`version`) or another try reads the list again.
  React.useEffect(() => {
    let here = true;
    load(chosen).then(
      (next) => {
        if (!here) return;
        setFound(next);
        setFailed(false);
      },
      () => here && setFailed(true),
    );
    return () => {
      here = false;
    };
  }, [load, chosen, version, attempt]);

  const names = legNames(legs);
  const full = sets.length >= MAX_COMPARED;
  const firstDay =
    lines
      .flatMap((line) => line.points[0]?.day ?? [])
      .sort((a, b) => a.localeCompare(b))[0] ?? null;
  const rows = found ? optionRows(found, legs, sets, { hotels, firstDay, checkedDay }) : [];
  const shown = all ? rows : rows.slice(0, FIRST_OPTIONS);
  const filtered = Object.keys(chosen).length > 0;
  const flightsOf = (leg: string) => found?.legs.find((each) => each.leg_id === leg)?.flights ?? [];
  const choose = (leg: string, key: string | null) => {
    setAll(false);
    setChosen(({ [leg]: _, ...rest }) => (key ? { ...rest, [leg]: key } : rest));
    setChoosing((current) => ({ ...current, open: false }));
  };
  // A trip can lose a flight while this is open.
  const choosingLeg = legs[choosing.leg] ?? legs[0];
  const line = { borderTopWidth: 1, borderTopColor: c.boardLine };
  return (
    <View testID="add-flights" style={[styles.add, line, { paddingHorizontal: side }]}>
      <View style={styles.addHead}>
        <View ref={title} accessible accessibilityRole="header" style={styles.shrink}>
          <T size={17} weight={800} c="boardInk">
            Add flights
          </T>
        </View>
        <BoardLink testID="compare-done" label="Done" onPress={onDone} />
      </View>
      {found && (filtered || rows.length > 0) ? (
        <View style={styles.filters}>
          {legs.map((leg, i) => {
            const flight = flightsOf(leg.id).find(({ key }) => key === chosen[leg.id]);
            const value = flight ? choiceLabel(flight) : names[i] === 'Out' || names[i] === 'Back' ? 'any flight' : 'any';
            return (
              <Pressable
                key={leg.id}
                testID={`filter-${i}`}
                accessibilityRole="button"
                accessibilityLabel={`${names[i]} flight`}
                accessibilityValue={{ text: value }}
                onPress={() => setChoosing({ leg: i, open: true })}
                style={[styles.filter, { borderColor: c.boardMuted, backgroundColor: c.boardFlapLow }]}
              >
                <T size={14.5} weight={600} c="boardInk" numberOfLines={2} style={styles.shrink}>
                  {flight ? value : `${names[i]}: ${value}`}
                </T>
                <ChevronDown size={16} color={c.boardMuted} />
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {full ? (
        <T size={14} c="boardMuted" accessibilityLiveRegion="polite" style={styles.said}>
          Three at most. Remove one to add another.
        </T>
      ) : null}
      {failed ? (
        <View>
          <T size={15} c="boardMuted" accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.said}>
            Couldn’t load the flights.
          </T>
          <BoardLink label="Try again" onPress={() => setAttempt((count) => count + 1)} />
        </View>
      ) : !found ? (
        <T size={15} c="boardMuted" style={styles.said}>
          Loading flights…
        </T>
      ) : rows.length === 0 ? (
        <View>
          <T size={15} c="boardMuted" line={1.45} style={styles.said}>
            {filtered
              ? 'No price found for these together.'
              : 'No other prices yet. The next morning check looks up more flights.'}
          </T>
          {filtered ? <BoardLink label="Show all flights" onPress={() => setChosen({})} /> : null}
        </View>
      ) : (
        shown.map(({ on, ...row }) => {
          const blocked = saving !== null || (!on && full);
          const paid = formatPrice(row.price);
          return (
            <Pressable
              key={row.keys.join('|')}
              testID={`option-${row.keys.join('|')}`}
              accessibilityRole="togglebutton"
              accessibilityLabel={[on ? LETTERS[on.slot] : null, row.name, row.times, paid, row.note].filter(Boolean).join(', ')}
              accessibilityState={{ checked: on !== null, disabled: blocked }}
              onPress={() => {
                if (!blocked) void (on ? onRemove(on.id) : onAdd(row.keys));
              }}
              style={({ pressed }) => [styles.option, line, { opacity: !on && full ? 0.45 : pressed ? 0.7 : 1 }]}
            >
              <Badge slot={on ? on.slot : null} />
              <Name name={row.name} facts={row.times} />
              <View style={styles.price}>
                <T size={16} weight={800} c="boardInk">
                  {paid}
                </T>
                {row.note ? (
                  <T size={13.5} c="boardMuted">
                    {row.note}
                  </T>
                ) : null}
              </View>
            </Pressable>
          );
        })
      )}
      {found && !failed && rows.length > shown.length ? (
        <View style={line}>
          <BoardLink testID="compare-all" label={showAllLabel(found)} onPress={() => setAll(true)} />
        </View>
      ) : null}
      <Sheet
        title={`${names[choosing.leg] ?? names[0]} flight`}
        open={choosing.open}
        onClose={() => setChoosing((current) => ({ ...current, open: false }))}
      >
        {[null, ...flightsOf(choosingLeg.id)].map((flight) => {
          const active = (chosen[choosingLeg.id] ?? null) === (flight?.key ?? null);
          return (
            <Pressable
              key={flight?.key ?? 'any'}
              testID={`choice-${flight?.key ?? 'any'}`}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => choose(choosingLeg.id, flight?.key ?? null)}
              style={({ pressed }) => [styles.choice, { borderTopColor: c.soft, opacity: pressed ? 0.7 : 1 }]}
            >
              <T size={16} weight={active ? 700 : 600} style={styles.shrink}>
                {flight ? choiceLabel(flight) : 'Any flight'}
              </T>
              {active ? <Check size={18} color={c.ink} /> : null}
            </Pressable>
          );
        })}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  axis: { flexDirection: 'row', justifyContent: 'space-between', columnGap: 4 },
  readingRow: { position: 'absolute', left: 0, right: 0, bottom: '100%', marginBottom: -4, flexDirection: 'row' },
  reading: { paddingVertical: 2, paddingHorizontal: 9, borderRadius: 7 },
  rows: { borderTopWidth: 1, paddingTop: 10, paddingBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center' },
  toggle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 54, paddingVertical: 6 },
  badge: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  name: { flex: 1 },
  price: { alignItems: 'flex-end' },
  remove: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  saving: { opacity: 0.55 },
  link: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  addOpen: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 48 },
  shrink: { flexShrink: 1 },
  add: { paddingTop: 6, paddingBottom: 10 },
  addHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', columnGap: 12 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
  filter: {
    flexGrow: 1,
    flexBasis: '45%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    minHeight: 44,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderRadius: 8,
  },
  said: { marginTop: 6, marginBottom: 10 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 56, paddingVertical: 7 },
  choice: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 50, borderTopWidth: 1 },
});
