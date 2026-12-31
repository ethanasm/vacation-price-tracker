import React from 'react';
import { AccessibilityInfo, ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '@/lib/api/provider';
import type { CurrentUser } from '@/lib/api/client';
import { useAuth } from '@/lib/auth';
import { WEB_URL } from '@/lib/env';
import { PAGE_GUTTER } from '@/lib/layout/page-gutter';
import { legalUrl } from '@/lib/legal';
import { APPLE_SUBSCRIPTIONS_URL, offer, type Plan } from '@/lib/plan';
import { store } from '@/lib/store';
import type { StoreOffer } from '@/lib/store-client';
import { unlock, UNLOCK_WAITS } from '@/lib/subscribe';
import { errorMessage, logClientEvent } from '@/lib/telemetry';
import { MAX_TEXT_SCALE } from '@/lib/layout/text-size';
import { useTheme } from '@/lib/theme';
import { useFreshPlanOnReturn } from '@/lib/use-app-return';
import { AuroraCard, Button, SignBand } from './aurora';
import { usePushRegistration } from './push-registration';

function openUrl(url: string): void {
  Linking.openURL(url).catch(() => Alert.alert('Could not open the page', url));
}

function Body({ children, strong = false, small = false }: { children: React.ReactNode; strong?: boolean; small?: boolean }) {
  const { tokens } = useTheme();
  return (
    <Text
      style={{
        color: small ? tokens.color.muted : tokens.color.ink,
        fontFamily: tokens.font[strong ? 700 : 500],
        fontSize: small ? 13 : 15,
        lineHeight: small ? 18.5 : 21.5,
      }}
    >
      {children}
    </Text>
  );
}

function Heading({ children, size }: { children: string; size: number }) {
  const { tokens } = useTheme();
  return (
    <Text
      accessibilityRole="header"
      maxFontSizeMultiplier={MAX_TEXT_SCALE.section}
      style={{ color: tokens.color.ink, fontFamily: tokens.font[800], fontSize: size }}
    >
      {children}
    </Text>
  );
}

/** Why nothing can be bought here, or null when it can. */
function closedText(plan: Plan): string | null {
  if (!plan.checkout_open) return "Subscriptions aren't open yet. Please come back soon.";
  if (Platform.OS !== 'ios') return "You can't subscribe in this version of the app yet.";
  return store ? null : 'Update the app in the App Store to subscribe.';
}

/** For someone who closed Apple's sheet, and for someone whose purchase Apple stopped. We can't tell which. */
const ENDED =
  'Apple ended the purchase before it finished. If you didn’t cancel it, tap Restore purchase in a minute. If that ' +
  'finds nothing, try again.';

/** The price, when it is charged, and Apple's button. */
function Buy({ plan, now, item, onBought }: { plan: Plan; now: number; item: StoreOffer; onBought: () => Promise<void> }) {
  const text = offer(plan, now, { price: item.price, trialDays: item.trialDays, apple: true });
  const buy = useMutation({
    mutationFn: async () => {
      const outcome = await item.buy();
      if (outcome === 'bought') await onBought();
      return outcome;
    },
    onSuccess: (outcome) => {
      // Apple can report its own failed sign-in as a cancelled purchase too, so this may be news to the person.
      if (outcome === 'cancelled') {
        logClientEvent('store.purchase.cancelled', { message: 'Apple ended a purchase as cancelled', level: 'warn' });
        AccessibilityInfo.announceForAccessibility(ENDED);
      }
      if (outcome === 'pending') {
        Alert.alert(
          'Waiting for approval',
          'Apple still needs an approval for this purchase. Once it has it, come back here and tap Restore purchase.',
        );
      }
    },
    onError: (err) => {
      logClientEvent('store.purchase.failed', {
        message: errorMessage(err),
        context: { code: (err as { code?: string } | null)?.code },
      });
      Alert.alert("The purchase didn't go through", 'You can try again in a minute.');
    },
  });
  return (
    <>
      <Heading size={24}>{text.title}</Heading>
      <Body>{text.lead}</Body>
      <View style={styles.terms}>
        {text.terms.map(({ when, what }) => (
          <View key={when}>
            <Body strong>{when}</Body>
            <Body>{what}</Body>
          </View>
        ))}
      </View>
      <Button label={text.button} loading={buy.isPending} onPress={() => buy.mutate()} testID="subscribe-buy" />
      {buy.data === 'cancelled' ? <Body strong>{ENDED}</Body> : null}
      <Body small>
        This is the Vacation Price Tracker monthly subscription. Apple charges your Apple account and renews it every
        month until you cancel, at least 24 hours before it renews.
      </Body>
    </>
  );
}

/** What can be done about being locked, from the plan and Apple's store. */
function OfferCard({
  plan,
  now,
  userId,
  onBought,
}: {
  plan: Plan;
  now: number;
  userId: string;
  onBought: () => Promise<void>;
}) {
  const closed = closedText(plan);
  const failedAt = plan.payment_failed ? plan.store : null;
  const sells = closed === null && failedAt === null;
  const item = useQuery({
    queryKey: ['store-offer', userId],
    queryFn: async () => {
      await store?.setUser(userId);
      return (await store?.monthly()) ?? null;
    },
    enabled: sells,
  });
  if (sells && item.data) return <Buy plan={plan} now={now} item={item.data} onBought={onBought} />;

  if (sells) {
    // No price until Apple has said it: it differs by country.
    if (item.isFetching) return <ActivityIndicator style={styles.spinner} />;
    return (
      <>
        <Body>The App Store didn’t answer.</Body>
        <Button label="Try again" variant="secondary" onPress={() => void item.refetch()} testID="subscribe-retry" />
      </>
    );
  }

  // No trial is offered where nothing is sold.
  const text = offer(plan, now, { trialDays: 0 });
  let rest = <Body strong>{closed}</Body>;
  if (failedAt === 'app_store') {
    rest = (
      <>
        <Body>Your trips open again once it’s paid.</Body>
        <Button label="Fix payment with Apple" onPress={() => openUrl(APPLE_SUBSCRIPTIONS_URL)} testID="subscribe-fix" />
      </>
    );
  } else if (failedAt === 'stripe') {
    rest = <Body>You subscribed on the website. Fix the payment there, and your trips open again once it’s paid.</Body>;
  }
  return (
    <>
      <Heading size={24}>{text.title}</Heading>
      <Body>{text.lead}</Body>
      {rest}
    </>
  );
}

const LINKS = [
  { label: 'Contact support', page: 'support' },
  { label: 'Privacy policy', page: 'privacy' },
  { label: 'Terms of service', page: 'terms' },
] as const;

/** What a locked account sees instead of the app, with every way out of it. Web twin: components/billing/subscribe-screen.tsx. */
export function SubscribeScreen(): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  const api = useApiClient();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { signOut } = usePushRegistration();
  const plan = useQuery({ queryKey: ['plan'], queryFn: () => api.getPlan() });
  const userId = user?.id;

  const now = useFreshPlanOnReturn();

  /** Follow the account into the app once it is open. The gate in app/_layout.tsx does the rest. */
  const open = (me: CurrentUser): void => {
    queryClient.setQueryData<CurrentUser>(['me'], me);
    void queryClient.invalidateQueries({ queryKey: ['plan'] });
  };

  const afterBuying = async (): Promise<void> => {
    const me = await unlock(api, UNLOCK_WAITS).catch(() => null);
    if (me) open(me);
    else {
      Alert.alert(
        'Your purchase went through',
        "We haven't heard about it from Apple yet. Don't buy it again. Tap Restore purchase in a minute.",
      );
    }
  };

  const restore = useMutation({
    mutationFn: async () => {
      if (store && userId) {
        await store.setUser(userId);
        await store.restore();
      }
      return unlock(api);
    },
    onSuccess: (me) => {
      if (me) open(me);
      else if (plan.data?.payment_failed) Alert.alert("The payment hasn't gone through yet");
      else {
        Alert.alert(
          'No subscription found',
          'If you subscribed with another sign-in, sign out and use that one.',
        );
      }
    },
    onError: () => Alert.alert("Couldn't check your subscription", 'Please try again in a minute.'),
  });

  const link = { color: c.ink, fontFamily: tokens.font[700], fontSize: 14, textDecorationLine: 'underline' as const };
  return (
    <View style={[styles.fill, { backgroundColor: c.bg }]}>
      <SignBand title="Subscription" />
      <ScrollView contentContainerStyle={[styles.scroll, { paddingHorizontal: PAGE_GUTTER[widthClass] }]}>
        <View style={styles.column}>
          <AuroraCard>
            <View style={styles.stack}>
              {plan.data && userId ? (
                <OfferCard plan={plan.data} now={now} userId={userId} onBought={afterBuying} />
              ) : plan.isError ? (
                <>
                  <Body>Your plan didn’t load.</Body>
                  <Button label="Try again" onPress={() => void plan.refetch()} testID="subscribe-reload" />
                </>
              ) : (
                <ActivityIndicator style={styles.spinner} />
              )}
            </View>
          </AuroraCard>

          <AuroraCard>
            <View style={styles.stack}>
              <Heading size={18}>Already subscribed?</Heading>
              <Body>
                You’re signed in as {user?.email}. If you subscribed with another sign-in, sign out and use that one.
              </Body>
              {plan.data?.checkout_open ? (
                <Button
                  label={store ? 'Restore purchase' : 'Check again'}
                  variant="secondary"
                  loading={restore.isPending}
                  onPress={() => restore.mutate()}
                  testID="subscribe-restore"
                />
              ) : null}
              <Button label="Sign out" variant="secondary" onPress={() => void signOut()} testID="subscribe-sign-out" />
            </View>
          </AuroraCard>

          <View style={styles.links}>
            <Pressable
              accessibilityRole="link"
              onPress={() => router.push('/settings')}
              style={styles.link}
              testID="subscribe-settings"
            >
              <Text style={link}>Settings and delete account</Text>
            </Pressable>
            {LINKS.map(({ label, page }) => (
              <Pressable
                key={label}
                accessibilityRole="link"
                accessibilityHint="Opens in your browser"
                onPress={() => openUrl(legalUrl(WEB_URL, page))}
                style={styles.link}
              >
                <Text style={link}>{label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { paddingTop: 16, paddingBottom: 32 },
  column: { width: '100%', maxWidth: 640, alignSelf: 'center', gap: 16 },
  stack: { gap: 12 },
  terms: { gap: 10, marginVertical: 4 },
  spinner: { marginVertical: 16 },
  links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 20 },
  link: { minHeight: 44, justifyContent: 'center' },
});
