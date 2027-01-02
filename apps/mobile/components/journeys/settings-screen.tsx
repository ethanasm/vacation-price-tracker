import React from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, View } from 'react-native';
import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FormField } from '@/components/aurora/form-field';
import { AiConsent } from '@/components/chat/ai-consent';
import { Action, Head, Hint, TextLink, useSpoken } from '@/components/compare/parts';
import { problemText } from '@/components/compare/use-comparison';
import { usePush } from '@/components/push-toggle-row';
import { SubscriptionDetails } from '@/components/subscription-card';
import { MODAL_CLOSE_MS, useFocusTargets } from '@/components/trip-detail/focus';
import { PressRow } from '@/components/trip-detail/press-row';
import { Note, Save, Sheet } from '@/components/trip-detail/sheets';
import { T } from '@/components/trip-detail/text';
import { useBoardLayout } from '@/components/trip-detail/use-board-layout';
import { useAiSharing } from '@/components/use-ai-sharing';
import { useDeleteAccount } from '@/components/use-delete-account';
import { useUnlock } from '@/components/use-purchase';
import { AI_CONSENT } from '@/lib/ai-sharing';
import type { CurrentUser } from '@/lib/api/client';
import { useApiClient } from '@/lib/api/provider';
import { WEB_URL } from '@/lib/env';
import { ArrowLeft, ChevronRight, type LucideIcon, Settings, Users } from '@/lib/icons';
import { DELETE_CONFIRMATION, isDeleteConfirmed, legalUrl } from '@/lib/legal';
import { PINPOINTS_URL } from '@/lib/pinpoints';
import { deletionNote, type Plan, planStatus, showsPlan } from '@/lib/plan';
import { store } from '@/lib/store';
import { useTheme } from '@/lib/theme';
import { useFreshPlanOnReturn } from '@/lib/use-app-return';
import { Leave, LEAVE_TITLES, RESTORE_TITLES, RestoreResult, type RestoreProblem } from './account-sheets';
import { LOOKS, type Look, setLook, useLook } from './appearance';
import { Page, PageTitle, Toggle } from './parts';
import { say } from './toast';

type Open = 'plan' | 'pinpoints' | 'switch' | 'leave' | 'notices' | 'theme' | 'ai' | 'delete' | RestoreProblem;
const TITLES: Record<Open, string> = {
  plan: 'Manage subscription',
  pinpoints: 'Pinpoints',
  ...LEAVE_TITLES,
  notices: 'Notifications',
  theme: 'Appearance',
  ai: AI_CONSENT.title,
  delete: 'Delete account?',
  ...RESTORE_TITLES,
};

/** Android has no push yet. */
const HAS_PUSH = Platform.OS === 'ios';

const openUrl = (url: string): void => void Linking.openURL(url).catch(() => say('Couldn’t open the page'));
const openPage = (page: Parameters<typeof legalUrl>[1]) => () => openUrl(legalUrl(WEB_URL, page));

