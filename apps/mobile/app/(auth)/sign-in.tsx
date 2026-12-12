import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';
import { AlertCircle, Bed, Bell, Plane, type LucideIcon } from 'lucide-react-native';
import { useTheme } from '@/lib/theme';
import { useAuth } from '@/lib/auth';
import { GOOGLE_G } from '@/lib/brand/google-g';
import { pictogramColors } from '@/components/aurora/pictogram';
import { Button } from '@/components/aurora';

/** Original 4-color Google "G" mark drawn from four quarter-arc paths. */
function GoogleGlyph(): React.JSX.Element {
  return (
    <Svg width={18} height={18} viewBox="0 0 48 48" accessibilityRole="image">
      <Path
        fill={GOOGLE_G.blue}
        d="M47.5 24.5c0-1.6-.14-3.16-.41-4.66H24v9.42h13.2c-.57 3.06-2.3 5.66-4.9 7.4v6.14h7.92C44.86 38.6 47.5 32.1 47.5 24.5z"
      />
      <Path
        fill={GOOGLE_G.green}
        d="M24 48c6.6 0 12.14-2.18 16.18-5.92l-7.92-6.14c-2.2 1.48-5.02 2.36-8.26 2.36-6.36 0-11.74-4.3-13.66-10.08H2.16v6.34C6.18 42.62 14.42 48 24 48z"
      />
      <Path
        fill={GOOGLE_G.yellow}
        d="M10.34 28.22c-.5-1.48-.78-3.06-.78-4.72s.28-3.24.78-4.72v-6.34H2.16A23.96 23.96 0 0 0 0 23.5c0 3.86.92 7.52 2.16 10.86l8.18-6.14z"
      />
      <Path
        fill={GOOGLE_G.red}
        d="M24 9.5c3.6 0 6.82 1.24 9.36 3.66l7.02-7.02C36.14 2.16 30.6 0 24 0 14.42 0 6.18 5.38 2.16 13.5l8.18 6.34C12.26 13.8 17.64 9.5 24 9.5z"
      />
    </Svg>
  );
}

/** Headline size per width class (wf.css `.signin h1`: 44, 64, 80). */
const HEADLINE_SIZE = { compact: 44, medium: 64, expanded: 80, wide: 80 } as const;

/**
 * Pictogram tile on the yellow screen. The screen keeps its light (sign)
 * colours in both schemes, so it draws the band's pair (ink tile, sign glyph)
 * the same way `Pictogram` does inside a `SignBand`.
 */
function SignPict({ icon: Icon, size = 'md' }: { icon: LucideIcon; size?: 'md' | 'sm' }): React.JSX.Element {
  const { tokens } = useTheme();
  const { bg, fg } = pictogramColors(tokens.color, 'sign', true);
  const side = size === 'md' ? 44 : 36;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.pict, { width: side, height: side, borderRadius: tokens.radius.chip, backgroundColor: bg }]}
    >
      <Icon size={20} color={fg} strokeWidth={2.5} />
    </View>
  );
}

export default function SignInScreen(): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const { signIn, isSigningIn, error } = useAuth();
  const c = tokens.color;
  const split = widthClass === 'expanded' || widthClass === 'wide';
  const gutter = widthClass === 'compact' ? 16 : widthClass === 'medium' ? 24 : 32;
  const headlineSize = HEADLINE_SIZE[widthClass];

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: c.sign }]}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          split ? styles.contentSplit : styles.contentStack,
          { paddingHorizontal: gutter },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={split ? styles.pitchSplit : undefined}>
          <View style={styles.brand}>
            <SignPict icon={Plane} />
            <Text style={{ color: c.signInk, fontFamily: tokens.font[800], fontSize: 17 }}>Price Tracker</Text>
          </View>
          <Text
            accessibilityRole="header"
            style={{
              color: c.signInk,
              fontFamily: tokens.font[900],
              fontSize: headlineSize,
              lineHeight: headlineSize,
              letterSpacing: -0.02 * headlineSize,
            }}
          >
            Know when your trip gets cheaper.
          </Text>
          <Text style={{ color: c.signInk, fontFamily: tokens.font[600], fontSize: 17, lineHeight: 24, marginTop: 14, maxWidth: 560 }}>
            Track the flights and hotel for a trip together, see how today&apos;s price compares with its own history, and
            get an email when it drops.
          </Text>
          <View style={styles.feat}>
            {(
              [
                [Plane, 'Flights'],
                [Bed, 'Hotels'],
                [Bell, 'Price alerts'],
              ] as const
            ).map(([icon, label]) => (
              <View key={label} style={styles.featItem}>
                <SignPict icon={icon} size="sm" />
                <Text style={{ color: c.signInk, fontFamily: tokens.font[800], fontSize: 15 }}>{label}</Text>
              </View>
            ))}
          </View>
        </View>
        <View
          style={[
            styles.card,
            split ? styles.cardSplit : null,
            { backgroundColor: c.surface, borderColor: c.signInk, borderRadius: tokens.radius.panel },
          ]}
        >
          <Text style={{ color: c.ink, fontFamily: tokens.font[800], fontSize: 22 }}>Ready to get started?</Text>
          <Text style={{ color: c.muted, fontFamily: tokens.font[500], fontSize: 15, lineHeight: 21, marginTop: 4, marginBottom: 16 }}>
            Sign in to create your first trip and start tracking prices.
          </Text>
          {error ? (
            <View
              accessibilityRole="alert"
              style={[styles.alert, { borderColor: c.stop, borderRadius: tokens.radius.control }]}
            >
              <AlertCircle size={18} color={c.stop} strokeWidth={2.5} />
              <Text style={{ flex: 1, color: c.stop, fontFamily: tokens.font[700], fontSize: 14.5 }}>{error}</Text>
            </View>
          ) : null}
          <View style={styles.buttonRow}>
            <Button
              label="Continue with Google"
              variant="secondary"
              onPress={() => void signIn()}
              loading={isSigningIn}
              testID="sign-in-google-button"
              accessibilityLabel="Continue with Google"
            />
            {isSigningIn ? null : (
              <View style={styles.glyph} pointerEvents="none">
                <GoogleGlyph />
              </View>
            )}
          </View>
          <Text style={{ color: c.muted, fontFamily: tokens.font[500], fontSize: 13, marginTop: 12 }}>
            We never store passwords.
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { flexGrow: 1, paddingTop: 24, paddingBottom: 32 },
  contentStack: { justifyContent: 'space-between', gap: 28 },
  contentSplit: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 48 },
  pitchSplit: { flex: 1.1 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 28 },
  pict: { alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  feat: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 22, rowGap: 12, marginTop: 22 },
  featItem: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  card: { width: '100%', maxWidth: 440, borderWidth: 2, padding: 22 },
  cardSplit: { flex: 0.9 },
  alert: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderWidth: 2, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 14 },
  buttonRow: { justifyContent: 'center' },
  glyph: {
    position: 'absolute',
    left: 18,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
