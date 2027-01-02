import React from 'react';
import { AccessibilityInfo, Animated, Easing, type GestureResponderEvent, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Svg, { Circle, Line, Path, Text as SvgText } from 'react-native-svg';
import { Bell, Check, Pencil } from '@/lib/icons';
import type { BudgetLine } from '@/lib/bought';
import { useTheme } from '@/lib/theme';
import {
  chartShape,
  flapEms,
  formatPrice,
  lowestOf,
  nearestDot,
  type PriceMove,
  type PricePoint,
  quote,
  targetLabel,
  type Tracking,
  TRACKING_WORD,
} from '@/lib/trip-board';
import { formatMoney } from '@/lib/typed-price';
import { BoardFill, FlapFill, Wash } from './gradients';
import { T } from './text';
import { useBoardLayout } from './use-board-layout';
import type { FocusTarget } from './focus';

const TURN_MS = 220;
const TURN_STEP_MS = 45;

/** Null until the system answers, so nothing turns for a reader who asked for less motion. */
export function useMotionAllowed(): boolean {
  const [allowed, setAllowed] = React.useState(false);
  React.useEffect(() => {
    let here = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduced) => here && setAllowed(!reduced));
    return () => {
      here = false;
    };
  }, []);
  return allowed;
}

/** The digit a flap showed before, turning away over the new one. */
export function Turning({ digit, size, place }: { digit: string; size: number; place: number }): React.JSX.Element {
  const [turn] = React.useState(() => new Animated.Value(0));
  React.useEffect(() => {
    Animated.timing(turn, {
      toValue: 1,
      duration: TURN_MS,
      delay: place * TURN_STEP_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [turn, place]);
  return (
    <Animated.View
      style={[
        StyleSheet.absoluteFill,
        styles.flap,
        {
          borderRadius: size * 0.12,
          transform: [
            { perspective: 220 },
            { rotateX: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '-90deg'] }) },
          ],
        },
      ]}
    >
      <FlapFill />
      <Digit size={size}>{digit}</Digit>
    </Animated.View>
  );
}

/** A character on the board. It is sized to the board already, so the reader's text size is in `size`. */
export function Digit({ size, children }: { size: number; children: string }): React.JSX.Element {
  return (
    <T size={size} weight={800} c="boardInk" line={1.18} allowFontScaling={false} style={{ paddingTop: size * 0.05 }}>
      {children}
    </T>
  );
}

/** The price on split flaps. After a change only the digits that differ turn over. */
export function Flaps({ text, size }: { text: string; size: number }): React.JSX.Element {
  const { tokens } = useTheme();
  const moves = useMotionAllowed();
  const [shown, setShown] = React.useState({ text, before: text });
  if (shown.text !== text) setShown({ text, before: shown.text });
  const characters = [...text];
  const before = [...shown.before];
  return (
    <>
      {characters.map((character, index) => {
        const place = characters.length - 1 - index;
        if (character === ',' || character === '.') {
          return (
            <View key={`${character}-${place}`} style={{ width: size * 0.31, alignItems: 'center' }}>
              <Digit size={size}>{character}</Digit>
            </View>
          );
        }
        const old = before[before.length - 1 - place] ?? '';
        return (
          <View
            key={`${place}-${character}`}
            style={[styles.flap, { width: size * 0.78, height: size * 1.18, borderRadius: size * 0.12 }]}
          >
            <FlapFill />
            <Digit size={size}>{character}</Digit>
            {moves && old !== '' && old !== character ? <Turning digit={old} size={size} place={place} /> : null}
            <View style={[styles.hinge, { backgroundColor: tokens.color.board }]} />
          </View>
        );
      })}
    </>
  );
}

const SPARK = { width: 342, height: 123 };

/** How long a touched day's price stays once the finger lifts, so a tap can be read. */
const LINGER_MS = 2500;
/** Longer after a screen reader's step: its next one starts from here. */
const STEP_LINGER_MS = 30_000;

