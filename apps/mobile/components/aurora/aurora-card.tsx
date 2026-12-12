import React from 'react';
import { View, StyleSheet, type ViewProps } from 'react-native';
import { useTheme } from '@/lib/theme';

/** Wayfinding panel: surface fill, panel radius, 2px line border, no shadow.
 * `accent` paints a 3px left border (used for the multi-carrier flight card). */
export function AuroraCard({
  children,
  accent,
  style,
  ...rest
}: ViewProps & { accent?: string }): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <View
      {...rest}
      style={[
        styles.card,
        {
          backgroundColor: tokens.color.surface,
          borderRadius: tokens.radius.panel,
          borderColor: tokens.color.line,
        },
        accent ? { borderLeftWidth: 3, borderLeftColor: accent } : null,
        style,
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ card: { padding: 16, borderWidth: 2 } });
