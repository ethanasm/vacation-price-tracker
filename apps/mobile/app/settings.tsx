/**
 * Settings — mobile twin of the web settings page (apps/web/src/app/trips/settings).
 * Notification preferences for every user, plus the operator feature-flag card
 * for admins. Fresh user state (email toggle + is_admin) comes from
 * GET /v1/auth/me rather than the cached sign-in session, so an admin promoted
 * after sign-in still sees the Admin card. Dev builds also get a "Preview
 * price-drop" card that fires a local notification, so the lock-screen /
 * heads-up rendering can be checked without waiting on a real drop.
 */
import React from 'react';
import { View, Text, ScrollView, ActivityIndicator, Alert, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { FEATURES_KEY } from '@/lib/features';
import { Mail, ShieldCheck, Wrench, type LucideIcon } from '@/lib/icons';

import { useTheme } from '@/lib/theme';
import { PAGE_GUTTER } from '@/lib/layout/page-gutter';
import { useApiClient } from '@/lib/api/provider';
import { AuroraCard, Button, Pictogram, SegmentedControl, SignBand, StatusChip } from '@/components/aurora';
import { ToggleRow } from '@/components/aurora/toggle-row';
import type { AppSettingItem, FeatureFlagItem, TripSummary, UserResponse } from '@/lib/api/client';
import { ensureNotificationPermissionAsync, presentLocalPriceDrop } from '@/lib/notifications';

/** Humanize a snake_case flag name for display ("beta_optimizer" → "Beta optimizer"). */
/** Flags whose name does not read well spaced out. */
const FLAG_LABELS: Record<string, string> = { multi_city_trips: 'Multi-city trips' };

function flagLabel(name: string): string {
  if (FLAG_LABELS[name]) return FLAG_LABELS[name];
  const spaced = name.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Humanize a snake_case setting value for display ("fast_flights" → "Fast Flights"). */
function valueLabel(value: string): string {
  return value
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function SectionTitle({
  children,
  icon,
  trailing,
}: {
  children: string;
  icon: LucideIcon;
  trailing?: React.ReactNode;
}): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <View style={styles.sectionTitleRow}>
      <Pictogram icon={icon} size="sm" />
      <Text
        accessibilityRole="header"
        style={{
          color: tokens.color.ink,
          fontFamily: tokens.font[tokens.type.sectionTitle.weight],
          fontSize: tokens.type.sectionTitle.fontSize,
          flexShrink: 1,
        }}
      >
        {children}
      </Text>
      {trailing}
    </View>
  );
}

function SectionCaption({ children }: { children: string }): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <Text
      style={{
        color: tokens.color.muted,
        fontFamily: tokens.font[500],
        fontSize: 13.5,
        marginTop: 8,
        marginBottom: 10,
        lineHeight: 19,
      }}
    >
      {children}
    </Text>
  );
}