/** The last 30 days. Touch or drag along it for a day's own price. */
function Trend({ points, target, gap }: { points: PricePoint[]; target: number | null; gap: number }): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  // By day, so a check that lands meanwhile doesn't move the reading.
  const [day, setDay] = React.useState<string | null>(null);
  const [width, setWidth] = React.useState(0);
  const start = React.useRef({ x: 0, y: 0 });
  const linger = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  React.useEffect(() => () => clearTimeout(linger.current), []);
  const show = (next: string | null) => {
    clearTimeout(linger.current);
    setDay(next);
  };
  const clearAfter = (ms: number) => {
    linger.current = setTimeout(() => setDay(null), ms);
  };
  const shape = chartShape(points, target, SPARK);
  const label = targetLabel(shape, SPARK);
  const low = lowestOf(points);
  const lowDot = low ? shape.dots[points.indexOf(low)] : null;
  const last = points.length - 1;
  const found = points.findIndex((point) => point.day === day);
  const index = found === -1 ? last : found;
  const now = shape.dots[last];
  const point = points[index];
  const dot = shape.dots[index];
  const read = (x: number) => width > 0 && show(points[nearestDot(shape.dots, (x * SPARK.width) / width)].day);
  const upright = ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) =>
    Math.abs(pageY - start.current.y) > Math.max(8, Math.abs(pageX - start.current.x));
  return (
    <View
      testID="price-history"
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Price history, last 30 days"
      accessibilityValue={{ text: `${point.label}, ${formatPrice(point.value)}` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) => {
        show(points[Math.max(0, Math.min(index + (nativeEvent.actionName === 'increment' ? 1 : -1), last))].day);
        clearAfter(STEP_LINGER_MS);
      }}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      // An up or down swipe scrolls the page.
      onResponderTerminationRequest={upright}
      onResponderGrant={(event) => {
        start.current = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
        read(event.nativeEvent.locationX);
      }}
      onResponderMove={(event) => read(event.nativeEvent.locationX)}
      onResponderRelease={() => clearAfter(LINGER_MS)}
      onResponderTerminate={() => show(null)}
    >
      {/* Touches land on the box itself, so their place is measured from its edge. */}
      <View pointerEvents="none" style={{ gap }}>
        <View style={{ width: '100%', aspectRatio: SPARK.width / SPARK.height }}>
          <Svg width="100%" height="100%" viewBox={`0 0 ${SPARK.width} ${SPARK.height}`}>
            <Wash d={shape.area} strength={0.24} />
            {[7, 89, 171, 253, 335].map((x) => (
              <Line key={x} x1={x} x2={x} y1={0} y2={SPARK.height} stroke={c.boardLine} strokeWidth={0.8} />
            ))}
            {shape.targetY !== null ? (
              <Line
                x1={7}
                x2={335}
                y1={shape.targetY}
                y2={shape.targetY}
                stroke={c.boardMuted}
                strokeWidth={1.2}
                strokeDasharray="4 5"
              />
            ) : null}
            {found !== -1 ? (
              <Line x1={dot.x} x2={dot.x} y1={0} y2={SPARK.height} stroke={c.boardMuted} strokeWidth={1} />
            ) : null}
            <Path d={shape.line} fill="none" stroke={c.sign} strokeWidth={2.8} strokeLinecap="round" strokeLinejoin="round" />
            {label ? (
              <SvgText
                x={label.x}
                y={label.y}
                textAnchor={label.anchor}
                fill={c.boardInk}
                fontSize={13}
                fontFamily={tokens.font[600]}
              >
                {`Target ${formatMoney(target ?? 0)}`}
              </SvgText>
            ) : null}
            {lowDot ? (
              <Circle cx={lowDot.x} cy={lowDot.y} r={4.5} fill={c.board} stroke={c.sign} strokeWidth={2.5} />
            ) : null}
            <Circle cx={now.x} cy={now.y} r={5.5} fill={c.sign} />
            {found !== -1 ? (
              <Circle cx={dot.x} cy={dot.y} r={6} fill={c.sign} stroke={c.boardInk} strokeWidth={2.5} />
            ) : null}
          </Svg>
          {found !== -1 ? (
            // Above the line, so the finger on it doesn't cover the price. The two spacers keep it inside the chart.
            <View style={styles.readingRow}>
              <View style={{ flex: dot.x }} />
              <View testID="reading" style={[styles.reading, { backgroundColor: c.boardInk }]}>
                <T size={14} c="board" maxFontSizeMultiplier={1.6}>
                  {point.label}
                </T>
                <T size={14} weight={800} c="board" maxFontSizeMultiplier={1.6}>
                  {formatPrice(point.value)}
                </T>
              </View>
              <View style={{ flex: SPARK.width - dot.x }} />
            </View>
          ) : null}
        </View>
        <View style={styles.axis}>
          <T size={14} c="boardMuted">
            {points[0].label}
          </T>
          <T size={14} c="boardMuted">
            {points[last].label}
          </T>
        </View>
      </View>
    </View>
  );
}

