import React from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '@/lib/api/provider';
import type { CurrentUser, UserResponse } from '@/lib/api/client';
import { isProblem } from '@/lib/api/errors';
import { useAuth, type SignInProvider } from '@/lib/auth';
import { KeyRound } from '@/lib/icons';
import { useTheme } from '@/lib/theme';
import { AuroraCard, Button, Pictogram } from './aurora';
import { PROVIDER_MARKS, PROVIDER_NAMES } from './provider-marks';

const PROVIDERS: readonly SignInProvider[] = ['google', 'apple'];

/**
 * The ways into this account, and a button for the one that is missing. Web
 * twin: components/settings/sign-in-panel.tsx. Hidden where Apple isn't offered.
 */
export function SignInCard({ user }: { user: UserResponse }): React.JSX.Element | null {
  const { tokens } = useTheme();
  const c = tokens.color;
  const api = useApiClient();
  const queryClient = useQueryClient();
  const { appleAvailable, getProof } = useAuth();

  const connect = useMutation({
    mutationFn: async (provider: SignInProvider) => {
      const proof = await getProof(provider);
      if (!proof) return null;
      return api.connectSignIn(provider === 'google' ? { provider, idToken: proof } : { provider, code: proof });
    },
    onSuccess: (updated, provider) => {
      if (!updated) return;
      queryClient.setQueryData<CurrentUser>(['me'], (current) => ({ ...current, ...updated }));
      Alert.alert(`${PROVIDER_NAMES[provider]} connected`, 'Either sign-in now opens this account.');
    },
    onError: (err, provider) => {
      const name = PROVIDER_NAMES[provider];
      Alert.alert(
        `${name} was not connected`,
        isProblem(err, 'sign-in-in-use')
          ? `That ${name} sign-in has its own Price Tracker account, or this account already uses another one. To move it here, sign in to the other account and delete it first.`
          : 'Please try again.',
      );
    },
  });

  if (!appleAvailable) return null;
  const text = { color: c.ink, fontFamily: tokens.font[700], fontSize: 14.5 };
  const muted = { color: c.muted, fontFamily: tokens.font[500], fontSize: 13.5, lineHeight: 19 };
  return (
    <AuroraCard style={styles.card} testID="settings-sign-in-card">
      <View style={styles.title}>
        <Pictogram icon={KeyRound} size="sm" />
        <Text
          accessibilityRole="header"
          style={{
            color: c.ink,
            fontFamily: tokens.font[tokens.type.sectionTitle.weight],
            fontSize: tokens.type.sectionTitle.fontSize,
          }}
        >
          Sign-in
        </Text>
      </View>
      <Text style={[muted, styles.caption]}>
        Connect both so that either one opens this account, in the app and on the website.
      </Text>
      {PROVIDERS.map((provider) => {
        const Mark = PROVIDER_MARKS[provider];
        return (
          <View key={provider} style={styles.row}>
            <View style={styles.name}>
              <Mark size={18} color={c.ink} />
              <Text style={text}>{PROVIDER_NAMES[provider]}</Text>
            </View>
            {user.sign_in_methods?.includes(provider) ? (
              <Text style={muted}>Connected</Text>
            ) : (
              <Button
                label={`Connect ${PROVIDER_NAMES[provider]}`}
                variant="secondary"
                loading={connect.isPending}
                onPress={() => connect.mutate(provider)}
                testID={`settings-connect-${provider}`}
              />
            )}
          </View>
        );
      })}
    </AuroraCard>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: 16 },
  title: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  caption: { marginTop: 8, marginBottom: 10 },
  row: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  name: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
