import React from 'react';
import { Text, type TextProps } from 'react-native';
import { displayLineHeight, useTheme, type Tokens } from '@/lib/theme';

export interface TProps extends TextProps {
  size: number;
  weight?: keyof Tokens['font'];
  c?: keyof Tokens['color'];
  /** Line height as a share of the size. Never less than iOS needs to keep letters whole. */
  line?: number;
  /** Letter spacing as a share of the size. */
  tracking?: number;
}

/** The trip page's text: a size, a weight and a theme colour. */
export function T({
  size,
  weight = 500,
  c = 'ink',
  line = 1.35,
  tracking = 0,
  style,
  ...props
}: TProps): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <Text
      {...props}
      style={[
        {
          fontSize: size,
          lineHeight: Math.max(displayLineHeight(size), Math.round(size * line)),
          letterSpacing: tracking * size,
          color: tokens.color[c],
          fontFamily: tokens.font[weight],
        },
        style,
      ]}
    />
  );
}
