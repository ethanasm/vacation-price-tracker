import React from 'react';
import { View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { useTheme } from '@/lib/theme';
import { sparklineGeometry, type SparkInput } from '@/lib/insights';

const DOT = 6;

export type SparklineTone = 'go' | 'hold' | 'ink';

/**
 * A side's price line over its tracked days, with a square dot on today
 * (wf.css `.iside svg`, `.t-low` / `.t-high`). No axes. `tone` colours it:
 * go for a good read, hold for a warning, ink otherwise; colour never carries
 * the meaning alone (the row's chip has the words). The API's `spark_label`
 * is the accessible description. Renders nothing for fewer than two points
 * (web twin: components/insights/sparkline.tsx).
 */
export function Sparkline({
  points,
  label,
  testID,
  tone = 'ink',
  width = 88,
  height = 30,
}: {
  points: readonly SparkInput[];
  label: string;
  testID?: string;
  tone?: SparklineTone;
  width?: number;
  height?: number;
}): React.JSX.Element | null {
  const { tokens } = useTheme();
  const geometry = sparklineGeometry(points, width, height, DOT / 2 + 1);
  if (!geometry) return null;
  const color = tokens.color[tone];
  return (
    <View testID={testID} accessible accessibilityRole="image" accessibilityLabel={label}>
      <Svg width={width} height={height}>
        <Path
          d={geometry.path}
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
        <Rect x={geometry.last.x - DOT / 2} y={geometry.last.y - DOT / 2} width={DOT} height={DOT} fill={color} />
      </Svg>
    </View>
  );
}