/** What is paid or added besides the tracked price, and what it all comes to. */
function Costs({ lines, note, side }: { lines: BudgetLine[]; note: string | null; side: number }): React.JSX.Element | null {
  const c = useTheme().tokens.color;
  if (lines.length === 0) return null;
  return (
    <View testID="budget" style={[styles.budget, { marginHorizontal: side, borderTopWidth: 1, borderTopColor: c.boardLine }]}>
      {lines.map(({ label, amount }, index) => (
        // Two added costs can have the same name.
        <View key={`${index}-${label}`} accessible style={styles.paid}>
          <T size={15} c="boardMuted">
            {label}
          </T>
          <T size={15} weight={700} c="boardInk">
            {amount}
          </T>
        </View>
      ))}
      {note ? (
        <T size={13.5} line={1.4} c="boardMuted">
          {note}
        </T>
      ) : null}
    </View>
  );
}

export interface PriceBoardProps {
  /** "Flights + hotel". */
  covers: string;
  tracking: Tracking;
  total: number | null;
  /** Show the total to the cent: it nearly equals the alert. */
  cents: boolean;
  /** The price shown is the last pick's: the new one is being checked. */
  old: boolean;
  /** In place of a total, or under it: what is going on. */
  message: string | null;
  move: PriceMove | null;
  /** The day the change is counted from, "Jul 12". */
  since: string | null;
  points: PricePoint[];
  typical: number | null;
  target: number | null;
  alertText: string;
  /** What is paid or added besides, and what it all comes to. Empty for most trips. */
  costs: BudgetLine[];
  /** Said under them when the traveler added some. */
  costsNote: string | null;
  focus: FocusTarget;
  onEditAlert: () => void;
}

