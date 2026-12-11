import React from 'react';
import { View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { useTheme } from '@/lib/theme';
import { sparklineGeometry, type SparkInput } from '@/lib/insights';

const DOT_R = 2.5;

/**
 * A side's price line over its tracked days, with a dot on today. No axes.
 * The API's `spark_label` is the accessible description. Renders nothing for
 * fewer than two points (web twin: components/insights/sparkline.tsx).
 */
export function Sparkline({
  points,
  label,
  testID,
  width = 88,
  height = 28,
}: {
  points: readonly SparkInput[];
  label: string;
  testID?: string;
  width?: number;
  height?: number;
}): React.JSX.Element | null {
  const { tokens } = useTheme();
  const geometry = sparklineGeometry(points, width, height, DOT_R + 1);
  if (!geometry) return null;
  return (
    <View testID={testID} accessible accessibilityRole="image" accessibilityLabel={label}>
      <Svg width={width} height={height}>
        <Path
          d={geometry.path}
          stroke={tokens.color.primary}
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
        <Circle cx={geometry.last.x} cy={geometry.last.y} r={DOT_R} fill={tokens.color.primary} />
      </Svg>
    </View>
  );
}
