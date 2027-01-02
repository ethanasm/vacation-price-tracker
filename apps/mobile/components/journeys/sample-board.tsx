import React from 'react';
import { StyleSheet, View } from 'react-native';
import { BoardFill, FlapFill } from '@/components/trip-detail/gradients';
import { Digit, Turning, useMotionAllowed } from '@/components/trip-detail/price-board';
import { T } from '@/components/trip-detail/text';
import { BOARD_LABELS, BOARD_WIDTH, boardCells, FIRST_HOLD_MS, HOLD_MS, LAST_FRAME, spinTo } from '@/lib/departures-board';
import { ArrowRight, Bell } from '@/lib/icons';
import { useTheme } from '@/lib/theme';

const FLIP_MS = 230;
const GAP = 3;
const LABEL_WIDTH = 74;

/** One flap. A new `char` turns it past a few others first. */
function Flap({ char, buy, width, seed, delay }: { char: string; buy: boolean; width: number; seed: number; delay: number }): React.JSX.Element {
  const c = useTheme().tokens.color;
  const [face, setFace] = React.useState({ from: char, to: char, buy, flips: 0 });
  const target = React.useRef(`${char}${buy}`);
  React.useEffect(() => {
    if (target.current === `${char}${buy}`) return;
    target.current = `${char}${buy}`;
    const steps = spinTo(char, seed);
    const timers = steps.map((next, index) =>
      setTimeout(
        () =>
          setFace((was) => ({
            from: was.to,
            to: next,
            buy: index === steps.length - 1 ? buy : was.buy,
            flips: was.flips + 1,
          })),
        delay + index * FLIP_MS,
      ),
    );
    return () => timers.forEach(clearTimeout);
  }, [char, buy, seed, delay]);
  const size = width * 0.82;
  return (
    <View style={[styles.flap, { width, height: width * 1.27, borderRadius: size * 0.12 }]}>
      {face.buy ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: c.boardBuy }]} />
      ) : (
        <FlapFill />
      )}
      <Digit size={size}>{face.to}</Digit>
      {face.flips > 0 ? <Turning key={face.flips} digit={face.from} size={size} place={0} /> : null}
      <View style={[styles.hinge, { backgroundColor: c.board }]} />
    </View>
  );
}

/**
 * An example trip on an airport board. It opens on the last day, plays four days once and
 * stops there again. With reduced motion it stays on that day. Web twin:
 * components/landing/departures-board.tsx.
 */
export function SampleBoard({ width }: { width: number }): React.JSX.Element {
  const c = useTheme().tokens.color;
  const moves = useMotionAllowed();
  const [{ frame, started }, setPlay] = React.useState({ frame: LAST_FRAME, started: false });
  React.useEffect(() => {
    if (!moves || (started && frame === LAST_FRAME)) return;
    const timer = setTimeout(
      () => setPlay((was) => ({ frame: (was.frame + 1) % (LAST_FRAME + 1), started: true })),
      started ? HOLD_MS : FIRST_HOLD_MS,
    );
    return () => clearTimeout(timer);
  }, [moves, frame, started]);
  const pad = width > 420 ? 24 : 16;
  const flap = (width - 2 - 2 * pad - LABEL_WIDTH - (BOARD_WIDTH - 1) * GAP) / BOARD_WIDTH;
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel="Example from San Francisco to Lisbon. The total fell from $3,696 to $3,166. The price crossed the $3,200 threshold and triggered an alert."
      testID="sample-board"
      style={[styles.board, { width, backgroundColor: c.board, borderColor: c.boardLine, paddingHorizontal: pad }]}
    >
      <BoardFill />
      <View style={styles.spread}>
        <View style={styles.inline}>
          <T size={27} weight={800} c="boardInk" maxFontSizeMultiplier={1.2}>
            SFO
          </T>
          <ArrowRight size={23} color={c.boardInk} />
          <T size={27} weight={800} c="boardInk" maxFontSizeMultiplier={1.2}>
            LIS
          </T>
        </View>
        <T size={13.5} c="boardInk" maxFontSizeMultiplier={1.4}>
          May 26–Jun 2 · 2 adults
        </T>
      </View>
      <View style={styles.rows}>
        {BOARD_LABELS.map((label, row) => (
          <View key={label} style={styles.row}>
            <T size={13} weight={700} c="boardSign" maxFontSizeMultiplier={1.2} style={{ width: LABEL_WIDTH }}>
              {label}
            </T>
            {boardCells(frame, label).map((char, index) => (
              <Flap
                key={index}
                char={char}
                buy={label === 'Verdict' && frame === LAST_FRAME}
                width={flap}
                seed={row * BOARD_WIDTH + index * 3}
                delay={row * 130 + index * 45}
              />
            ))}
          </View>
        ))}
      </View>
      <View style={styles.spread}>
        <View style={styles.inline}>
          <Bell size={18} color={c.boardSign} />
          <T size={14} weight={600} c="boardInk" maxFontSizeMultiplier={1.4}>
            Alert me below $3,200
          </T>
        </View>
        {/* Keeps its place on the days before, so the board doesn't jump. */}
        <View style={[styles.sent, { backgroundColor: c.boardBuy, opacity: frame === LAST_FRAME ? 1 : 0 }]}>
          <T size={14} weight={700} c="boardInk" maxFontSizeMultiplier={1.4}>
            Alert sent
          </T>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  board: { overflow: 'hidden', borderWidth: 1, borderRadius: 15, paddingVertical: 16 },
  spread: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    rowGap: 4,
  },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rows: { marginVertical: 14, gap: 7 },
  row: { flexDirection: 'row', alignItems: 'center', gap: GAP },
  flap: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  hinge: { position: 'absolute', left: 0, right: 0, top: '50%', height: 1.5 },
  sent: { minHeight: 28, justifyContent: 'center', paddingHorizontal: 9, borderRadius: 5 },
});
