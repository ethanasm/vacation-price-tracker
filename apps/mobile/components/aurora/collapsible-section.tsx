import React from 'react';
import { View, Text, Pressable, Switch, StyleSheet } from 'react-native';
import { ChevronDown, ChevronRight } from 'lucide-react-native';
import { useTheme } from '@/lib/theme';

/**
 * A section with a header row (title + enable Switch + chevron) and a body that
 * is shown when `expanded` and the section is enabled. Tapping the header toggles
 * `expanded`; the Switch toggles `enabled` independently. Wayfinding look:
 * section-title type, header at least 44 high, Switch in the ToggleRow colours.
 */
export function CollapsibleSection({
  title,
  enabled,
  onEnabledChange,
  expanded,
  onToggleExpanded,
  children,
  testID,
}: {
  title: string;
  enabled: boolean;
  onEnabledChange: (v: boolean) => void;
  expanded: boolean;
  onToggleExpanded: () => void;
  children?: React.ReactNode;
  testID?: string;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <View testID={testID}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={onToggleExpanded}
        style={styles.header}
      >
        <Text
          style={{
            flex: 1,
            color: c.ink,
            fontFamily: tokens.font[tokens.type.sectionTitle.weight],
            fontSize: tokens.type.sectionTitle.fontSize,
          }}
        >
          {title}
        </Text>
        <Switch
          value={enabled}
          onValueChange={onEnabledChange}
          trackColor={{ true: c.primary, false: c.line }}
          thumbColor={enabled ? c.onPrimary : c.ink}
          ios_backgroundColor={c.line}
          accessibilityLabel={`Enable ${title}`}
        />
        <View style={styles.chevron}>
          <Chevron color={c.ink} size={18} strokeWidth={2.5} />
        </View>
      </Pressable>
      {expanded && enabled ? <View style={styles.body}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingVertical: 6 },
  chevron: { marginLeft: 10, width: 18, alignItems: 'center' },
  body: { marginTop: 10 },
});
