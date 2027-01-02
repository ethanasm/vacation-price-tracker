import React from 'react';
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { T } from '@/components/trip-detail/text';
import { Calendar, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, type LucideIcon } from '@/lib/icons';
import { calendarMonths, calendarNote, type Cell, type ComparisonSearch, type DayView } from '@/lib/compare';
import { offsetToShow } from '@/lib/layout/compare-layout';
import { useTheme } from '@/lib/theme';
import { formatPrice } from '@/lib/trip-board';
import { Head, Hint } from './parts';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Seven prices side by side need this much, more with larger text. */
const MIN_WIDTH = 332;

function Day({
  cell,
  selected,
  folds,
  onPick,
}: {
  cell: Cell;
  selected: boolean;
  folds: boolean;
  onPick: (depart: string) => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { tone } = cell;
  const mark = tone === 'verified' ? ' ✓' : tone === 'peak' ? ' ↑' : '';
  const ink = selected ? 'boardInk' : tone === 'verified' ? 'go' : tone === 'peak' ? 'hold' : 'ink';
  const fill = selected ? c.board : tone === 'verified' ? c.goBg : tone === 'peak' ? c.holdBg : c.surfaceAlt;
  return (
    <Pressable
      testID={`day-${cell.depart}`}
      accessibilityRole="button"
      accessibilityLabel={cell.spoken}
      accessibilityState={{ selected }}
      onPress={() => onPick(cell.depart)}
      style={({ pressed }) => [
        styles.cell,
        {
          minHeight: folds ? 56 : 65,
          backgroundColor: fill,
          borderColor: selected ? c.sign : tone === 'low' ? c.go : fill,
          borderWidth: selected ? 2 : 1,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      <T size={folds ? 13.4 : 15.4} weight={600} c={selected ? 'boardSign' : ink}>
        {`${cell.day}${mark}`}
      </T>
      <T size={folds ? 12.5 : 15.4} weight={700} c={ink}>
        {cell.state === 'waiting' ? '…' : formatPrice(cell.total)}
      </T>
    </Pressable>
  );
}

/** Every departure of the window with its price, a month at a time. Folded away on a phone. */
export function DepartureCalendar({
  days,
  search,
  selected,
  folds,
  onPick,
}: {
  days: DayView[];
  search: ComparisonSearch;
  selected: string;
  folds: boolean;
  onPick: (depart: string) => void;
}): React.JSX.Element | null {
  const c = useTheme().tokens.color;
  const { fontScale } = useWindowDimensions();
  const [open, setOpen] = React.useState(false);
  const [width, setWidth] = React.useState(0);
  const [turned, setTurned] = React.useState({ selected, key: selected.slice(0, 7) });
  // Picking a day elsewhere on the page turns to its month.
  if (turned.selected !== selected) setTurned({ selected, key: selected.slice(0, 7) });
  const months = React.useMemo(() => calendarMonths(days), [days]);
  const at = Math.max(
    0,
    months.findIndex(({ key }) => key === turned.key),
  );
  const month = months[at];
  const gap = folds ? 4 : 6;
  const needs = MIN_WIDTH * Math.max(1, fontScale);
  const scrolls = needs > width && width > 0;
  const scroller = React.useRef<ScrollViewInstance>(null);
  const offset = React.useRef(0);
  const picked = month ? month.cells.findIndex((cell) => typeof cell !== 'number' && cell.depart === selected) : -1;
  const column = month && picked >= 0 ? (month.blanks + picked) % 7 : null;
  // The picked day shows whole when the calendar opens, turns or the pick moves.
  React.useEffect(() => {
    // A folded calendar starts from the left when it opens again.
    if (!open && folds) offset.current = 0;
    if (!scrolls || column === null) return;
    const size = (needs - 6 * gap) / 7;
    const x = offsetToShow({ from: column * (size + gap), size }, { offset: offset.current, width });
    scroller.current?.scrollTo({ x, animated: false });
  }, [scrolls, column, month?.key, needs, gap, width, open, folds]);
  if (!month) return null;
  const turn = (step: number) => {
    const next = months[at + step];
    setTurned({ selected, key: next.key });
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(next.title);
  };

  const places: (Cell | number | null)[] = [...Array.from({ length: month.blanks }, () => null), ...month.cells];
  while (places.length % 7 > 0) places.push(null);
  const weeks = Array.from({ length: places.length / 7 }, (_, index) => places.slice(index * 7, index * 7 + 7));
  const small = folds ? 13.4 : 14.7;
  const Chevron = open ? ChevronUp : ChevronDown;

  const grid = (
    <View style={{ width: needs > width ? needs : '100%', gap }}>
      <View style={[styles.row, { gap }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {WEEKDAYS.map((name) => (
          <View key={name} style={styles.out}>
            <T size={small} weight={600} c="muted">
              {name}
            </T>
          </View>
        ))}
      </View>
      {weeks.map((week, index) => (
        <View key={`${month.key}-${index}`} style={[styles.row, { gap }]}>
          {week.map((cell, column) =>
            cell === null ? (
              <View key={`blank-${column}`} style={styles.out} />
            ) : typeof cell === 'number' ? (
              <View key={cell} style={styles.out} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                <T size={small} weight={600} c="muted">
                  {cell}
                </T>
              </View>
            ) : (
              <Day key={cell.day} cell={cell} selected={cell.depart === selected} folds={folds} onPick={onPick} />
            ),
          )}
        </View>
      ))}
    </View>
  );

  return (
    <View testID="departure-calendar">
      {folds ? (
        <Pressable
          testID="unfold-calendar"
          accessibilityRole="button"
          accessibilityLabel="Departure calendar"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
          style={[styles.unfold, { borderColor: c.soft }]}
        >
          <Calendar size={18} color={c.blue} />
          <T size={16} weight={700} c="blue" style={styles.shrink}>
            Departure calendar
          </T>
          <Chevron size={17} color={c.blue} />
        </Pressable>
      ) : null}
      {folds && !open ? null : (
        <View testID="calendar-body" style={folds ? styles.unfolded : null} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
          <Head
            live
            icon={Calendar}
            size={folds ? 19.2 : 22.4}
            tile={folds ? 28 : 34}
            right={
              months.length > 1 ? (
                <View style={styles.row}>
                  <Turn icon={ChevronLeft} label="Previous month" disabled={at === 0} onPress={() => turn(-1)} />
                  <Turn icon={ChevronRight} label="Next month" disabled={at === months.length - 1} onPress={() => turn(1)} />
                </View>
              ) : null
            }
          >
            {month.title}
          </Head>
          <View style={styles.grid}>
            {scrolls ? (
              <ScrollView
                ref={scroller}
                horizontal
                testID="calendar-days"
                onScroll={({ nativeEvent }) => {
                  offset.current = nativeEvent.contentOffset.x;
                }}
                scrollEventThrottle={32}
              >
                {grid}
              </ScrollView>
            ) : (
              grid
            )}
          </View>
          <View style={styles.legend} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <T size={14.4} weight={600} c="go">
              ✓ Verified
            </T>
            <View style={styles.mark}>
              <View style={[styles.box, { borderColor: c.go }]} />
              <T size={14.4} weight={600}>
                Lower estimate
              </T>
            </View>
            <T size={14.4} weight={600} c="hold">
              ↑ Peak
            </T>
            <T size={14.4} weight={600}>
              — No quote
            </T>
          </View>
          <Hint size={folds ? 14 : 15}>{calendarNote(search)}</Hint>
        </View>
      )}
    </View>
  );
}

function Turn({
  icon: Icon,
  label,
  disabled,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  disabled: boolean;
  onPress: () => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.turn, { opacity: disabled ? 0.35 : 1 }]}
    >
      <Icon size={19} color={c.ink} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row' },
  shrink: { flexShrink: 1 },
  cell: { flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', gap: 3, paddingVertical: 5, borderRadius: 9 },
  out: { flex: 1, minWidth: 0, alignItems: 'center', paddingVertical: 6 },
  grid: { marginTop: 8, marginBottom: 15 },
  unfold: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 46,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: 1,
    borderRadius: 9,
  },
  unfolded: { marginTop: 15 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 20, rowGap: 8, marginBottom: 10 },
  mark: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  box: { width: 13, height: 13, borderWidth: 1, borderRadius: 3 },
  turn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
