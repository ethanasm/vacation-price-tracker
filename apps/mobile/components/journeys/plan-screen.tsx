import React from 'react';
import { AccessibilityInfo, ActivityIndicator, StyleSheet, View } from 'react-native';
import * as Linking from 'expo-linking';
import { useRouter } from 'expo-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Action, Hint, TextLink } from '@/components/compare/parts';
import { MODAL_CLOSE_MS, useFocusTargets, type FocusTarget } from '@/components/trip-detail/focus';
import { Note, Save, Sheet } from '@/components/trip-detail/sheets';
import { T } from '@/components/trip-detail/text';
import { useApiClient } from '@/lib/api/provider';
import { useAuth } from '@/lib/auth';
import { WEB_URL } from '@/lib/env';
import { ChevronRight } from '@/lib/icons';
import { legalUrl } from '@/lib/legal';
import { APPLE_SUBSCRIPTIONS_URL, offer, type Plan, planOffer } from '@/lib/plan';
import { store } from '@/lib/store';
import type { StoreOffer } from '@/lib/store-client';
import { stillWaiting } from '@/lib/pinpoints';
import { useTheme } from '@/lib/theme';
import { useFreshPlanOnReturn } from '@/lib/use-app-return';
import { closedText, ENDED, useBuy, useStoreOffer, useUnlock } from '@/components/use-purchase';
import { Leave, LEAVE_TITLES, RESTORE_TITLES, RestoreResult, type RestoreProblem } from './account-sheets';
import { Page, PageTitle } from './parts';
import { useWaitingRoute } from './route-store';
import { say } from './toast';

const OVERLAP = 'Already paying for Pinpoints Pro? Manage it in Pinpoints Settings to avoid overlapping payments.';

/** A purchase Apple still has to approve, and one it took that the server hasn't heard of. */
type Waiting = 'pending' | 'bought';
type Open = 'switch' | Waiting | 'declined' | RestoreProblem;
const TITLES: Record<Open, string> = {
  switch: LEAVE_TITLES.switch,
  pending: 'Purchase pending',
  bought: 'Your purchase went through',
  declined: 'Purchase didn’t finish',
  ...RESTORE_TITLES,
};

const WAITING: Record<Waiting, string> = {
  pending: 'Apple hasn’t confirmed the purchase yet. Check its status before buying again.',
  bought: 'We haven’t heard about it from Apple yet. Don’t buy it again. Check its status in a minute.',
};
/** What to return a screen reader to, by sheet. */
const OPENERS: Partial<Record<Open, string>> = { switch: 'switch', failed: 'restore', none: 'restore', unpaid: 'restore' };

const openUrl = (url: string): void => void Linking.openURL(url).catch(() => say('Couldn’t open the page'));

