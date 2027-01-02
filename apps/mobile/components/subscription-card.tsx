import React from 'react';
import { Alert, Platform, StyleSheet, Text, View } from 'react-native';
import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '@/lib/api/provider';
import { CreditCard } from '@/lib/icons';
import {
  APPLE_SUBSCRIPTIONS_URL,
  APPLE_WITHDRAWAL,
  inEurope,
  money,
  paysTwice,
  showsPlan,
  subscriptionText,
  UNPAID_DETAIL,
  unpaidStore,
  type Plan,
} from '@/lib/plan';
import { MAX_TEXT_SCALE } from '@/lib/layout/text-size';
import { useTheme } from '@/lib/theme';
import { useFreshPlanOnReturn } from '@/lib/use-app-return';
import { AuroraCard, Button, Pictogram } from './aurora';

const onTheWebsite = (canWithdraw: boolean): string =>
  `To change${canWithdraw ? ', cancel or withdraw from' : ' or cancel'} it, sign in on the website.`;

/**
 * Settings: what the person pays for, and where they change or cancel it. Web
 * twin: components/billing/subscription-panel.tsx. A web subscription is named
 * without a link, because Apple doesn't allow one to a page that takes payments.
 */
export function SubscriptionDetails({ plan, now }: { plan: Plan; now: number }): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const router = useRouter();

  const strong = { color: c.ink, fontFamily: tokens.font[700], fontSize: 14.5, lineHeight: 20 };
  const muted = { color: c.muted, fontFamily: tokens.font[500], fontSize: 13.5, lineHeight: 19 };

  const row = (key: string, store: Plan['store'], title: string, detail: string, canWithdraw = false) => (
    <View key={key} style={styles.item}>
      <Text style={strong}>{`${title} ${store === 'app_store' ? 'with Apple' : 'on the website'}`}</Text>
      <Text style={muted}>{detail}</Text>
      {store === 'app_store' && canWithdraw ? <Text style={muted}>{APPLE_WITHDRAWAL}</Text> : null}
      {store === 'app_store' ? (
        <Button
          label="Manage subscription"
          variant="secondary"
          onPress={() => {
            Linking.openURL(APPLE_SUBSCRIPTIONS_URL).catch(() =>
              Alert.alert('Could not open the page', APPLE_SUBSCRIPTIONS_URL),
            );
          }}
          testID="settings-manage-subscription"
        />
      ) : (
        <Text style={muted}>
          {Platform.OS === 'ios'
            ? `You subscribed on the web. ${onTheWebsite(canWithdraw)}`
            : onTheWebsite(canWithdraw)}
        </Text>
      )}
    </View>
  );

  const unpaid = unpaidStore(plan);
  if (unpaid) {
    return row(unpaid, unpaid, 'Payment problem', UNPAID_DETAIL);
  } else if (plan.subscriptions.length === 0) {
    return (
      <>
        <Text style={muted}>You don’t have a subscription.</Text>
        <Button label="See the price" onPress={() => router.push('/subscribe')} testID="settings-see-price" />
      </>
    );
  } else {
    return (
      <>
        {paysTwice(plan) ? (
          <Text accessibilityRole="alert" style={strong}>
            You’re paying twice: with Apple and on the website. One is enough for both, so cancel the other.
          </Text>
        ) : null}
        {plan.subscriptions.map((found) => {
          const price = typeof found.price === 'number' ? money(found.price, found.currency) : null;
          const { title, detail } = subscriptionText(found, price, now);
          return row(`${found.store} ${found.until}`, found.store, title, detail, found.store === 'app_store' ? inEurope(plan) : Boolean(found.withdraw_until));
        })}
      </>
    );
  }
}

/** Settings' card for it. */
export function SubscriptionCard(): React.JSX.Element | null {
  const { tokens } = useTheme();
  const c = tokens.color;
  const api = useApiClient();
  const now = useFreshPlanOnReturn();
  const { data: plan, isError, isFetching, refetch } = useQuery({ queryKey: ['plan'], queryFn: () => api.getPlan() });
  let body: React.ReactNode;
  if (!plan && isError) {
    body = (
      <>
        <Text style={{ color: c.muted, fontFamily: tokens.font[500], fontSize: 13.5, lineHeight: 19 }}>This didn’t load.</Text>
        <Button
          label="Try again"
          variant="secondary"
          loading={isFetching}
          onPress={() => void refetch()}
          testID="settings-plan-retry"
        />
      </>
    );
  } else if (!showsPlan(plan)) {
    return null;
  } else {
    body = <SubscriptionDetails plan={plan} now={now} />;
  }
  return (
    <AuroraCard style={styles.card} testID="settings-subscription-card">
      <View style={styles.title}>
        <Pictogram icon={CreditCard} size="sm" />
        <Text
          accessibilityRole="header"
          maxFontSizeMultiplier={MAX_TEXT_SCALE.section}
          style={{
            color: c.ink,
            fontFamily: tokens.font[tokens.type.sectionTitle.weight],
            fontSize: tokens.type.sectionTitle.fontSize,
            flexShrink: 1,
          }}
        >
          Subscription
        </Text>
      </View>
      {body}
    </AuroraCard>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: 16, gap: 10 },
  title: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  item: { gap: 6 },
});
