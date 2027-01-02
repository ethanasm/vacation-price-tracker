import React from 'react';
import { Pressable, StyleSheet, Switch, useWindowDimensions, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardScrollView } from '@/components/keyboard-scroll';
import { BoardBand, BoardTabs } from '@/components/trip-detail/board-band';
import { BoardFill } from '@/components/trip-detail/gradients';
import { T } from '@/components/trip-detail/text';
import { useBoardLayout } from '@/components/trip-detail/use-board-layout';
import type { LucideIcon } from '@/lib/icons';
import { PAGE_MAX_WIDTH } from '@/lib/layout/trip-board-layout';
import { useTheme } from '@/lib/theme';

const LARGE_TEXT = 1.5;

/** Whether the dark card stands beside the rest, as on a landscape iPad. */
export function useSideBySide(): boolean {
  const { fontScale } = useWindowDimensions();
  return useBoardLayout().roomy && fontScale < LARGE_TEXT;
}

/** A screen in the trip page's design. `home` is the trips list, whose tabs are the app's own. */
export function Page({
  testID,
  home = false,
  locked = false,
  foot,
  children,
  ...scroll
}: {
  testID: string;
  home?: boolean;
  /** For an account with no plan: no way to the trips or the chat. */
  locked?: boolean;
  /** Stays above the tabs, however long the page is. */
  foot?: React.ReactNode;
  children: React.ReactNode;
} & Pick<React.ComponentProps<typeof KeyboardScrollView>, 'refreshControl'>): React.JSX.Element {
  const c = useTheme().tokens.color;
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { by, pad, shape } = useBoardLayout();
  const toTrips = () => (home ? undefined : router.dismissTo('/'));
  const toChat = () => (home ? router.navigate('/chat') : router.dismissTo('/chat'));
  return (
    <View testID={testID} style={[styles.fill, { backgroundColor: c.page }]}>
      <BoardBand onTrips={toTrips} onChat={toChat} home={home} locked={locked} />
      <KeyboardScrollView
        {...scroll}
        style={styles.fill}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.shell,
          {
            paddingLeft: pad + insets.left,
            paddingRight: pad + insets.right,
            paddingTop: by(16, 34, 36, 34),
            paddingBottom: shape === 'phone' ? 24 : 52 + insets.bottom,
          },
        ]}
      >
        {children}
      </KeyboardScrollView>
      {foot ? (
        <View style={[styles.foot, { backgroundColor: c.page, borderTopColor: c.soft }]}>{foot}</View>
      ) : null}
      {home || locked ? null : <BoardTabs onTrips={toTrips} onChat={toChat} />}
    </View>
  );
}

/** The page's name, and what stands at the other end of its line. */
export function PageTitle({ children, right }: { children: string; right?: React.ReactNode }): React.JSX.Element {
  const { width } = useWindowDimensions();
  const { by } = useBoardLayout();
  return (
    <View style={styles.title}>
      <T
        size={by(Math.min(34.4, width * 0.085), 46.4, 46.4, 50)}
        weight={900}
        line={1.17}
        tracking={-0.043}
        accessibilityRole="header"
        maxFontSizeMultiplier={1.5}
        style={styles.shrink}
      >
        {children}
      </T>
      {right}
    </View>
  );
}

/** Something to know or do about the page, with a button for it. */
export function Notice({
  title,
  children,
  action,
}: {
  title?: string;
  children: string;
  action?: { label: string; testID: string; disabled?: boolean; onPress: () => void };
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <View accessibilityLiveRegion="polite" style={[styles.notice, { backgroundColor: c.signTint }]}>
      <View style={styles.noticeText}>
        {title ? (
          <T size={15} weight={800}>
            {title}
          </T>
        ) : null}
        <T size={15} line={1.4}>
          {children}
        </T>
      </View>
      {action ? (
        <Pressable
          testID={action.testID}
          accessibilityRole="button"
          accessibilityState={{ disabled: action.disabled === true }}
          disabled={action.disabled}
          onPress={action.onPress}
          style={[styles.noticeButton, { opacity: action.disabled ? 0.6 : 1 }]}
        >
          <T size={15} weight={700} style={styles.underline}>
            {action.label}
          </T>
        </Pressable>
      ) : null}
    </View>
  );
}

/** The dark card with the trip, or what it costs. */
export function DarkCard({ testID, children }: { testID: string; children: React.ReactNode }): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { shape } = useBoardLayout();
  const phone = shape === 'phone';
  return (
    <View
      testID={testID}
      style={[
        styles.card,
        {
          borderColor: c.boardLine,
          backgroundColor: c.board,
          borderRadius: phone ? 15 : 18,
          paddingHorizontal: phone ? 18 : 26,
          paddingVertical: phone ? 17 : 22,
        },
      ]}
    >
      <BoardFill />
      {children}
    </View>
  );
}

export function Kicker({ children }: { children: string }): React.JSX.Element {
  const { by } = useBoardLayout();
  return (
    <T size={by(11.8, 13.4, 13.4, 13.4)} weight={700} c="boardMuted" tracking={by(0.06, 0.095, 0.095, 0.095)}>
      {children.toUpperCase()}
    </T>
  );
}

/** The card's lines, between two rules. */
export function Lines({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <View style={[styles.lines, { borderColor: useTheme().tokens.color.boardLine }]}>{children}</View>;
}

/** One line of a dark card: what, and how much. */
export function Line({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: string }): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <View accessible style={styles.line}>
      <View style={styles.inline}>
        <Icon size={18} color={c.boardMuted} />
        <T size={15.2} c="boardInk">
          {label}
        </T>
      </View>
      <T size={15.2} weight={700} c="boardInk" style={styles.value}>
        {value}
      </T>
    </View>
  );
}

/** A labelled on/off row. */
export function Toggle({
  label,
  hint,
  value,
  disabled = false,
  onChange,
  testID,
}: {
  label: string;
  hint?: string;
  value: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  testID?: string;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <View style={[styles.toggle, { borderTopColor: c.soft }]}>
      <View style={styles.noticeText}>
        <T size={16.3} weight={700}>
          {label}
        </T>
        {hint ? (
          <T size={14} c="muted">
            {hint}
          </T>
        ) : null}
      </View>
      <Switch
        testID={testID}
        accessibilityLabel={label}
        accessibilityHint={hint}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        trackColor={{ false: c.soft, true: c.primary }}
        thumbColor={value ? c.onPrimary : c.ink}
        ios_backgroundColor={c.soft}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  underline: { textDecorationLine: 'underline' },
  shell: { width: '100%', maxWidth: PAGE_MAX_WIDTH, alignSelf: 'center' },
  foot: { paddingHorizontal: 16, paddingVertical: 8, borderTopWidth: 1 },
  title: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 10,
  },
  notice: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    marginBottom: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  noticeText: { flexGrow: 1, flexShrink: 1, flexBasis: 190 },
  noticeButton: { minHeight: 44, justifyContent: 'center' },
  card: { overflow: 'hidden', borderWidth: 1 },
  lines: { marginVertical: 12, paddingVertical: 8, borderTopWidth: 1, borderBottomWidth: 1 },
  line: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14, paddingVertical: 4 },
  value: { flexShrink: 1, textAlign: 'right' },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    minHeight: 60,
    paddingVertical: 8,
    borderTopWidth: 1,
  },
});