/** What a locked account sees instead of the app. Web twin: plan-page.tsx. Never links to a page that takes payments. */
export function PlanScreen(): React.JSX.Element {
  const c = useTheme().tokens.color;
  const api = useApiClient();
  const router = useRouter();
  const { user } = useAuth();
  const now = useFreshPlanOnReturn();
  const plan = useQuery({ queryKey: ['plan'], queryFn: () => api.getPlan() });
  const unlocking = useUnlock();
  const { focus, returnTo } = useFocusTargets();

  // The sheet's name outlives its closing, so its words stay while it fades.
  const [sheet, setSheet] = React.useState<{ kind: Open; open: boolean }>({ kind: 'switch', open: false });
  const show = (kind: Open) => setSheet({ kind, open: true });
  const close = () => {
    setSheet((was) => ({ ...was, open: false }));
    returnTo(OPENERS[sheet.kind] ?? 'buy');
  };
  // Until this screen goes, a purchase Apple may have taken can't be made twice.
  const [waiting, setWaiting] = React.useState<Waiting | null>(null);
  /** The same, for a restore that began before the purchase and ends after it. */
  const waitingNow = React.useRef<Waiting | null>(null);
  const setWait = (kind: Waiting | null) => {
    waitingNow.current = kind;
    setWaiting(kind);
  };
  const restore = useMutation({
    mutationFn: unlocking.restore,
    onSuccess: (found) => {
      if (found) setSheet((was) => ({ ...was, open: false }));
      else if (waitingNow.current) show(waitingNow.current);
      else show(plan.data?.payment_failed ? 'unpaid' : 'none');
    },
    onError: () => show('failed'),
  });
  /** What was checked before this purchase says nothing about it. */
  const wait = (kind: Waiting) => {
    restore.reset();
    setWait(kind);
  };
  const userId = user?.id;
  const route = useWaitingRoute();
  const draftWaits = route !== null && !('ended' in stillWaiting(route, userId ?? null));
  const failedAt = plan.data?.payment_failed ? plan.data.store : null;
  const closed = plan.data ? closedText(plan.data) : null;
  const sells = plan.data !== undefined && closed === null && failedAt === null;
  const item = useStoreOffer(userId ?? '', sells && userId !== undefined);

  const restoring = plan.data?.checkout_open ? (
    <Action
      ref={focus('restore')}
      quiet
      testID="subscribe-restore"
      label={restore.isPending ? 'Checking…' : store ? 'Restore purchase' : 'Check again'}
      disabled={restore.isPending}
      onPress={() => restore.mutate()}
    />
  ) : null;

  const nothingYet = restore.isSuccess && !restore.data && !restore.isPending;
  let words = { title: 'Your plan', lead: '' };
  let box: React.ReactNode;
  if (!plan.data) {
    box = plan.isError ? (
      <>
        <T size={16}>Your plan didn’t load.</T>
        <Action label="Try again" testID="subscribe-reload" onPress={() => void plan.refetch()} />
      </>
    ) : (
      <ActivityIndicator color={c.ink} style={styles.spinner} />
    );
  } else if (failedAt) {
    const { title, lead } = offer(plan.data, now, { trialDays: 0 });
    words = { title, lead };
    box = (
      <>
        <T size={16} line={1.45}>
          {failedAt === 'app_store'
            ? 'Your trips open again once it’s paid.'
            : 'You subscribed on the website. Fix the payment there, and your trips open again once it’s paid.'}
        </T>
        {failedAt === 'app_store' ? (
          <Action label="Fix payment with Apple" testID="subscribe-fix" onPress={() => openUrl(APPLE_SUBSCRIPTIONS_URL)} />
        ) : null}
        {restoring}
      </>
    );
  } else {
    words = planOffer(plan.data, now, { apple: true, trialDays: item.data?.trialDays ?? 0 });
    if (!closed && draftWaits) words = { ...words, lead: 'Your draft will wait while you confirm access.' };
    if (closed) {
      box = (
        <>
          <T size={16} line={1.45}>
            {closed}
          </T>
          {restoring}
        </>
      );
    } else if (item.data) {
      box = (
        <Buy
          plan={plan.data}
          now={now}
          item={item.data}
          restoring={restoring}
          onBought={async () => {
            // Restoring meanwhile must not say that nothing was bought.
            wait('bought');
            if (!(await unlocking.afterBuying())) show('bought');
          }}
          onPending={() => {
            wait('pending');
            show('pending');
          }}
          waiting={waiting !== null}
          onCheck={() => waiting && show(waiting)}
          focus={focus}
          onFailed={() => show('declined')}
        />
      );
    } else if (item.isFetching) {
      // No price until Apple has said it: it differs by country.
      box = <ActivityIndicator color={c.ink} style={styles.spinner} />;
    } else {
      box = (
        <>
          <T size={16}>The App Store didn’t answer.</T>
          <Action label="Try again" testID="subscribe-retry" onPress={() => void item.refetch()} />
          {restoring}
        </>
      );
    }
  }

  return (
    <Page testID="plan-page" locked>
      <View style={styles.column}>
        <PageTitle>{words.title}</PageTitle>
        {words.lead ? (
          <T size={17} c="muted" line={1.45} style={styles.lead}>
            {words.lead}
          </T>
        ) : null}
        <View style={[styles.box, { borderColor: c.soft, backgroundColor: c.surface }]}>
          {box}
          <View style={styles.center}>
            <TextLink ref={focus('switch')} size={16} label="Use another account" testID="subscribe-sign-out" onPress={() => show('switch')} />
          </View>
        </View>
        <Hint>{`Signed in as ${user?.email ?? ''}`}</Hint>
        <View style={styles.links}>
          <TextLink label="Settings & delete account" testID="subscribe-settings" onPress={() => router.push('/settings')} />
          <View style={styles.links}>
            <TextLink label="Get help" onPress={() => openUrl(legalUrl(WEB_URL, 'support'))} />
            <TextLink label="Terms" onPress={() => openUrl(legalUrl(WEB_URL, 'terms'))} />
            <TextLink label="Privacy" onPress={() => openUrl(legalUrl(WEB_URL, 'privacy'))} />
          </View>
        </View>
      </View>
      <Sheet title={TITLES[sheet.kind]} open={sheet.open} onClose={close}>
        {sheet.kind === 'switch' ? <Leave locked onClose={close} /> : null}
        {sheet.kind === 'pending' || sheet.kind === 'bought' ? (
          <View style={styles.choices}>
            <Note>
              {nothingYet
                ? `We checked, and there is still nothing from Apple. Don’t buy it again${sheet.kind === 'pending' ? ' unless it was declined' : ''}. Look again later.`
                : WAITING[sheet.kind]}
            </Note>
            <Save
              label={restore.isPending ? 'Checking…' : 'Check status'}
              testID="purchase-status"
              disabled={restore.isPending}
              onPress={() => restore.mutate()}
            />
            {/* Apple never says that a purchase someone had to approve was turned down. */}
            {sheet.kind === 'pending' && nothingYet ? (
              <TextLink
                label="It was declined. Let me buy again"
                testID="purchase-turned-down"
                size={16}
                onPress={() => {
                  setWait(null);
                  close();
                }}
              />
            ) : null}
          </View>
        ) : null}
        {sheet.kind === 'declined' ? (
          <View style={styles.choices}>
            <Note>
              Check your payment method before trying again. If Apple says it charged you, tap Restore purchase instead.
            </Note>
            <Save label="Done" testID="purchase-declined" onPress={close} />
          </View>
        ) : null}
        {sheet.kind === 'failed' || sheet.kind === 'none' || sheet.kind === 'unpaid' ? (
          <RestoreResult
            problem={sheet.kind}
            busy={restore.isPending}
            onRetry={() => restore.mutate()}
            onSwitch={() => {
              setSheet((was) => ({ ...was, open: false }));
              setTimeout(() => show('switch'), MODAL_CLOSE_MS);
            }}
            onClose={close}
          />
        ) : null}
      </Sheet>
    </Page>
  );
}