/** The trip's one tracked price, how it moved, and where it sits. */
export function PriceBoard({
  covers,
  tracking,
  total,
  cents,
  old,
  message,
  move,
  since,
  points,
  typical,
  target,
  alertText,
  costs,
  costsNote,
  focus,
  onEditAlert,
}: PriceBoardProps): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const layout = useBoardLayout();
  const { by, shape, stackedFace } = layout;
  const tablet = shape !== 'phone';
  const text = total === null ? null : quote(total, cents);
  const low = lowestOf(points);
  const showsHistory = points.length > 1 && total !== null && !old;
  const side = by(16, 21, 30, 30);
  // Cents take three more places.
  const inside = layout.board - 2 * side;
  const room = stackedFace ? inside : (inside - 30) / 2;
  const amount = text?.includes('.') ? Math.min(layout.amount, room / flapEms(text)) : layout.amount;
  const rule = { borderTopWidth: 1, borderTopColor: c.boardLine };
  const benchSize = by(13.5, 14.5, 16, 15.2);
  const toolSize = by(14, 14.5, 16, 16);
  const tool = { minHeight: by(46, 49, 58, 62) };

  return (
    <View
      testID="price-board"
      style={[styles.board, { borderColor: c.boardLine, borderRadius: tablet ? 18 : 15, backgroundColor: c.board }]}
    >
      <BoardFill />
      <View
        style={[
          stackedFace ? null : styles.across,
          {
            gap: stackedFace ? by(30, 32, 32, 32) : 30,
            paddingHorizontal: side,
            paddingTop: by(16, 23, 26, 30),
            paddingBottom: by(13, 16, 20, 20),
          },
        ]}
      >
        <View style={stackedFace ? null : styles.half}>
          <View
            accessible
            accessibilityLabel={[
              `${TRACKING_WORD[tracking]} price, ${covers}`,
              old ? 'Checking' : (text ?? 'No total'),
              move && showsHistory ? `${move.spoken} since ${since}` : null,
            ]
              .filter(Boolean)
              .join(', ')}
          >
            <T
              size={by(11.8, 13.4, 13.4, 13.4)}
              weight={700}
              c="boardMuted"
              tracking={by(0.06, 0.095, 0.095, 0.095)}
              style={{ marginBottom: by(7, 12, 12, 12) }}
            >
              {`${TRACKING_WORD[tracking]} · ${covers}`.toUpperCase()}
            </T>
            {text === null ? (
              <T size={layout.pending} weight={800} c="boardInk" allowFontScaling={false} testID="trip-total">
                {old ? 'Checking…' : 'No total'}
              </T>
            ) : (
              <View testID="trip-total" style={[styles.amount, { gap: tablet ? amount * 0.07 : 3 }, old ? styles.old : null]}>
                <T size={amount * 0.74} weight={800} c="boardSign" allowFontScaling={false} style={{ marginRight: amount * 0.05 }}>
                  $
                </T>
                <Flaps text={text.slice(1)} size={amount} />
              </View>
            )}
            {move && showsHistory ? (
              <T
                size={by(14, 16.3, 16.3, 16.3)}
                weight={600}
                c={move.direction === 'up' ? 'boardUp' : move.direction === 'down' ? 'boardGo' : 'boardMuted'}
                style={{ marginTop: by(10, 13, 13, 13) }}
              >
                {`${move.text} since ${since}`}
              </T>
            ) : null}
          </View>
        </View>
        {showsHistory ? (
          <View style={stackedFace ? null : styles.half}>
            <Trend points={points} target={target} gap={by(6, 10, 10, 10)} />
          </View>
        ) : null}
      </View>
      {showsHistory && low ? (
        <View style={[styles.bench, rule, { marginHorizontal: side, paddingVertical: by(9, 18, 18, 18) }]}>
          <Fact label="30-day low" value={low.value} day={low.label} size={benchSize} big={by(15, 16, 16, 17.4)} />
          {typical !== null ? (
            <Fact label="Typical" value={typical} size={benchSize} big={by(15, 16, 16, 17.4)} />
          ) : null}
        </View>
      ) : null}
      {message ? (
        <T
          size={15}
          c="boardMuted"
          line={1.4}
          accessibilityLiveRegion="polite"
          style={{ paddingHorizontal: side, paddingBottom: by(16, 20, 20, 20) }}
        >
          {message}
        </T>
      ) : null}
      <Costs lines={costs} note={costsNote} side={side} />
      <View style={[styles.tools, rule, { marginHorizontal: side }]}>
        <Pressable
          ref={focus('open-alert')}
          testID="open-alert"
          accessibilityRole="button"
          accessibilityLabel={`${alertText}, edit price alert`}
          onPress={onEditAlert}
          style={({ pressed }) => [styles.tool, tool, { opacity: pressed ? 0.7 : 1 }]}
        >
          <Bell size={18} color={c.boardSign} />
          <T size={toolSize} weight={600} c="boardInk" style={styles.shrink}>
            {alertText}
          </T>
          {tablet ? <Pencil size={13} color={c.boardMuted} /> : null}
        </Pressable>
      </View>
    </View>
  );
}

