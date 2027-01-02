import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Action, Hint } from '@/components/compare/parts';
import { placeFor } from '@/components/compare/place';
import { problemText } from '@/components/compare/use-comparison';
import { MODAL_CLOSE_MS, useFocusTargets } from '@/components/trip-detail/focus';
import { Note, Sheet } from '@/components/trip-detail/sheets';
import type { TripDraft } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { useApiClient } from '@/lib/api/provider';
import { useAuth } from '@/lib/auth';
import { endedWith, formFromRoute, PINPOINTS_URL, stillWaiting, type Waiting } from '@/lib/pinpoints';
import { todayIso } from '@/lib/trip-form';
import { inTheWay } from '@/lib/trip-form-store';
import { formStore } from './form-store';
import { Page } from './parts';
import { PinpointsEnded, PinpointsPreview } from './pinpoints-trip';
import { routeStore, useWaitingRoute } from './route-store';
import { say } from './toast';

/**
 * A Pinpoints route for someone who is signed in: reviewed once, then it fills in the New trip form.
 * Web twin: components/journeys/pinpoints-start.tsx.
 */
export function PinpointsStart(): React.JSX.Element {
  const api = useApiClient();
  const router = useRouter();
  const userId = useAuth().user?.id ?? null;
  const held = useWaitingRoute();
  const { focus, returnTo } = useFocusTargets();
  /** The trip in the way: what is on the server of it, if anything. */
  const [asked, setAsked] = React.useState<{ draft: TripDraft | null; open: boolean } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [left, setLeft] = React.useState(false);

  const now = held ? stillWaiting(held, userId) : endedWith();
  const waiting = 'ended' in now ? null : now;
  const here = React.useRef(false);
  React.useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  /** `route` as it is now, or null when it ended, was put away or this screen was left while something loaded. */
  const still = React.useCallback(
    (route: Waiting): Waiting | null => {
      const kept = routeStore.waiting();
      if (!here.current || kept?.stage !== 'new' || kept.until !== route.until) return null;
      const next = stillWaiting(kept, userId);
      return 'ended' in next ? null : next;
    },
    [userId],
  );

  // iOS drops a screen shown while the sheet is still fading.
  const leave = React.useCallback(
    (go: () => void, route: Waiting | null, sheet = false) => {
      setLeft(true);
      setAsked((was) => was && { ...was, open: false });
      routeStore.keep(route);
      if (sheet) setTimeout(go, MODAL_CLOSE_MS);
      else go();
    },
    [],
  );
  const home = React.useCallback(() => router.dismissTo('/'), [router]);
  const fill = React.useCallback(
    async (route: Waiting, sheet = false) => {
      if (!userId) return;
      await formStore.saveForm(userId, {
        form: formFromRoute(route.route, todayIso(), placeFor),
        draftId: null,
        arrival: { source: route.route.source, until: route.until, back: route.route.return_to ?? PINPOINTS_URL },
      });
      say('Draft restored · Confirm dates and travelers');
      leave(() => router.replace('/trip/new?continue=1'), null, sheet);
    },
    [userId, leave, router],
  );
  /** One trip is filled in or reviewed at a time. */
  const accept = React.useCallback(
    async (route: Waiting) => {
      if (!userId) return;
      setBusy(true);
      if (route.stage !== 'new') routeStore.keep({ ...route, stage: 'new' });
      try {
        const kept = await formStore.savedForm(userId, todayIso());
        const draft = await api.drafts.current();
        const next = still(route);
        if (!next) return;
        if (draft || inTheWay(kept)) setAsked({ draft, open: true });
        else await fill(next);
      } catch (error) {
        if (still(route)) say(problemText(error));
      } finally {
        setBusy(false);
      }
    },
    [api, userId, fill, still],
  );
  // Reviewed before signing in. Once: a failed look at the drafts leaves the preview up to try again.
  const reviewed = waiting?.stage === 'accepted' ? waiting : null;
  React.useEffect(() => {
    if (!reviewed || left || !userId) return;
    const seen: Waiting = { ...reviewed, stage: 'new' };
    routeStore.keep(seen);
    void Promise.resolve().then(() => accept(seen));
  }, [reviewed, left, userId, accept]);

  const replace = async () => {
    // Nothing is discarded for a route that is over.
    const route = waiting && still(waiting);
    if (!asked || !route) {
      setAsked((was) => was && { ...was, open: false });
      return;
    }
    setBusy(true);
    try {
      if (asked.draft) await api.drafts.discard(asked.draft.trip_id);
    } catch (error) {
      // Gone already: nothing is left to discard.
      if (!(error instanceof ApiError && [404, 410].includes(error.status))) {
        say(problemText(error));
        setBusy(false);
        return;
      }
    }
    await fill(route, true);
  };
  const keepMine = async () => {
    const local = userId ? await formStore.savedForm(userId, todayIso()) : null;
    const to = inTheWay(local) ? '/trip/new?continue=1' : '/trip/review';
    leave(() => router.replace(to), null, true);
  };

  let body = <Hint size={15}>Loading your trip…</Hint>;
  if (userId && !left) {
    if (!waiting) body = <PinpointsEnded ended={'ended' in now ? now : endedWith()} signedIn onward={() => leave(home, null)} />;
    else
      body = (
        <PinpointsPreview waiting={waiting} onCancel={() => leave(home, null)} onLater={() => leave(home, { ...waiting, stage: 'later' })}>
          <Action
            ref={focus('review')}
            label="Review trip details"
            testID="pinpoints-review"
            disabled={busy}
            onPress={() => void accept(waiting)}
          />
        </PinpointsPreview>
      );
  }
  return (
    <Page testID="pinpoints-trip">
      {body}
      <Sheet
        title="Replace your draft?"
        open={asked?.open === true && waiting !== null}
        onClose={() => {
          setAsked((was) => was && { ...was, open: false });
          returnTo('review');
        }}
      >
        <Note>Starting from this route will discard your unsaved trip.</Note>
        <View style={styles.buttons}>
          <Action label="Use saved route" testID="pinpoints-replace" disabled={busy} onPress={() => void replace()} />
          <Action quiet label="Keep my draft" testID="pinpoints-keep" disabled={busy} onPress={() => void keepMine()} />
        </View>
      </Sheet>
    </Page>
  );
}

const styles = StyleSheet.create({ buttons: { gap: 10, marginTop: 14 } });
