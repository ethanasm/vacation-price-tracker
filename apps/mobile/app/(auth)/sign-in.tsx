import React from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AlertCircle, Bed, Bell, Plane } from '@/lib/icons';
import { MAX_TEXT_SCALE } from '@/lib/layout/text-size';
import { useTheme, displayLineHeight } from '@/lib/theme';
import { PAGE_GUTTER } from '@/lib/layout/page-gutter';
import { WEB_URL } from '@/lib/env';
import { legalLinks } from '@/lib/legal';
import { useAuth, type SignInProvider } from '@/lib/auth';
import { wasDeleted } from '@/lib/auth/deleted-note';
import { PinpointsWelcome } from '@/components/journeys/pinpoints-trip';
import { useWaitingRoute } from '@/components/journeys/route-store';
import { WelcomeScreen } from '@/components/journeys/welcome';
import { Button, OnSignProvider, Pictogram } from '@/components/aurora';
import { AppIcon } from '@/components/app-icon';
import { KeyboardScrollView } from '@/components/keyboard-scroll';
import { ReviewSignInForm } from '@/components/review-sign-in';
import { PROVIDER_MARKS } from '@/components/provider-marks';

/** Headline size per width class (wf.css `.signin h1`: 44, 64, 80). */
const HEADLINE_SIZE = { compact: 44, medium: 64, expanded: 80, wide: 80 } as const;

const LEGAL_LINKS = legalLinks(WEB_URL).filter(({ page }) => page !== 'account-deletion');

export default function SignInRoute(): React.JSX.Element | null {
  const { journeysV2, signOutPending } = useAuth();
  const waiting = useWaitingRoute();
  // The layout's yellow shows through.
  if (journeysV2 === null) return null;
  if (!journeysV2) return <SignInScreen />;
  // An account that isn't fully gone from this phone comes before a route.
  return waiting && !signOutPending && !wasDeleted() ? <PinpointsWelcome waiting={waiting} /> : <WelcomeScreen />;
}