/** Account, preferences, privacy and support. Open to an account with no plan too. Web twin: settings-page.tsx. */
export function SettingsScreen({
  admin,
  developer,
}: {
  admin: (userId: string) => React.ReactNode;
  developer: React.ReactNode;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const api = useApiClient();
  const router = useRouter();
  const queryClient = useQueryClient();
  const now = useFreshPlanOnReturn();
  const { shape } = useBoardLayout();
  const { focus, returnTo } = useFocusTargets();
  const look = useLook();
  const remove = useDeleteAccount();
  const ai = useAiSharing();
  const { restore: restoring } = useUnlock();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.getMe() });
  const planQuery = useQuery({ queryKey: ['plan'], queryFn: () => api.getPlan() });
  const plan = planQuery.data ?? null;
  const user = me.data;
  const locked = user?.locked === true;
  const push = usePush(user ? user.push_notifications_enabled !== false : false);

  // The sheet's name outlives its closing, so its words stay while it fades.
  const [sheet, setSheet] = React.useState<{ kind: Open; open: boolean }>({ kind: 'plan', open: false });
  const show = (kind: Open) => setSheet({ kind, open: true });
  const close = () => {
    // Once the account is being deleted there is no way back.
    if (remove.isPending) return;
    setSheet((was) => ({ ...was, open: false }));
    returnTo(sheet.kind);
  };
  /** One sheet at a time: iOS drops one shown while another is closing. */
  const swap = (kind: Open) => {
    setSheet((was) => ({ ...was, open: false }));
    setTimeout(() => show(kind), MODAL_CLOSE_MS);
  };

  const restore = useMutation({
    mutationFn: async () => {
      await restoring();
      // An account that is open already says nothing about Apple, so look at what it has.
      return queryClient.fetchQuery({ queryKey: ['plan'], queryFn: () => api.getPlan(), staleTime: 0 });
    },
    onSuccess: (found: Plan) => {
      if (found.subscriptions.some((each) => each.store === 'app_store')) {
        setSheet((was) => ({ ...was, open: false }));
        say('Purchase restored');
      } else show(found.payment_failed ? 'unpaid' : 'none');
    },
    onError: () => show('failed'),
  });

  const row = (kind: Open, title: string, about?: string) => (
    <Row ref={focus(kind)} testID={`settings-${kind}`} title={title} about={about} onPress={() => show(kind)} />
  );
  const back = () => (router.canGoBack() ? router.back() : router.replace(locked ? '/subscribe' : '/'));
  const channels = user
    ? [user.email_notifications_enabled && 'Email', HAS_PUSH && push.on && 'Push'].filter(Boolean)
    : [];
  const nothingHeld = plan !== null && plan.subscriptions.length === 0 && !plan.payment_failed;

  const account = (
    <Group icon={Users} title="Account">
      {!plan && planQuery.isError ? (
        <Row testID="settings-plan-retry" title="Subscription" about="This didn’t load. Try again" onPress={() => void planQuery.refetch()} />
      ) : null}
      {showsPlan(plan) ? (
        locked && nothingHeld ? (
          <Row testID="settings-see-price" title="Subscription" about={planStatus(plan, now)} onPress={() => router.dismissTo('/subscribe')} />
        ) : (
          row('plan', 'Subscription', planStatus(plan, now))
        )
      ) : null}
      {showsPlan(plan) && store ? (
        <Row
          testID="settings-restore"
          title="Restore purchase"
          about={restore.isPending ? 'Checking…' : 'Check your Apple Account'}
          disabled={restore.isPending}
          onPress={() => restore.mutate()}
        />
      ) : null}
      {row('pinpoints', 'Pinpoints', 'Saved routes and account help')}
      {row('switch', 'Switch account', 'Clear the current draft')}
      {row('leave', 'Sign out', 'Keep trips with this account')}
    </Group>
  );
  const rest = (
    <>
      <Group icon={Settings} title="Preferences">
        {user ? row('notices', 'Notifications', channels.join(' and ') || 'Off') : null}
        {row('theme', 'Appearance', LOOKS[look])}
        {user ? row('ai', 'AI Assistant', ai.allowed ? 'Allowed' : 'Off') : null}
        {me.isError && !user ? (
          <Row testID="settings-retry" title="Your settings didn’t load" about="Try again" onPress={() => void me.refetch()} />
        ) : null}
        {me.isLoading ? <ActivityIndicator color={c.ink} style={styles.spinner} testID="settings-loading" /> : null}
      </Group>
      <Group icon={Settings} title="Privacy & support">
        <Row testID="settings-legal-privacy" link title="Privacy" onPress={openPage('privacy')} />
        <Row testID="settings-legal-terms" link title="Terms of use" onPress={openPage('terms')} />
        <Row testID="settings-legal-support" link title="Get help" onPress={openPage('support')} />
        <TextLink ref={focus('delete')} c="stop" size={16} label="Delete account" testID="settings-delete-account" onPress={() => show('delete')} />
      </Group>
    </>
  );

  return (
    <Page testID="settings-page" locked={locked}>
      <View style={styles.column}>
        <TextLink size={16} before={ArrowLeft} label={locked ? 'Subscription' : 'Trips'} testID="settings-back" onPress={back} />
        <PageTitle>Settings</PageTitle>
        <Hint size={15}>{user?.email ?? ' '}</Hint>
        <View style={[styles.grid, shape === 'phone' ? null : styles.wide]}>
          <View style={shape === 'phone' ? null : styles.half}>{account}</View>
          <View style={shape === 'phone' ? null : styles.half}>{rest}</View>
        </View>
        {user?.is_admin ? admin(user.id) : null}
        {developer}
      </View>
      <Sheet title={TITLES[sheet.kind]} open={sheet.open} onClose={close}>
        {sheet.kind === 'plan' && plan ? (
          <View style={styles.choices}>
            <SubscriptionDetails plan={plan} now={now} />
            <Action quiet label="Done" onPress={close} />
          </View>
        ) : null}
        {sheet.kind === 'pinpoints' ? <Pinpoints /> : null}
        {sheet.kind === 'switch' || sheet.kind === 'leave' ? <Leave locked={locked} onClose={close} /> : null}
        {sheet.kind === 'notices' && user ? <Notices user={user} push={push} onClose={close} /> : null}
        {sheet.kind === 'theme' ? <Looks look={look} /> : null}
        {sheet.kind === 'ai' ? (
          <AiConsent allowed={ai.allowed === true} saving={ai.saving} onAnswer={ai.answer} onClose={close} />
        ) : null}
        {sheet.kind === 'delete' ? <Delete remove={remove} plan={plan} planFailed={planQuery.isError} onClose={close} /> : null}
        {sheet.kind === 'failed' || sheet.kind === 'none' || sheet.kind === 'unpaid' ? (
          <RestoreResult
            problem={sheet.kind}
            busy={restore.isPending}
            onRetry={() => restore.mutate()}
            onSwitch={() => swap('switch')}
            onClose={close}
          />
        ) : null}
      </Sheet>
    </Page>
  );
}

