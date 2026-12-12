import React from 'react';
import { StyleSheet, View, type ColorValue } from 'react-native';
import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Plane, MessageCircle, type LucideIcon } from 'lucide-react-native';
import { useTheme } from '@/lib/theme';
import { pictogramColors } from '@/components/aurora/pictogram';
import { GlassSurface } from '@/components/aurora/glass-surface';

/** Item area of the bar, above the bottom safe area (wf.css `.tabbar a`). */
const TAB_BAR_CONTENT_HEIGHT = 52;
const TAB_BAR_BORDER = 2;

/** A tab's pictogram: bare muted glyph, or the sign-tone tile when active. */
function TabPictogram({
  icon: Icon,
  focused,
  color,
}: {
  icon: LucideIcon;
  focused: boolean;
  color: ColorValue;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const tile = pictogramColors(tokens.color, 'sign');
  return (
    <View
      style={[
        styles.tile,
        { borderRadius: tokens.radius.chip, backgroundColor: focused ? tile.bg : 'transparent' },
      ]}
    >
      <Icon size={20} color={focused ? tile.fg : color} strokeWidth={2.5} />
    </View>
  );
}

/**
 * Wayfinding tab bar: surface bar with a 2px ink top border, each tab a
 * pictogram over its label. Inactive tabs are muted with a bare glyph; the
 * active tab is ink with the glyph on a sign-tone pictogram tile (44x30, the
 * wf.css `.tabbar .pict` size). Labels "Trips" / "Chat" are the Maestro
 * selectors — keep them verbatim.
 *
 * Liquid Glass (iOS 26+): the bar's fill is a `GlassSurface`, which falls back
 * to the solid surface on older iOS, Android and with Reduce Transparency.
 * The bar stays in the layout flow (not floating), so screens need no bottom
 * inset and the glass always sits over the theme background — which keeps the
 * label contrast exactly the solid bar's. The ink top border stays in both.
 */
export default function TabsLayout(): React.JSX.Element {
  const { tokens } = useTheme();
  const insets = useSafeAreaInsets();
  const bottomPad = Math.max(insets.bottom, 4);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: tokens.color.ink,
        tabBarInactiveTintColor: tokens.color.muted,
        // Stacked on every width (iPad would otherwise put labels beside icons).
        tabBarLabelPosition: 'below-icon',
        // The fill comes from tabBarBackground; the bar itself is clear.
        tabBarBackground: () => (
          <View style={[StyleSheet.absoluteFill, { backgroundColor: tokens.color.bg }]}>
            <GlassSurface style={StyleSheet.absoluteFill} />
          </View>
        ),
        tabBarStyle: {
          backgroundColor: 'transparent',
          borderTopColor: tokens.color.ink,
          borderTopWidth: TAB_BAR_BORDER,
          paddingBottom: bottomPad,
          height: TAB_BAR_CONTENT_HEIGHT + TAB_BAR_BORDER + bottomPad,
          elevation: 0,
          shadowOpacity: 0,
        },
        tabBarItemStyle: { paddingVertical: 0, justifyContent: 'center', minHeight: 44 },
        tabBarIconStyle: { width: 44, height: 30 },
        tabBarLabelStyle: { fontFamily: tokens.font[800], fontSize: 12.5, lineHeight: 16, marginTop: 2 },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Trips',
          tabBarIcon: ({ focused, color }) => <TabPictogram icon={Plane} focused={focused} color={color} />,
        }}
      />
      <Tabs.Screen
        name="chat"
        options={{
          title: 'Chat',
          tabBarIcon: ({ focused, color }) => <TabPictogram icon={MessageCircle} focused={focused} color={color} />,
        }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  tile: { width: 44, height: 30, alignItems: 'center', justifyContent: 'center' },
});
