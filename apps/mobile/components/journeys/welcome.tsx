import React from 'react';
import { Linking, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon } from '@/components/app-icon';
import { OnSignProvider } from '@/components/aurora';
import { KeyboardScrollView } from '@/components/keyboard-scroll';
import { PROVIDER_MARKS } from '@/components/provider-marks';
import { ReviewSignInForm } from '@/components/review-sign-in';
import { T } from '@/components/trip-detail/text';
import { useAuth, type SignInProvider } from '@/lib/auth';
import { noteDeleted, wasDeleted } from '@/lib/auth/deleted-note';
import { WEB_URL } from '@/lib/env';
import { AlertCircle } from '@/lib/icons';
import { PAGE_MAX_WIDTH } from '@/lib/layout/trip-board-layout';
import { legalUrl } from '@/lib/legal';
import { useTheme } from '@/lib/theme';
import { SampleBoard } from './sample-board';

const BOARD_MAX = 560;
const SPLIT = 1000;

function Brand(): React.JSX.Element {
  return (
    <View style={styles.brand}>
      <AppIcon size={30} />
      <T size={16.2} weight={800} c="signInk" maxFontSizeMultiplier={1.35} style={styles.shrink}>
        Vacation Price Tracker
      </T>
    </View>
  );
}

/** Until it is known which sign-in screen the server has: only what both say. */
export function WelcomeWait(): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  return (
    <View
      testID="welcome-wait"
      style={{
        flex: 1,
        backgroundColor: useTheme().tokens.color.sign,
        paddingTop: insets.top + 12,
        paddingHorizontal: width >= 700 ? 40 : 16,
      }}
    >
      <Brand />
    </View>
  );
}

/** The sign-in screen of Release 1. Web twin: components/landing/welcome.tsx. */
export function WelcomeScreen(): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { signIn, isSigningIn, error, appleAvailable, reviewAvailable, clearError, signOutPending, finishSignOut } = useAuth();
  const [reviewing, setReviewing] = React.useState(false);
  const [deleted, setDeleted] = React.useState(wasDeleted);
  const [pressed, setPressed] = React.useState<SignInProvider | null>(null);
  const press = (provider: SignInProvider) => {
    setPressed(provider);
    void signIn(provider);
  };

  const split = width >= SPLIT;
  const pad = width >= 700 ? 40 : 16;
  const content = Math.min(width - insets.left - insets.right, PAGE_MAX_WIDTH) - 2 * pad;
  const column = split ? content * 0.46 : Math.min(content, BOARD_MAX);
  const headline = split ? 74 : width >= 700 ? 58 : Math.min(42, width * 0.108);

  const title = (words: string) => (
    <T size={headline} weight={900} c="signInk" line={1.05} tracking={-0.035} accessibilityRole="header" maxFontSizeMultiplier={1.25}>
      {words}
    </T>
  );
  const pending = signOutPending ? (
    <>
      <Problem>You’re signed out, but this phone couldn’t erase the saved sign-in. Try again before you close the app.</Problem>
      <Plain label="Try again" testID="sign-in-finish-sign-out" onPress={() => void finishSignOut()} />
    </>
  ) : null;

  let body: React.JSX.Element;
  if (deleted) {
    body = (
      <View style={{ width: column, gap: 18 }}>
        {title('Account deleted')}
        <T size={17} weight={600} c="signInk" line={1.45}>
          Your account and its trips are gone. Manage any active Apple subscription separately, in your Apple Account.
        </T>
        {pending}
        <Pressable
          testID="sign-in-return"
          accessibilityRole="button"
          onPress={() => {
            noteDeleted(false);
            setDeleted(false);
          }}
          style={({ pressed: down }) => [styles.solid, { backgroundColor: c.signInk, opacity: down ? 0.8 : 1 }]}
        >
          <T size={16} weight={700} style={{ color: c.paper }}>
            Return to sign-in
          </T>
        </Pressable>
      </View>
    );
  } else {
    body = (
      <View style={split ? styles.split : styles.stack}>
        <View style={{ width: column }}>
          {title('Know when your trip gets cheaper.')}
          <T size={17} weight={600} c="signInk" line={1.45} style={styles.lede}>
            Track flights and hotels together. We’ll check your prices on a schedule and tell you when they drop.
          </T>
          {error ? <Problem>{error}</Problem> : null}
          {pending}
          {reviewing ? (
            <View style={[styles.review, { backgroundColor: c.paper, borderColor: c.signInk }]}>
              <T size={20} weight={800} c="signInk" accessibilityRole="header">
                App Review sign-in
              </T>
              <T size={14} c="signMuted" style={styles.reviewNote}>
                For Apple’s reviewers. Everyone else signs in with Google or Apple.
              </T>
              <ReviewSignInForm
                onBack={() => {
                  clearError();
                  setReviewing(false);
                }}
              />
            </View>
          ) : (
            <>
              <View style={styles.providers}>
                <Provider name="google" busy={isSigningIn} waiting={pressed === 'google'} onPress={press} />
                {appleAvailable ? <Provider name="apple" busy={isSigningIn} waiting={pressed === 'apple'} onPress={press} /> : null}
              </View>
              {reviewAvailable ? (
                <Words
                  label="App Review sign-in"
                  testID="sign-in-review-button"
                  onPress={() => {
                    clearError();
                    setReviewing(true);
                  }}
                />
              ) : null}
            </>
          )}
          <View style={styles.terms}>
            <T size={13.5} weight={600} c="signInk">
              By continuing, you accept our
            </T>
            <Words link label="Terms" testID="sign-in-terms" onPress={() => openPage('terms')} />
            <Words link label="Privacy" testID="sign-in-privacy" onPress={() => openPage('privacy')} />
            <Words link label="Support" testID="sign-in-support" onPress={() => openPage('support')} />
          </View>
        </View>
        <SampleBoard width={column} />
      </View>
    );
  }
  return (
    <OnSignProvider>
      <View testID="welcome" style={[styles.fill, { backgroundColor: c.sign }]}>
        <KeyboardScrollView
          contentContainerStyle={{
            flexGrow: 1,
            width: '100%',
            maxWidth: PAGE_MAX_WIDTH,
            alignSelf: 'center',
            paddingTop: insets.top + 12,
            paddingBottom: insets.bottom + 28,
            paddingLeft: insets.left + pad,
            paddingRight: insets.right + pad,
          }}
        >
          <Brand />
          <View style={styles.middle}>{body}</View>
        </KeyboardScrollView>
      </View>
    </OnSignProvider>
  );
}

