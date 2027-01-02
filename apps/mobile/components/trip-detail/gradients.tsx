/**
 * The trip page's three gradients: the price board, its flaps and the fill under
 * a price line. The rest of the app is flat, so the style audit allows gradients
 * in this file only.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { useTheme } from '@/lib/theme';

/** An id an SVG on the page can't share, in letters every platform can look up. */
function useGradientId(): string {
  return `g${React.useId().replace(/\W/g, '')}`;
}

function Fill({
  stops,
  diagonal = false,
}: {
  stops: { at: number; color: string }[];
  diagonal?: boolean;
}): React.JSX.Element {
  const id = useGradientId();
  return (
    <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2={diagonal ? '1' : '0'} y2="1">
          {stops.map(({ at, color }) => (
            <Stop key={at} offset={at} stopColor={color} />
          ))}
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}

export function BoardFill(): React.JSX.Element {
  const { color } = useTheme().tokens;
  return (
    <Fill
      diagonal
      stops={[
        { at: 0, color: color.boardTop },
        { at: 0.65, color: color.board },
      ]}
    />
  );
}

export function FlapFill(): React.JSX.Element {
  const { color } = useTheme().tokens;
  return (
    <Fill
      stops={[
        { at: 0, color: color.boardFlapLow },
        { at: 0.49, color: color.boardFlap },
        { at: 0.51, color: color.boardFlapLow },
      ]}
    />
  );
}

/** Inside an `Svg`: the fill under a price line, fading out toward its foot. */
export function Wash({ d, strength }: { d: string; strength: number }): React.JSX.Element {
  const { color } = useTheme().tokens;
  const id = useGradientId();
  return (
    <>
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <Stop offset={0} stopColor={color.sign} stopOpacity={strength} />
          <Stop offset={1} stopColor={color.sign} stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Path d={d} fill={`url(#${id})`} />
    </>
  );
}
