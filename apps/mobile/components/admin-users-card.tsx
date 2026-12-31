/**
 * Admin-only card on the settings screen, next to the feature-flag card: every
 * user with today's spend against the daily cap, and a switch that approves
 * the account or turns it off. Mobile twin of
 * apps/web/src/components/admin-users-card.tsx; the words come from
 * lib/user-access.
 */
import React from 'react';
import { View, Text, Switch, ActivityIndicator, Alert, StyleSheet } from 'react-native';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Users } from '@/lib/icons';
import { MAX_TEXT_SCALE } from '@/lib/layout/text-size';
import { useTheme } from '@/lib/theme';
import { useApiClient } from '@/lib/api/provider';
import type { UserAccessResponse } from '@/lib/api/client';
import { accessBadges, errorDetail, seatsSummary, spendText, withApproved, withUser } from '@/lib/user-access';
import { AuroraCard, Pictogram, StatusChip } from '@/components/aurora';

const USER_ACCESS_KEY = ['user-access'];

export function AdminUsersCard({ currentUserId }: { currentUserId?: string }): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const api = useApiClient();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: USER_ACCESS_KEY,
    queryFn: () => api.listUserAccess(),
  });

  const mutation = useMutation({
    mutationFn: ({ id, approved }: { id: string; approved: boolean }) => api.setUserApproved(id, approved),
    // Flip the switch right away; a refusal puts it back.
    onMutate: async ({ id, approved }) => {
      await queryClient.cancelQueries({ queryKey: USER_ACCESS_KEY });
      const previous = queryClient.getQueryData<UserAccessResponse>(USER_ACCESS_KEY);
      queryClient.setQueryData<UserAccessResponse>(USER_ACCESS_KEY, (current) =>
        current ? withApproved(current, id, approved) : current,
      );
      return { previous };
    },
    onError: (err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(USER_ACCESS_KEY, context.previous);
      Alert.alert('Failed to update user', errorDetail(err) ?? 'Please try again.');
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<UserAccessResponse>(USER_ACCESS_KEY, (current) =>
        current ? withUser(current, updated) : current,
      );
      // Seats used moves with approval; reread the summary.
      void queryClient.invalidateQueries({ queryKey: USER_ACCESS_KEY });
    },
  });

  const access = query.data;
  const muted = { color: c.muted, fontFamily: tokens.font[500], fontSize: 13.5, lineHeight: 19 };

  return (
    <AuroraCard style={styles.card} testID="settings-users-card">
      <View style={styles.titleRow}>
        <Pictogram icon={Users} size="sm" />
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
          Users
        </Text>
      </View>
      {query.isError ? (
        <Text style={[muted, styles.caption]}>Failed to load users.</Text>
      ) : query.isLoading || !access ? (
        <ActivityIndicator color={c.ink} style={styles.spinner} />
      ) : (
        <>
          <Text style={[muted, styles.caption]} testID="settings-users-summary">
            {seatsSummary(access)}
          </Text>
          {access.users.map((user, index) => {
            const badges = accessBadges(user, access.signup_requires_approval);
            return (
              <View
                key={user.id}
                testID={`settings-user-${user.id}`}
                style={[styles.row, index > 0 ? [styles.rowDivider, { borderTopColor: c.line }] : null]}
              >
                <View style={styles.rowText}>
                  <Text style={{ color: c.ink, fontFamily: tokens.font[700], fontSize: 14.5 }}>{user.email}</Text>
                  <Text style={{ color: c.muted, fontFamily: tokens.font[500], fontSize: 13, marginTop: 2 }}>
                    {spendText(user, access.cap_usd)}
                  </Text>
                  {badges.length > 0 ? (
                    <View style={styles.badges}>
                      {badges.map((badge) => (
                        <StatusChip
                          key={badge.label}
                          tone={badge.tone === 'hold' ? 'layover' : 'active'}
                          label={badge.label}
                        />
                      ))}
                    </View>
                  ) : null}
                </View>
                <Switch
                  testID={`settings-user-approved-${user.id}`}
                  value={user.approved}
                  onValueChange={(next) => mutation.mutate({ id: user.id, approved: next })}
                  // Your own account cannot be turned off (the API answers 400).
                  disabled={mutation.isPending || user.id === currentUserId}
                  trackColor={{ true: c.primary, false: c.line }}
                  thumbColor={user.approved ? c.onPrimary : c.ink}
                  ios_backgroundColor={c.line}
                  accessibilityLabel={`Approved: ${user.email}`}
                />
              </View>
            );
          })}
        </>
      )}
    </AuroraCard>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: 16 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  caption: { marginTop: 8, marginBottom: 10 },
  spinner: { marginVertical: 12 },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 },
  rowDivider: { borderTopWidth: 2, marginTop: 4, paddingTop: 12 },
  rowText: { flex: 1, paddingRight: 12 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
});