function SettingSegmentRow({
  setting,
  disabled,
  onSelect,
}: {
  setting: AppSettingItem;
  disabled: boolean;
  onSelect: (value: string) => void;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  return (
    <View>
      <Text style={{ color: c.ink, fontFamily: tokens.font[700], fontSize: 14.5 }}>
        {flagLabel(setting.name)}
      </Text>
      <Text
        style={{
          color: c.muted,
          fontFamily: tokens.font[500],
          fontSize: 13,
          marginTop: 2,
        }}
      >
        {setting.description}
      </Text>
      <View style={styles.segmentGap}>
        <SegmentedControl
          accessibilityLabel={flagLabel(setting.name)}
          disabled={disabled}
          value={setting.value}
          onChange={onSelect}
          options={setting.allowed_values.map((value) => ({
            value,
            label: valueLabel(value),
            testID: `settings-setting-${setting.name}-${value}`,
          }))}
        />
      </View>
    </View>
  );
}

/** A group heading inside the Admin card: Providers, then Feature flags. */
function AdminHeading({ children, spaced }: { children: string; spaced?: boolean }): React.JSX.Element {
  const { tokens } = useTheme();
  return (
    <Text
      accessibilityRole="header"
      style={{
        color: tokens.color.ink,
        fontFamily: tokens.font[800],
        fontSize: 15,
        marginTop: spaced ? 18 : 4,
        marginBottom: 2,
      }}
    >
      {children}
    </Text>
  );
}

function AdminFlagsCard(): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const api = useApiClient();
  const queryClient = useQueryClient();

  const flagsQuery = useQuery({
    queryKey: ['feature-flags'],
    queryFn: () => api.listFeatureFlags(),
  });

  const settingsQuery = useQuery({
    queryKey: ['app-settings'],
    queryFn: () => api.listAppSettings(),
  });

  const mutation = useMutation({
    mutationFn: ({ name, enabled }: { name: string; enabled: boolean }) =>
      api.setFeatureFlag(name, enabled),
    onSuccess: (updated) => {
      queryClient.setQueryData<FeatureFlagItem[]>(['feature-flags'], (current) =>
        (current ?? []).map((flag) => (flag.name === updated.name ? updated : flag)),
      );
      // A flag can change which screens show (multi-city trips): read them again.
      void queryClient.invalidateQueries({ queryKey: FEATURES_KEY });
    },
    onError: () => {
      Alert.alert('Failed to update flag', 'Please try again.');
    },
  });

  const settingMutation = useMutation({
    mutationFn: ({ name, value }: { name: string; value: string }) =>
      api.setAppSetting(name, value),
    onSuccess: (updated) => {
      queryClient.setQueryData<AppSettingItem[]>(['app-settings'], (current) =>
        (current ?? []).map((setting) => (setting.name === updated.name ? updated : setting)),
      );
    },
    onError: () => {
      Alert.alert('Failed to update setting', 'Please try again.');
    },
  });

  const busy = mutation.isPending || settingMutation.isPending;

  return (
    <AuroraCard style={styles.card} testID="settings-admin-card">
      <SectionTitle icon={ShieldCheck}>Admin</SectionTitle>
      <SectionCaption>
        Operator feature flags — these change behavior for every user, instantly.
      </SectionCaption>
      {flagsQuery.isError || settingsQuery.isError ? (
        <Text style={{ color: c.muted, fontFamily: tokens.font[500], fontSize: 13.5 }}>
          Failed to load feature flags.
        </Text>
      ) : flagsQuery.isLoading || settingsQuery.isLoading ? (
        <ActivityIndicator color={c.ink} style={styles.cardSpinner} />
      ) : (
        <>
          {(settingsQuery.data ?? []).length > 0 ? <AdminHeading>Providers</AdminHeading> : null}
          {(settingsQuery.data ?? []).map((setting, index) => (
            <View
              key={setting.name}
              style={index > 0 ? [styles.rowDivider, { borderTopColor: c.line }] : null}
            >
              <SettingSegmentRow
                setting={setting}
                disabled={busy}
                onSelect={(value) => settingMutation.mutate({ name: setting.name, value })}
              />
            </View>
          ))}
          {(flagsQuery.data ?? []).length > 0 ? (
            <AdminHeading spaced={(settingsQuery.data ?? []).length > 0}>Feature flags</AdminHeading>
          ) : null}
          {(flagsQuery.data ?? []).map((flag, index) => (
            <View
              key={flag.name}
              style={index > 0 ? [styles.rowDivider, { borderTopColor: c.line }] : null}
            >
              <ToggleRow
                title={flagLabel(flag.name)}
                subtitle={flag.description}
                value={flag.enabled}
                disabled={busy}
                onValueChange={(next) => mutation.mutate({ name: flag.name, enabled: next })}
                testID={`settings-flag-${flag.name}`}
              />
            </View>
          ))}
        </>
      )}
    </AuroraCard>
  );
}

/**
 * Dev-only: schedule a local price-drop notification for the user's first trip,
 * so the copy names a real trip and tapping it opens that trip. The numbers are
 * made up; only the rendering is being checked.
 */