function SignInScreen(): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const { signIn, isSigningIn, error, appleAvailable, reviewAvailable, clearError, signOutPending, finishSignOut } = useAuth();
  const [reviewing, setReviewing] = React.useState(false);
  // Which button shows the spinner.
  const [pressed, setPressed] = React.useState<SignInProvider>('google');
  const press = (button: SignInProvider, action: () => Promise<void>): Promise<void> => {
    setPressed(button);
    return action();
  };
  const c = tokens.color;
  const note = { color: c.signMuted, fontFamily: tokens.font[500], fontSize: 13, lineHeight: 18 };
  const split = widthClass === 'expanded' || widthClass === 'wide';
  const gutter = PAGE_GUTTER[widthClass];
  const headlineSize = HEADLINE_SIZE[widthClass];

  return (
    <OnSignProvider>
      <SafeAreaView style={[styles.fill, { backgroundColor: c.sign }]}>
        <KeyboardScrollView
          contentContainerStyle={[
            styles.content,
            split ? styles.contentSplit : widthClass === 'medium' ? styles.contentMedium : styles.contentStack,
            { paddingHorizontal: gutter },
          ]}
        >
          <View style={split ? styles.pitchSplit : undefined}>
            <View style={styles.brand}>
              <AppIcon size={44} />
              <Text style={{ color: c.signInk, fontFamily: tokens.font[800], fontSize: 17 }}>Price Tracker</Text>
            </View>
            <Text
              accessibilityRole="header"
              maxFontSizeMultiplier={MAX_TEXT_SCALE.title}
              style={{
                color: c.signInk,
                fontFamily: tokens.font[900],
                fontSize: headlineSize,
                lineHeight: displayLineHeight(headlineSize),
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
                  <Pictogram icon={icon} size="sm" />
                  <Text style={{ color: c.signInk, fontFamily: tokens.font[800], fontSize: 15 }}>{label}</Text>
                </View>
              ))}
            </View>
          </View>
          <View
            style={[
              styles.card,
              split ? styles.cardSplit : null,
              { backgroundColor: c.paper, borderColor: c.signInk, borderRadius: tokens.radius.panel },
            ]}
          >
            <Text style={{ color: c.signInk, fontFamily: tokens.font[800], fontSize: 22 }}>
              {reviewing ? 'App Review sign-in' : 'Ready to get started?'}
            </Text>
            <Text style={{ color: c.signMuted, fontFamily: tokens.font[500], fontSize: 15, lineHeight: 21, marginTop: 4, marginBottom: 16 }}>
              {reviewing
                ? 'For Apple’s reviewers. Everyone else signs in with Google or Apple.'
                : 'Sign in to create your first trip and start tracking prices.'}
            </Text>
            {error ? (
              <View
                accessibilityRole="alert"
                style={[styles.alert, { borderColor: c.signInk, borderRadius: tokens.radius.control }]}
              >
                <AlertCircle size={18} color={c.signInk} strokeWidth={2.5} />
                <Text style={{ flex: 1, color: c.signInk, fontFamily: tokens.font[700], fontSize: 14.5 }}>{error}</Text>
              </View>
            ) : null}
            {signOutPending ? (
              <View style={styles.buttons}>
                <View
                  accessibilityRole="alert"
                  style={[styles.alert, { borderColor: c.signInk, borderRadius: tokens.radius.control }]}
                >
                  <AlertCircle size={18} color={c.signInk} strokeWidth={2.5} />
                  <Text style={{ flex: 1, color: c.signInk, fontFamily: tokens.font[700], fontSize: 14.5 }}>
                    You’re signed out, but this phone couldn’t erase the saved sign-in. Try again before you close the app.
                  </Text>
                </View>
                <Button
                  label="Try again"
                  variant="secondary"
                  onPress={() => void finishSignOut()}
                  testID="sign-in-finish-sign-out"
                />
              </View>
            ) : null}
            <View style={styles.buttons}>
              {reviewing ? (
                <ReviewSignInForm
                  onBack={() => {
                    clearError();
                    setReviewing(false);
                  }}
                />
              ) : (
                <>
                  <Button
                    label="Continue with Google"
                    variant="secondary"
                    icon={PROVIDER_MARKS.google}
                    onPress={() => void press('google', () => signIn('google'))}
                    loading={isSigningIn && pressed === 'google'}
                    disabled={isSigningIn}
                    testID="sign-in-google-button"
                  />
                  {appleAvailable ? (
                    <Button
                      label="Continue with Apple"
                      variant="secondary"
                      icon={PROVIDER_MARKS.apple}
                      onPress={() => void press('apple', () => signIn('apple'))}
                      loading={isSigningIn && pressed === 'apple'}
                      disabled={isSigningIn}
                      testID="sign-in-apple-button"
                    />
                  ) : null}
                  {reviewAvailable ? (
                    <Button
                      label="App Review sign-in"
                      variant="quiet"
                      onPress={() => {
                        clearError();
                        setReviewing(true);
                      }}
                      disabled={isSigningIn}
                      testID="sign-in-review-button"
                    />
                  ) : null}
                </>
              )}
            </View>
            {reviewing ? null : <Text style={[note, { marginTop: 12 }]}>We never store passwords.</Text>}
            {/* Web twin: SignUpTerms. */}
            <Text style={[note, { marginTop: reviewing ? 12 : 4 }]}>
              By continuing you agree to the terms. The privacy policy says what we store and why.
            </Text>
            <View style={styles.legal}>
              {LEGAL_LINKS.map(({ page, label, url }) => (
                <Pressable
                  key={page}
                  accessibilityRole="link"
                  accessibilityHint="Opens in your browser"
                  onPress={() => void Linking.openURL(url).catch(() => {})}
                  style={styles.legalLink}
                  testID={`sign-in-${page}`}
                >
                  <Text style={[note, { fontFamily: tokens.font[700], textDecorationLine: 'underline' }]}>{label}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        </KeyboardScrollView>
      </SafeAreaView>
    </OnSignProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { flexGrow: 1, paddingTop: 24, paddingBottom: 32 },
  contentStack: { justifyContent: 'space-between', gap: 28 },
  // An iPad held upright has room to spare: the card follows the pitch instead of sitting at the far end.
  contentMedium: { justifyContent: 'center', gap: 40 },
  contentSplit: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 48 },
  pitchSplit: { flex: 1.1 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 28 },
  pict: { alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  feat: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 22, rowGap: 12, marginTop: 22 },
  featItem: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  card: { width: '100%', maxWidth: 440, borderWidth: 2, padding: 22 },
  cardSplit: { flex: 0.9 },
  alert: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderWidth: 2, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 14 },
  buttons: { gap: 10 },
  legal: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 20 },
  legalLink: { minHeight: 44, justifyContent: 'center' },
});
