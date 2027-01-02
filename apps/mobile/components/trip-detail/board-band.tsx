import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useIsFocused, useNavigation, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, MessageSquare, Plane, Settings, type LucideIcon } from '@/lib/icons';
import { PAGE_MAX_WIDTH } from '@/lib/layout/trip-board-layout';
import { useTheme } from '@/lib/theme';
import { T } from './text';
import { useBoardLayout } from './use-board-layout';

interface Places {
  onTrips: () => void;
  onChat: () => void;
}

/** The yellow band over a page in the trip page's design. On a phone its links are in `BoardTabs`. `home`: the trips list itself, which has nothing to go back to. */
export function BoardBand({
  onTrips,
  onChat,
  home = false,
  locked = false,
}: Places & {
  home?: boolean;
  /** Without a plan nothing else is open, so there is nowhere to go. */
  locked?: boolean;
}): React.JSX.Element {
  const { tokens, scheme } = useTheme();
  const c = tokens.color;
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const onScreen = useIsFocused();
  const navigation = useNavigation();
  const dark = scheme === 'dark';
  // The band goes dark with the scheme here, so the clock on it turns light. iOS takes
  // that from the screen's own option, Android from <StatusBar>.
  React.useEffect(() => {
    if (!dark) return;
    navigation.setOptions({ statusBarStyle: 'light' });
    return () => navigation.setOptions({ statusBarStyle: 'dark' });
  }, [dark, navigation]);
  const { shape, pad, by } = useBoardLayout();
  const edge = { paddingLeft: pad + insets.left, paddingRight: pad + insets.right };
  const tile = by(30, 37, 37, 37);
  return (
    <>
      {onScreen && dark ? <StatusBar style="light" /> : null}
      <View style={{ paddingTop: insets.top, backgroundColor: c.band }}>
        <View style={[styles.stripe, { backgroundColor: c.sign }]} />
        <View style={[styles.band, edge, { minHeight: by(52, 56, 56, 68) }]}>
          <View style={[styles.inline, styles.shrink, { gap: 10 }]}>
            <View style={[styles.tile, { width: tile, height: tile, backgroundColor: c.bandTile }]}>
              <Plane size={19} color={c.bandTileInk} />
            </View>
            <T size={by(16.2, 18.4, 18.4, 18.4)} weight={800} c="bandInk" line={1.17} style={styles.shrink} maxFontSizeMultiplier={1.35}>
              Vacation Price Tracker
            </T>
          </View>
          {locked ? null : (
            <View style={styles.inline}>
              {shape === 'phone' ? null : (
                <>
                  <BandLink icon={home ? Plane : ArrowLeft} label="Trips" testID="board-trips" onPress={onTrips} />
                  <BandLink icon={MessageSquare} label="Chat" testID="board-chat" onPress={onChat} />
                </>
              )}
              <Pressable
                testID="settings-cog"
                accessibilityRole="button"
                accessibilityLabel="Settings"
                onPress={() => router.push('/settings')}
                style={styles.iconButton}
              >
                <Settings size={20} color={c.bandInk} />
              </Pressable>
            </View>
          )}
        </View>
      </View>
    </>
  );
}

/** The phone's Trips and Chat bar. Nothing on a wider screen, where the band has both. */
export function BoardTabs({
  onTrips,
  onChat,
  on = 'trips',
}: Places & { on?: 'trips' | 'chat' }): React.JSX.Element | null {
  const c = useTheme().tokens.color;
  const insets = useSafeAreaInsets();
  const { shape } = useBoardLayout();
  if (shape !== 'phone') return null;
  return (
    <View
      style={[
        styles.tabs,
        { borderTopColor: c.soft, backgroundColor: c.surface, paddingBottom: Math.max(4, insets.bottom) },
      ]}
    >
      <Tab icon={Plane} label="Trips" on={on === 'trips'} onPress={onTrips} />
      <Tab icon={MessageSquare} label="Chat" on={on === 'chat'} onPress={onChat} />
    </View>
  );
}

function BandLink({
  icon: Icon,
  label,
  testID,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  testID: string;
  onPress: () => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.link}>
      <Icon size={18} color={c.bandInk} />
      <T size={16} weight={700} c="bandInk" maxFontSizeMultiplier={1.35}>
        {label}
      </T>
    </Pressable>
  );
}

function Tab({
  icon: Icon,
  label,
  on = false,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  on?: boolean;
  onPress: () => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const color = on ? c.ink : c.muted;
  return (
    <Pressable
      testID={`board-tab-${label.toLowerCase()}`}
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={styles.tab}
    >
      {on ? <View style={[styles.tabMark, { backgroundColor: c.sign }]} /> : null}
      <Icon size={20} color={color} />
      <T size={15} weight={800} c={on ? 'ink' : 'muted'} maxFontSizeMultiplier={1.6}>
        {label}
      </T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  inline: { flexDirection: 'row', alignItems: 'center' },
  stripe: { position: 'absolute', top: 0, left: 0, right: 0, height: 4 },
  band: {
    width: '100%',
    maxWidth: PAGE_MAX_WIDTH,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    paddingVertical: 4,
  },
  tile: { alignItems: 'center', justifyContent: 'center', borderRadius: 7 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 10 },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  tabs: { flexDirection: 'row', justifyContent: 'center', gap: 10, paddingTop: 4, paddingHorizontal: 14, borderTopWidth: 1 },
  tab: { flex: 1, maxWidth: 190, minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  tabMark: { position: 'absolute', top: -4, left: 0, right: 0, height: 4 },
});