function openPage(page: 'terms' | 'privacy' | 'support'): void {
  void Linking.openURL(legalUrl(WEB_URL, page)).catch(() => undefined);
}

const NAMES: Record<SignInProvider, string> = { google: 'Sign in with Google', apple: 'Sign in with Apple' };

/** White in both schemes, like the sign it stands on. */
export function Provider({
  name,
  busy,
  waiting,
  onPress,
}: {
  name: SignInProvider;
  busy: boolean;
  waiting: boolean;
  onPress: (name: SignInProvider) => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const Mark = PROVIDER_MARKS[name];
  return (
    <Pressable
      testID={`sign-in-${name}-button`}
      accessibilityRole="button"
      accessibilityLabel={NAMES[name]}
      accessibilityState={{ disabled: busy, busy: busy && waiting }}
      disabled={busy}
      onPress={() => onPress(name)}
      style={({ pressed }) => [
        styles.provider,
        { backgroundColor: c.paper, borderColor: c.signInk, opacity: pressed || (busy && !waiting) ? 0.7 : 1 },
      ]}
    >
      <Mark size={17} color={c.signInk} />
      <T size={14} weight={700} c="signInk" maxFontSizeMultiplier={1.5} style={styles.shrink}>
        {busy && waiting ? 'Signing in…' : NAMES[name]}
      </T>
    </Pressable>
  );
}

function Plain({ label, testID, onPress }: { label: string; testID: string; onPress: () => void }): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={[styles.provider, styles.alone, { backgroundColor: c.paper, borderColor: c.signInk }]}
    >
      <T size={15} weight={700} c="signInk">
        {label}
      </T>
    </Pressable>
  );
}

function Words({
  label,
  testID,
  link = false,
  onPress,
}: {
  label: string;
  testID: string;
  /** Opens in the browser. */
  link?: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable
      testID={testID}
      accessibilityRole={link ? 'link' : 'button'}
      accessibilityHint={link ? 'Opens in your browser' : undefined}
      onPress={onPress}
      style={styles.words}
    >
      <T size={13.5} weight={700} c="signInk" style={styles.underline}>
        {label}
      </T>
    </Pressable>
  );
}

function Problem({ children }: { children: string }): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <View accessibilityRole="alert" style={[styles.problem, { backgroundColor: c.paper, borderColor: c.signInk }]}>
      <AlertCircle size={18} color={c.signInk} />
      <T size={14.5} weight={700} c="signInk" style={styles.shrink}>
        {children}
      </T>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  middle: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', paddingTop: 22 },
  split: { width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  stack: { gap: 26 },
  lede: { marginTop: 12, marginBottom: 18 },
  providers: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  provider: {
    flexGrow: 1,
    flexBasis: 160,
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingHorizontal: 6,
    paddingVertical: 8,
    borderWidth: 1.5,
    borderRadius: 9,
  },
  alone: { flexBasis: 'auto', marginBottom: 14 },
  terms: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, marginTop: 4 },
  words: { minHeight: 44, minWidth: 44, justifyContent: 'center' },
  underline: { textDecorationLine: 'underline' },
  problem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    marginBottom: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1.5,
    borderRadius: 9,
  },
  review: { padding: 18, borderWidth: 1.5, borderRadius: 15 },
  reviewNote: { marginTop: 4, marginBottom: 14 },
  solid: { minHeight: 50, alignItems: 'center', justifyContent: 'center', borderRadius: 9 },
});