/** The board once everything is bought: what it came to, and that nothing is checked any more. */
export function PaidBoard({
  paid,
  people,
  costs,
}: {
  /** "$3,670.50" */
  paid: string;
  /** "2 adults" */
  people: string;
  /** What the traveler added, and the total with it. */
  costs: BudgetLine[];
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const layout = useBoardLayout();
  const { fontScale } = useWindowDimensions();
  const { by, shape } = layout;
  const tablet = shape !== 'phone';
  const side = by(16, 21, 30, 30);
  // Cents take three more places on the board.
  const cents = Math.min(by(2.3, 3.2, 3.2, 3.2) * 16 * fontScale, layout.board * 0.114);
  const amount = paid.includes('.') ? Math.min(cents, layout.amount) : layout.amount;
  return (
    <View
      testID="paid-board"
      style={[styles.board, { borderColor: c.boardLine, borderRadius: tablet ? 18 : 15, backgroundColor: c.board }]}
    >
      <BoardFill />
      <View
        accessible
        accessibilityLabel={`Paid, ${people}, ${paid}, Trip slot released`}
        style={{ paddingHorizontal: side, paddingTop: by(16, 23, 26, 30), paddingBottom: by(13, 16, 20, 20) }}
      >
        <T
          size={by(11.8, 13.4, 13.4, 13.4)}
          weight={700}
          c="boardMuted"
          tracking={by(0.06, 0.095, 0.095, 0.095)}
          style={{ marginBottom: by(7, 12, 12, 12) }}
        >
          {`Paid · ${people}`.toUpperCase()}
        </T>
        <View testID="trip-total" style={[styles.amount, { gap: tablet ? amount * 0.07 : 3 }]}>
          <T size={amount * 0.74} weight={800} c="boardSign" allowFontScaling={false} style={{ marginRight: amount * 0.05 }}>
            $
          </T>
          <Flaps text={paid.slice(1)} size={amount} />
        </View>
        <T size={by(14, 16.3, 16.3, 16.3)} weight={600} c="boardMuted" style={{ marginTop: by(10, 13, 13, 13) }}>
          Trip slot released
        </T>
      </View>
      <Costs lines={costs} note={null} side={side} />
      <View style={[styles.tools, { marginHorizontal: side, borderTopWidth: 1, borderTopColor: c.boardLine }]}>
        <View accessible style={[styles.tool, styles.done]}>
          <Check size={18} color={c.boardSign} />
          <T size={14} weight={600} c="boardInk" style={styles.shrink}>
            All bought · Price checks stopped
          </T>
        </View>
      </View>
    </View>
  );
}

function Fact({
  label,
  value,
  day,
  size,
  big,
}: {
  label: string;
  value: number;
  day?: string;
  size: number;
  big: number;
}): React.JSX.Element {
  return (
    <View accessible style={styles.fact}>
      <T size={size} c="boardMuted">
        {label}
      </T>
      <T size={big} weight={700} c="boardInk">
        {formatPrice(value)}
      </T>
      {day ? (
        <T size={size} c="boardMuted">
          {day}
        </T>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  board: { overflow: 'hidden', borderWidth: 1 },
  across: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  half: { flex: 1 },
  amount: { flexDirection: 'row', alignItems: 'center' },
  old: { opacity: 0.55 },
  flap: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  hinge: { position: 'absolute', left: 0, right: 0, top: '50%', height: 1.5 },
  axis: { flexDirection: 'row', justifyContent: 'space-between', columnGap: 4 },
  readingRow: { position: 'absolute', left: 0, right: 0, bottom: '100%', marginBottom: -4, flexDirection: 'row' },
  reading: { flexDirection: 'row', gap: 6, paddingVertical: 2, paddingHorizontal: 9, borderRadius: 7 },
  bench: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12, rowGap: 4 },
  fact: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 7 },
  tools: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 6 },
  tool: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 },
  shrink: { flexShrink: 1 },
  budget: { gap: 8, paddingVertical: 11 },
  paid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12 },
  done: { flexGrow: 1, flexBasis: 128, minHeight: 46, gap: 6 },
});