function Group({ icon, title, children }: { icon: LucideIcon; title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <View style={styles.group}>
      <View style={styles.head}>
        <Head icon={icon} size={19.2}>
          {title}
        </Head>
      </View>
      {children}
    </View>
  );
}

function Row({
  title,
  about,
  link = false,
  disabled = false,
  testID,
  onPress,
  ref,
}: {
  title: string;
  about?: string;
  /** Opens in the browser. */
  link?: boolean;
  disabled?: boolean;
  testID: string;
  onPress: () => void;
  ref?: React.Ref<React.ComponentRef<typeof View>>;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <PressRow
      ref={ref}
      testID={testID}
      accessibilityRole={link ? 'link' : 'button'}
      accessibilityLabel={about ? `${title}, ${about}` : title}
      accessibilityHint={link ? 'Opens in your browser' : undefined}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.row, { borderColor: c.soft }]}
    >
      <View style={styles.shrink}>
        <T size={16} weight={700}>
          {title}
        </T>
        {about ? (
          <T size={15} c="muted">
            {about}
          </T>
        ) : null}
      </View>
      <ChevronRight size={18} color={c.ink} />
    </PressRow>
  );
}

function Pinpoints(): React.JSX.Element {
  return (
    <View>
      <Note>
        Explore destinations in Pinpoints. A saved route can start a trip here. Your accounts and subscriptions stay
        separate.
      </Note>
      <Note>
        Sign in to both apps with the same verified address. A private relay address may need help confirming
        ownership. Accounts never merge automatically.
      </Note>
      <Note>Manage any separate Pinpoints Pro subscription in Pinpoints Settings. Changing Tracker doesn’t cancel it.</Note>
      <View style={styles.choices}>
        <Save label="Open Pinpoints" testID="open-pinpoints" onPress={() => openUrl(PINPOINTS_URL)} />
        <Action quiet label="Get help" onPress={openPage('support')} />
      </View>
    </View>
  );
}