function DevNotificationPreviewCard(): React.JSX.Element {
  const queryClient = useQueryClient();
  const api = useApiClient();
  const onPreview = React.useCallback(async () => {
    try {
      const trips = await queryClient.fetchQuery<TripSummary[]>({
        queryKey: ['trips'],
        queryFn: () => api.listTrips(),
      });
      const trip = trips[0];
      if (!trip) {
        Alert.alert('No trips yet', 'Add a trip first so the preview has something to open.');
        return;
      }
      if (!(await ensureNotificationPermissionAsync())) {
        Alert.alert('Notifications are off', 'Allow notifications for this app to see the preview.');
        return;
      }
      await presentLocalPriceDrop({ tripName: trip.name, threshold: 750, total: 724, tripId: trip.id });
    } catch {
      Alert.alert('Preview failed', 'Could not schedule the notification.');
    }
  }, [api, queryClient]);

  return (
    <AuroraCard style={styles.card} testID="settings-dev-card">
      <SectionTitle icon={Wrench} trailing={<StatusChip kind="learn" label="Dev builds only" />}>
        Developer
      </SectionTitle>
      <SectionCaption>Fire a local price-drop notification to check how it renders.</SectionCaption>
      <Button
        label="Preview price-drop"
        variant="secondary"
        onPress={() => void onPreview()}
        testID="settings-preview-notification"
      />
    </AuroraCard>
  );
}

export default function SettingsScreen(): React.JSX.Element {
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  const router = useRouter();
  const api = useApiClient();
  const queryClient = useQueryClient();

  const meQuery = useQuery({ queryKey: ['me'], queryFn: () => api.getMe() });

  const emailMutation = useMutation({
    mutationFn: (next: boolean) => api.updatePreferences({ email_notifications_enabled: next }),
    onSuccess: (updated) => {
      queryClient.setQueryData<UserResponse>(['me'], (current) =>
        current ? { ...current, email_notifications_enabled: updated.email_notifications_enabled } : current,
      );
    },
    onError: () => {
      Alert.alert('Failed to update settings', 'Please try again.');
    },
  });

  return (
    <View style={[styles.fill, { backgroundColor: c.bg }]}>
      <SignBand title="Settings" back={{ label: 'Back', onPress: () => router.back(), testID: 'settings-back' }} />

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingHorizontal: PAGE_GUTTER[widthClass] }]}
        testID="settings-scroll-region"
      >
        <View style={styles.column}>
        <AuroraCard style={styles.card}>
          <SectionTitle icon={Mail}>Notifications</SectionTitle>
          <SectionCaption>
            Manage how you hear about price changes on your tracked trips.
          </SectionCaption>
          {meQuery.isError ? (
            <Text style={{ color: c.muted, fontFamily: tokens.font[500], fontSize: 13.5 }}>
              Couldn’t load your settings. Pull to refresh or come back later.
            </Text>
          ) : meQuery.isLoading || !meQuery.data ? (
            <ActivityIndicator color={c.ink} style={styles.cardSpinner} testID="settings-loading" />
          ) : (
            <ToggleRow
              title="Email notifications"
              subtitle="Get a daily digest when a tracked trip drops below your price target."
              value={meQuery.data.email_notifications_enabled}
              disabled={emailMutation.isPending}
              onValueChange={(next) => emailMutation.mutate(next)}
              testID="settings-email-toggle"
            />
          )}
        </AuroraCard>

        {meQuery.data?.is_admin ? <AdminFlagsCard /> : null}

        {__DEV__ ? <DevNotificationPreviewCard /> : null}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { paddingTop: 16, paddingBottom: 32 },
  column: { width: '100%', maxWidth: 640, alignSelf: 'center' },
  card: { marginBottom: 16 },
  cardSpinner: { marginVertical: 12 },
  sectionTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  rowDivider: { borderTopWidth: 2, marginTop: 12, paddingTop: 12 },
  segmentGap: { marginTop: 10 },
});
