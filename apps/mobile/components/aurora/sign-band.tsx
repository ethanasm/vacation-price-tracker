import React, { type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, type LucideIcon } from '@/lib/icons';
import { useTheme, displayLineHeight } from '@/lib/theme';
import { PAGE_GUTTER } from '@/lib/layout/page-gutter';
import { MAX_TEXT_SCALE } from '@/lib/layout/text-size';

/**
 * True inside a SignBand. The band keeps its light (sign) colours in both
 * schemes, so controls drawn on it (SettingsCog, Pictogram) switch from the
 * theme's ink to `signInk` — the mobile twin of wf.css's `.band { --ink: … }`
 * re-scoping.
 */
const OnSignContext = React.createContext(false);

/** Whether the caller is rendered on the sign band. */
export function useOnSign(): boolean {
  return React.useContext(OnSignContext);
}

/**
 * Marks a custom sign-coloured header (one that cannot use SignBand's fixed
 * title layout, like trip detail's name + route codes band) as the band, so
 * Button, Pictogram and SettingsCog inside it take the on-sign colours.
 */
export function OnSignProvider({ children }: { children: ReactNode }): React.JSX.Element {
  return <OnSignContext.Provider value>{children}</OnSignContext.Provider>;
}

export interface SignBandProps {
  title: string;
  kicker?: string;
  subtitle?: string;
  /**
   * Labelled back control on the left of the top row. `testID` defaults to
   * `sign-band-back`; screens whose back/close control carries a Maestro
   * contract testID (`settings-back`, `create-trip-close`) pass it here.
   * `icon` defaults to a left arrow; the form modals pass `X` for Close.
   */
  back?: { label: string; onPress: () => void; testID?: string; icon?: LucideIcon };
  actions?: ReactNode;
}

/**
 * The yellow sign band every signed-in screen opens with: a top row (labelled
 * back button on the left, page actions on the right) above the kicker, page
 * title and subtitle. Sign colours in both schemes; the status bar over it is
 * dark content (app/_layout.tsx).
 */
export function SignBand({ title, kicker, subtitle, back, actions }: SignBandProps): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const BackIcon = back?.icon ?? ArrowLeft;
  const insets = useSafeAreaInsets();
  const c = tokens.color;
  const titleSize = tokens.type.pageTitle.byWidth?.[widthClass] ?? tokens.type.pageTitle.fontSize;
  const showTopRow = back !== undefined || actions !== undefined;

  return (
    <OnSignContext.Provider value>
      <View
        testID="sign-band"
        style={[
          styles.band,
          {
            backgroundColor: c.sign,
            paddingTop: insets.top,
            paddingLeft: PAGE_GUTTER[widthClass] + insets.left,
            paddingRight: PAGE_GUTTER[widthClass] + insets.right,
          },
        ]}
      >
        {showTopRow ? (
          <View style={styles.topRow}>
            {back ? (
              <Pressable
                testID={back.testID ?? 'sign-band-back'}
                accessibilityRole="button"
                accessibilityLabel={back.label}
                onPress={back.onPress}
                style={({ pressed }) => [styles.back, { opacity: pressed ? 0.6 : 1 }]}
              >
                <BackIcon size={20} color={c.signInk} strokeWidth={2} />
                <Text style={[styles.backLabel, { color: c.signInk, fontFamily: tokens.font[700] }]}>
                  {back.label}
                </Text>
              </Pressable>
            ) : (
              <View />
            )}
            {actions ? <View style={styles.actions}>{actions}</View> : null}
          </View>
        ) : null}
        {kicker ? (
          <Text style={[styles.kicker, { color: c.signMuted, fontFamily: tokens.font[700] }]}>{kicker}</Text>
        ) : null}
        <Text
          accessibilityRole="header"
          maxFontSizeMultiplier={MAX_TEXT_SCALE.title}
          style={{
            color: c.signInk,
            fontFamily: tokens.font[tokens.type.pageTitle.weight],
            fontSize: titleSize,
            lineHeight: displayLineHeight(titleSize),
            letterSpacing: -0.01 * titleSize,
          }}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text style={[styles.subtitle, { color: c.signMuted, fontFamily: tokens.font[700] }]}>{subtitle}</Text>
        ) : null}
      </View>
    </OnSignContext.Provider>
  );
}

const styles = StyleSheet.create({
  band: { paddingBottom: 18 },
  topRow: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  back: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 8 },
  backLabel: { fontSize: 15 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 8 },
  kicker: { fontSize: 14.5 },
  subtitle: { fontSize: 15, marginTop: 4 },
});