function Notices({
  user,
  push,
  onClose,
}: {
  user: CurrentUser;
  push: ReturnType<typeof usePush>;
  onClose: () => void;
}): React.JSX.Element {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const [email, setEmail] = React.useState(user.email_notifications_enabled);
  // Untouched, it follows what the phone allows.
  const [wanted, setWanted] = React.useState<boolean | null>(null);
  const save = useMutation({
    mutationFn: async () => {
      if (email !== user.email_notifications_enabled) {
        const { email_notifications_enabled } = await api.updatePreferences({ email_notifications_enabled: email });
        queryClient.setQueryData<CurrentUser>(['me'], (was) => was && { ...was, email_notifications_enabled });
      }
      return wanted === null || wanted === push.on || (await push.change(wanted));
    },
    onSuccess: (done) => {
      if (!done) {
        // This phone doesn't allow them, and has just been asked.
        setWanted(null);
        return;
      }
      say('Preferences saved');
      onClose();
    },
  });
  const wrong = save.isError ? problemText(save.error) : null;
  useSpoken(wrong);
  return (
    <View>
      <Toggle label="Email" value={email} disabled={save.isPending} onChange={setEmail} testID="settings-email-toggle" />
      {HAS_PUSH ? (
        <Toggle
          label="Push notifications"
          hint="On this phone"
          value={wanted ?? push.on}
          disabled={save.isPending || push.busy}
          onChange={setWanted}
          testID="settings-push-toggle"
        />
      ) : null}
      <Note>These apply to the price alerts of every trip. Each trip has its own price target.</Note>
      {wrong ? (
        <T size={15} weight={700} c="stop" accessibilityLiveRegion="polite" style={styles.wrong}>
          {wrong}
        </T>
      ) : null}
      <Save label={save.isPending ? 'Saving…' : 'Save preferences'} testID="settings-save-notices" disabled={save.isPending} onPress={() => save.mutate()} />
    </View>
  );
}

function Looks({ look }: { look: Look }): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <View>
      <View accessibilityRole="radiogroup" style={[styles.looks, { backgroundColor: c.surfaceAlt }]}>
        {(Object.keys(LOOKS) as Look[]).map((each) => (
          <Pressable
            key={each}
            testID={`look-${each}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: look === each }}
            onPress={() => setLook(each)}
            style={[styles.look, look === each ? { backgroundColor: c.sign } : null]}
          >
            <T size={15.5} weight={700} c={look === each ? 'signInk' : 'ink'}>
              {LOOKS[each]}
            </T>
          </Pressable>
        ))}
      </View>
      <Note>Automatic follows this phone’s own setting.</Note>
    </View>
  );
}

function Delete({
  remove,
  plan,
  planFailed,
  onClose,
}: {
  remove: ReturnType<typeof useDeleteAccount>;
  plan: Plan | null;
  planFailed: boolean;
  onClose: () => void;
}): React.JSX.Element {
  const [typed, setTyped] = React.useState('');
  const note = deletionNote(plan, planFailed);
  return (
    <View>
      <Note>
        {`This permanently removes your account, all your trips, saved prices, reminders and conversations.${note ? ` ${note}` : ''}`}
      </Note>
      <TextLink label="What gets deleted" onPress={openPage('account-deletion')} />
      <FormField
        label={`Type ${DELETE_CONFIRMATION} to confirm`}
        value={typed}
        onChangeText={setTyped}
        autoCapitalize="characters"
        testID="settings-delete-account-input"
      />
      <View style={styles.choices}>
        <Save
          danger
          label={remove.isPending ? 'Deleting…' : 'Delete account'}
          testID="settings-delete-account-confirm"
          disabled={!isDeleteConfirmed(typed) || remove.isPending}
          onPress={() => remove.mutate()}
        />
        <Action quiet label="Cancel" testID="settings-delete-account-cancel" disabled={remove.isPending} onPress={onClose} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  column: { width: '100%', maxWidth: 980, alignSelf: 'center' },
  grid: { marginTop: 18 },
  wide: { flexDirection: 'row', alignItems: 'flex-start', columnGap: 56 },
  half: { flex: 1 },
  group: { marginBottom: 28 },
  head: { paddingBottom: 10 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    minHeight: 65,
    paddingVertical: 8,
    borderTopWidth: 1,
  },
  spinner: { marginVertical: 12 },
  choices: { gap: 10 },
  wrong: { marginBottom: 12 },
  looks: { flexDirection: 'row', gap: 4, marginBottom: 14, padding: 4, borderRadius: 11 },
  look: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
});
