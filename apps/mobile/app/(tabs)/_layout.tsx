import React from 'react';
import { StyleSheet, View, useWindowDimensions, type ColorValue } from 'react-native';
import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Plane, MessageCircle, type LucideIcon } from '@/lib/icons';
import { useTheme } from '@/lib/theme';
import { pictogramColors } from '@/components/aurora/pictogram';
import { TAB_ITEM_MAX_WIDTH, tabBarSidePadding } from '@/lib/layout/trips-layout';
import { BoardTabs } from '@/components/trip-detail/board-band';
import { useFeatures } from '@/components/use-features';
import { GlassSurface } from '@/components/aurora/glass-surface';

/** Item area of the bar, above the bottom safe area (wf.css `.tabbar a`). */
const TAB_BAR_CONTENT_HEIGHT = 52;
const TAB_LABEL_LINE_HEIGHT = 16;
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

type TabBarProps = Parameters<NonNullable<React.ComponentProps<typeof Tabs>['tabBar']>>[0];

/** The bar of the redesigned pages. On a wide screen the trips list has its links in the band above it. */
function JourneysTabs({ state, navigateToTab }: TabBarProps): React.JSX.Element {
  const chat = state.routes[state.index]?.name === 'chat';
  const open = (name: string) => () => {
    const tab = state.routes.find((route) => route.name === name);
    if (tab) navigateToTab(tab.key);
  };
  return (
    <BoardTabs
      on={chat ? 'chat' : 'trips'}
      always={chat}
      onTrips={open('index')}
      onChat={open('chat')}
    />
  );
}

/**
 * Wayfinding tab bar: surface bar with a 2px ink top border, each tab a
 * pictogram over its label. Inactive tabs are muted with a bare glyph; the
 * active tab is ink with the glyph on a sign-tone pictogram tile (44x30, the
 * wf.css `.tabbar .pict` size). Items cap at 240 and sit centred, so on an
 * iPad the two tabs stay together instead of half the bar apart. Labels "Trips" / "Chat" are the Maestro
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
  // The label line scales with Dynamic Type; grow the bar so large text doesn't clip.
  const { fontScale, width } = useWindowDimensions();
  const labelGrowth = Math.max(0, Math.ceil(TAB_LABEL_LINE_HEIGHT * (fontScale - 1)));
  const sidePad = tabBarSidePadding(width);
  const { journeysV2 } = useFeatures();

  return (
    <Tabs
      tabBar={journeysV2 ? (props) => <JourneysTabs {...props} /> : undefined}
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
          paddingHorizontal: sidePad,
          height: TAB_BAR_CONTENT_HEIGHT + labelGrowth + TAB_BAR_BORDER + bottomPad,
          elevation: 0,
          shadowOpacity: 0,
        },
        tabBarItemStyle: { paddingVertical: 0, justifyContent: 'center', minHeight: 44, maxWidth: TAB_ITEM_MAX_WIDTH },
        tabBarIconStyle: { width: 44, height: 30 },
        tabBarLabelStyle: { fontFamily: tokens.font[800], fontSize: 12.5, lineHeight: TAB_LABEL_LINE_HEIGHT, marginTop: 2 },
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
