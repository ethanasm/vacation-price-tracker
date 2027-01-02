import React from 'react';
import { AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Svg, { Circle, Line, Path, Text as SvgText } from 'react-native-svg';
import { Bell, Check, ChevronRight, Pencil } from '@/lib/icons';
import type { BudgetLine } from '@/lib/bought';
import { useTheme } from '@/lib/theme';
import {
  chartShape,
  flapEms,
  formatPrice,
  lowestOf,
  type PriceMove,
  type PricePoint,
  quote,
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

function Spark({
  points,
  target,
  detailed,
}: {
  points: PricePoint[];
  target: number | null;
  detailed: boolean;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const shape = chartShape(points, target, SPARK);
  const low = lowestOf(points);
  const lowDot = low ? shape.dots[points.indexOf(low)] : null;
  const now = shape.dots[shape.dots.length - 1];
  return (
    <View style={{ width: '100%', aspectRatio: SPARK.width / SPARK.height }}>
      <Svg width="100%" height="100%" viewBox={`0 0 ${SPARK.width} ${SPARK.height}`}>
        <Wash d={shape.area} strength={0.24} />
        {detailed
          ? [7, 89, 171, 253, 335].map((x) => (
              <Line key={x} x1={x} x2={x} y1={0} y2={SPARK.height} stroke={c.boardLine} strokeWidth={0.8} />
            ))
          : null}
        {shape.targetY !== null ? (
          <>
            <Line
              x1={7}
              x2={335}
              y1={shape.targetY}
              y2={shape.targetY}
              stroke={c.boardMuted}
              strokeWidth={detailed ? 1.2 : 2.6}
              strokeDasharray={detailed ? '4 5' : '8 9'}
            />
            {detailed ? (
              <SvgText
                x={7}
                y={shape.targetY < 24 ? shape.targetY + 17 : shape.targetY - 8}
                fill={c.boardInk}
                fontSize={13}
                fontFamily={tokens.font[600]}
              >
                {`Target ${formatMoney(target ?? 0)}`}
              </SvgText>
            ) : null}
          </>
        ) : null}
        <Path
          d={shape.line}
          fill="none"
          stroke={c.sign}
          strokeWidth={detailed ? 2.8 : 5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {lowDot ? (
          <Circle cx={lowDot.x} cy={lowDot.y} r={4.5} fill={c.board} stroke={c.sign} strokeWidth={2.5} />
        ) : null}
        <Circle cx={now.x} cy={now.y} r={5.5} fill={c.sign} />
      </Svg>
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
  /** What is paid already and the budget it counts toward, once a side is bought. */
  budget: BudgetLine[];
  focus: FocusTarget;
  onOpen: (sheet: 'history' | 'alert' | 'bill', opener: string) => void;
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
  budget,
  focus,
  onOpen,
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
  // Cents take three more places, next to a chart that keeps its width.
  const inside = layout.board - 2 * side;
  const room = stackedFace ? inside : tablet ? (inside - 30) / 2 : inside * 0.6 - 7;
  const amount = text?.includes('.') ? Math.min(layout.amount, room / flapEms(text)) : layout.amount;
  const rule = { borderTopWidth: 1, borderTopColor: c.boardLine };
  const benchSize = by(13.5, 14.5, 16, 15.2);
  const toolSize = by(14, 14.5, 16, 16);
  const toolColumn = shape === 'beside' && !layout.roomy;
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
            gap: stackedFace ? by(14, 26, 26, 26) : by(7, 7, 30, 30),
            paddingHorizontal: side,
            paddingTop: by(16, 23, 26, 30),
            paddingBottom: by(13, 16, 20, 20),
          },
        ]}
      >
        <View style={stackedFace ? null : tablet ? styles.half : styles.grow}>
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
          <Pressable
            ref={focus('open-history')}
            testID="open-history"
            accessibilityRole="button"
            accessibilityLabel={`Price history, last 30 days${low ? `, lowest ${formatPrice(low.value)}` : ''}`}
            onPress={() => onOpen('history', 'open-history')}
            style={({ pressed }) => [
              stackedFace ? null : tablet ? styles.half : styles.trend,
              { gap: by(6, 10, 10, 10), opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Spark points={points} target={target} detailed={tablet} />
            <View style={[styles.axis, tablet ? styles.apart : styles.end]}>
              {tablet ? (
                <T size={14.5} c="boardMuted">
                  Last 30 days
                </T>
              ) : null}
              <View style={styles.inline}>
                <T size={by(13.5, 14.5, 14.5, 14.5)} weight={600} c="boardInk">
                  Price history
                </T>
                <ChevronRight size={15} color={c.boardInk} />
              </View>
            </View>
          </Pressable>
        ) : null}
      </View>
      {showsHistory && low ? (
        <View style={[styles.bench, rule, { marginHorizontal: side, paddingVertical: by(9, 18, 18, 18) }]}>
          <Fact label="30-day low" value={low.value} size={benchSize} big={by(15, 16, 16, 17.4)} />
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
      {budget.length > 0 ? (
        <View testID="budget" style={[styles.budget, rule, { marginHorizontal: side }]}>
          {budget.map(({ label, amount: value }) => (
            <View key={label} accessible style={styles.paid}>
              <T size={15} c="boardMuted">
                {label}
              </T>
              <T size={15} weight={700} c="boardInk">
                {value}
              </T>
            </View>
          ))}
        </View>
      ) : null}
      <View style={[styles.tools, toolColumn ? styles.column : null, rule, { marginHorizontal: side }]}>
        <Pressable
          ref={focus('open-alert')}
          testID="open-alert"
          accessibilityRole="button"
          accessibilityLabel={`${alertText}, edit price alert`}
          onPress={() => onOpen('alert', 'open-alert')}
          style={({ pressed }) => [styles.tool, tool, { opacity: pressed ? 0.7 : 1 }]}
        >
          <Bell size={18} color={c.boardSign} />
          <T size={toolSize} weight={600} c="boardInk" style={styles.shrink}>
            {alertText}
          </T>
          {tablet ? <Pencil size={13} color={c.boardMuted} /> : null}
        </Pressable>
        <Pressable
          ref={focus('open-bill')}
          testID="open-bill"
          accessibilityRole="button"
          accessibilityLabel="Price breakdown"
          onPress={() => onOpen('bill', 'open-bill')}
          style={({ pressed }) => [
            styles.tool,
            tool,
            toolColumn ? [styles.apart, rule] : null,
            { opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <T size={toolSize} weight={600} c="boardSign">
            Breakdown
          </T>
          <ChevronRight size={17} color={c.boardSign} />
        </Pressable>
      </View>
    </View>
  );
}

/** The board once everything is bought: what it came to, and that nothing is checked any more. */
export function PaidBoard({
  paid,
  people,
  focus,
  onOpen,
}: {
  /** "$3,670.50" */
  paid: string;
  /** "2 adults" */
  people: string;
  focus: FocusTarget;
  onOpen: (sheet: 'bill', opener: string) => void;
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
      <View style={[styles.tools, { marginHorizontal: side, borderTopWidth: 1, borderTopColor: c.boardLine }]}>
        <View accessible style={[styles.tool, styles.done]}>
          <Check size={18} color={c.boardSign} />
          <T size={14} weight={600} c="boardInk" style={styles.shrink}>
            All bought · Price checks stopped
          </T>
        </View>
        <Pressable
          ref={focus('open-bill')}
          testID="open-bill"
          accessibilityRole="button"
          accessibilityLabel="Price breakdown"
          onPress={() => onOpen('bill', 'open-bill')}
          style={({ pressed }) => [styles.tool, { minHeight: 46, opacity: pressed ? 0.7 : 1 }]}
        >
          <T size={by(14, 14.5, 16, 16)} weight={600} c="boardSign">
            Breakdown
          </T>
          <ChevronRight size={17} color={c.boardSign} />
        </Pressable>
      </View>
    </View>
  );
}

function Fact({
  label,
  value,
  size,
  big,
}: {
  label: string;
  value: number;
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
    </View>
  );
}

const styles = StyleSheet.create({
  board: { overflow: 'hidden', borderWidth: 1 },
  across: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  grow: { flexShrink: 1, flexGrow: 1 },
  half: { flex: 1 },
  amount: { flexDirection: 'row', alignItems: 'center' },
  old: { opacity: 0.55 },
  flap: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  hinge: { position: 'absolute', left: 0, right: 0, top: '50%', height: 1.5 },
  trend: { width: '40%', flexShrink: 1, marginTop: 6 },
  axis: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 4 },
  apart: { justifyContent: 'space-between' },
  end: { justifyContent: 'flex-end' },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  bench: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12, rowGap: 4 },
  fact: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 7 },
  tools: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 6 },
  column: { flexDirection: 'column', alignItems: 'stretch' },
  tool: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 },
  shrink: { flexShrink: 1 },
  budget: { gap: 8, paddingVertical: 11 },
  paid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12 },
  done: { flexGrow: 1, flexBasis: 128, minHeight: 46, gap: 6 },
});
