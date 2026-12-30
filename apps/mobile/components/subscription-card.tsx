import React from 'react';
import { Alert, Platform, StyleSheet, Text, View } from 'react-native';
import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '@/lib/api/provider';
import { CreditCard } from '@/lib/icons';
import { APPLE_SUBSCRIPTIONS_URL, showsPlan, subscriptionText, usd } from '@/lib/plan';
import { useTheme } from '@/lib/theme';
import { AuroraCard, Button, Pictogram } from './aurora';

/**
 * Settings: what the person pays for, and where they change or cancel it. Web
 * twin: components/billing/subscription-panel.tsx. A web subscription is named
 * without a link, because Apple doesn't allow one to a page that takes payments.
 */
export function SubscriptionCard(): React.JSX.Element | null {
  const { tokens } = useTheme();
  const c = tokens.color;
  const api = useApiClient();
  const router = useRouter();
  const [now] = React.useState(() => Date.now());
  const { data: plan } = useQuery({ queryKey: ['plan'], queryFn: () => api.getPlan() });
  if (!showsPlan(plan)) return null;

  const strong = { color: c.ink, fontFamily: tokens.font[700], fontSize: 14.5, lineHeight: 20 };
  const muted = { color: c.muted, fontFamily: tokens.font[500], fontSize: 13.5, lineHeight: 19 };
  const running = plan.subscriptions;
  return (
    <AuroraCard style={styles.card} testID="settings-subscription-card">
      <View style={styles.title}>
        <Pictogram icon={CreditCard} size="sm" />
        <Text
          accessibilityRole="header"
          style={{
            color: c.ink,
            fontFamily: tokens.font[tokens.type.sectionTitle.weight],
            fontSize: tokens.type.sectionTitle.fontSize,
          }}
        >
          Subscription
        </Text>
      </View>
      {running.length > 1 ? (
        <Text accessibilityRole="alert" style={strong}>
          You’re paying twice: with Apple and on the website. One is enough for both, so cancel the other.
        </Text>
      ) : null}
      {running.length === 0 ? (
        <>
          <Text style={muted}>You don’t have a subscription.</Text>
          <Button label="See the price" onPress={() => router.push('/subscribe')} testID="settings-see-price" />
        </>
      ) : null}
      {running.map((subscription) => {
        const apple = subscription.store === 'app_store';
        const { title, detail } = subscriptionText(subscription, apple ? null : usd(plan.price_usd), now);
        return (
          <View key={subscription.store} style={styles.item}>
            <Text style={strong}>{`${title} ${apple ? 'with Apple' : 'on the website'}`}</Text>
            <Text style={muted}>{detail}</Text>
            {apple ? (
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
                  ? 'You subscribed on the web. To change or cancel it, sign in on the website.'
                  : 'To change or cancel it, sign in on the website.'}
              </Text>
            )}
          </View>
        );
      })}
    </AuroraCard>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: 16, gap: 10 },
  title: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  item: { gap: 6 },
});