function Buy({
  plan,
  now,
  item,
  restoring,
  onBought,
  onPending,
  onFailed,
  waiting,
  onCheck,
  focus,
}: {
  plan: Plan;
  now: number;
  item: StoreOffer;
  restoring: React.ReactNode;
  onBought: () => Promise<void>;
  onPending: () => void;
  onFailed: () => void;
  /** Something was bought here that isn't known yet. */
  waiting: boolean;
  onCheck: () => void;
  focus: FocusTarget;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const text = planOffer(plan, now, { price: item.price, trialDays: item.trialDays, apple: true });
  const buy = useBuy(item, {
    onBought,
    onEnded: (outcome) => (outcome === 'pending' ? onPending() : AccessibilityInfo.announceForAccessibility(ENDED)),
    onFailed,
  });
  return (
    <>
      <View accessible style={styles.price}>
        <T size={38} weight={900} tracking={-0.04} maxFontSizeMultiplier={1.6}>
          {text.price}
        </T>
        <T size={16} c="muted">
          per month
        </T>
      </View>
      <T size={16} line={1.45}>
        {text.about}
      </T>
      <View style={[styles.due, { borderColor: c.soft }]}>
        {text.due.map(({ when, what }) => (
          <View key={when} accessible style={styles.dueLine}>
            <T size={15.5}>{when}</T>
            <T size={15.5} weight={700}>
              {what}
            </T>
          </View>
        ))}
      </View>
      <Hint>{text.hint}</Hint>
      {restoring}
      <View style={[styles.info, { backgroundColor: c.surfaceAlt }]}>
        <T size={15} line={1.4}>
          {OVERLAP}
        </T>
      </View>
      {waiting && !buy.isPending ? (
        <Action ref={focus('buy')} testID="subscribe-check" label="Check purchase status" onPress={onCheck} />
      ) : (
        <Action
          ref={focus('buy')}
          testID="subscribe-buy"
          label={buy.isPending ? 'Waiting for Apple…' : text.button}
          disabled={buy.isPending}
          icon={buy.isPending ? undefined : ChevronRight}
          onPress={() => buy.mutate()}
        />
      )}
      {buy.data === 'cancelled' ? (
        <T size={15} weight={700} line={1.4}>
          {ENDED}
        </T>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  column: { width: '100%', maxWidth: 530, alignSelf: 'center' },
  lead: { marginTop: 8, marginBottom: 20 },
  box: { gap: 14, marginVertical: 12, padding: 19, borderWidth: 1, borderRadius: 15 },
  spinner: { marginVertical: 24 },
  center: { alignItems: 'center' },
  price: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  due: { gap: 8, paddingVertical: 12, borderTopWidth: 1, borderBottomWidth: 1 },
  dueLine: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 12 },
  info: { paddingHorizontal: 14, paddingVertical: 12, borderRadius: 9 },
  links: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 14 },
  choices: { gap: 0 },
});
