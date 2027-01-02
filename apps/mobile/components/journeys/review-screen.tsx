import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Action, Hint, TextLink, useSpoken } from '@/components/compare/parts';
import { placeFor } from '@/components/compare/place';
import { problemText } from '@/components/compare/use-comparison';
import { FlightPicker, HotelPicker } from '@/components/trip-detail/compare-picker';
import { MODAL_CLOSE_MS, useFocusTargets } from '@/components/trip-detail/focus';
import { FlightGroups, HotelGroup } from '@/components/trip-detail/itinerary';
import { Flaps } from '@/components/trip-detail/price-board';
import { Note, Sheet } from '@/components/trip-detail/sheets';
import { T } from '@/components/trip-detail/text';
import { useBoardLayout } from '@/components/trip-detail/use-board-layout';
import type { TripSummary } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { useApiClient } from '@/lib/api/provider';
import type { HotelOffer } from '@/lib/aurora';
import { useAuth } from '@/lib/auth';
import { partyText } from '@/lib/compare';
import { withHotelPick } from '@/lib/hotel-pick';
import { BedDouble, Calendar, Pencil, Plane } from '@/lib/icons';
import { withPick } from '@/lib/leg-board';
import {
  droppedPicks,
  droppedText,
  expiryText,
  formOf,
  type LostPick,
  type PicksBefore,
  picksOf,
  tripPayload,
} from '@/lib/new-trip';
import { formatShortDate } from '@/lib/pair-verdict';
import { readReview } from '@/lib/review';
import { logClientEvent } from '@/lib/telemetry';
import { useTheme } from '@/lib/theme';
import { dateSpan, formatPrice } from '@/lib/trip-board';
import { todayIso } from '@/lib/trip-form';
import { invalidateTripLists } from '@/lib/trip-queries';
import { Capacity } from './capacity';
import { formStore } from './form-store';
import { DarkCard, Kicker, Line, Lines, Notice, Page, PageTitle, useSideBySide } from './parts';
import { say } from './toast';
import { useDraft } from './use-draft';

const TRACK = 'track-trip';

type Asked = { name: 'full' } | { name: 'unsaved'; why: string };
type Comparing = { side: 'flight'; legId: string; opener: string } | { side: 'hotel'; opener: string };

/**
 * A trip's prices and choices, before it is tracked.
 * Web twin: apps/web/src/components/journeys/review-page.tsx.
 */
export function ReviewScreen(): React.JSX.Element {
  const api = useApiClient();
  const router = useRouter();
  const queryClient = useQueryClient();
  const c = useTheme().tokens.color;
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const layout = useBoardLayout();
  const { by, shape } = layout;
  const beside = useSideBySide();
  const phone = shape === 'phone';
  const { focus, returnTo } = useFocusTargets();
  const { ready, failed, offline, draft, detail, running, reload, ...act } = useDraft();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.getMe(), enabled: userId !== null }).data;
  const [sheet, setSheet] = React.useState<{ asked: Asked; open: boolean } | null>(null);
  const [comparing, setComparing] = React.useState<Comparing | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [wrong, setWrong] = React.useState<string | null>(null);
  const [before, setBefore] = React.useState<PicksBefore | null>(null);
  const tripId = draft?.trip_id ?? null;

  // Opened, or come back to after an edit.
  useFocusEffect(
    React.useCallback(() => {
      void reload();
    }, [reload]),
  );
  useFocusEffect(
    React.useCallback(() => {
      if (!userId || !tripId) return;
      let here = true;
      void formStore.picksBefore(userId, tripId).then((picks) => here && setBefore(picks));
      return () => {
        here = false;
      };
    }, [userId, tripId]),
  );

  const review = detail && readReview(detail);
  const trip = detail?.trip;
  const ended = ready && !failed && !draft && detail !== null;
  const gone = ready && !failed && !draft && detail === null;
  const dropped = trip && before ? droppedPicks(before, picksOf(trip)) : null;
  const decided = (kind?: 'flight' | 'hotel') => {
    const left =
      before && kind
        ? { flights: kind === 'flight' ? [] : before.flights, hotel: kind === 'hotel' ? null : before.hotel }
        : null;
    setBefore(left);
    if (userId && tripId) void formStore.savePicksBefore(userId, tripId, left);
  };

  /** Makes a change, and says what went wrong with it on the page. */
  const run = async (what: string, save: () => Promise<string | null>): Promise<boolean> => {
    setBusy(what);
    setWrong(null);
    const problem = await save();
    setBusy(null);
    setWrong(problem);
    return problem === null;
  };
  const pickFlight = async (legId: string, key: string | null) => {
    if (!tripId) return;
    const done = await run(legId, () =>
      act.change(
        () => api.pickFlight(tripId, legId, key),
        (now) => ({ ...now, trip: withPick(now.trip, legId, key) }),
      ),
    );
    if (done) decided('flight');
  };
  const pickHotel = async (hotel: HotelOffer | null) => {
    if (!tripId || (hotel && !hotel.stable_key)) return;
    const pick = hotel?.stable_key ? { key: hotel.stable_key, name: hotel.name } : null;
    const done = await run('hotel', () =>
      act.change(
        () => api.pickHotel(tripId, pick?.key ?? null),
        (now) => withHotelPick(now, pick),
      ),
    );
    if (done) decided('hotel');
  };
  const group = (legId: string, separate: boolean) => {
    if (tripId) void run(legId, () => act.change(() => api.setLegGrouping(tripId, legId, separate)));
  };
  const takeCheapest = (lost: LostPick) =>
    lost.kind === 'hotel' ? pickHotel(null) : pickFlight(lost.legId as string, null);
  const checkInOn = (day: string) => {
    if (trip) void run('hotel', () => act.revise(tripPayload({ ...formOf(trip, todayIso()), checkIn: day }, placeFor)));
  };
  const recheck = () => void run('check', act.recheck);

  const closeSheet = (then?: () => void) => {
    setSheet((was) => was && { ...was, open: false });
    returnTo(TRACK);
    if (then) setTimeout(then, MODAL_CLOSE_MS);
  };
  /** Resolves to what went wrong. Nothing is paused unless this trip is tracked with it. */
  const track = async (pause: TripSummary | null): Promise<string | null> => {
    if (!tripId || !userId) return null;
    setSaving(true);
    setWrong(null);
    try {
      const done = await api.drafts.track(tripId, pause?.id);
      await formStore.forget();
      void invalidateTripLists(queryClient);
      if (pause) void queryClient.invalidateQueries({ queryKey: ['trip', pause.id] });
      say(done.paused ? `Tracking ${done.name}. ${done.paused.name} is paused.` : `Tracking ${done.name}`);
      const open = () => router.replace(`/trip/${done.trip_id}`);
      if (pause) closeSheet(open);
      else open();
      return null;
    } catch (error) {
      setSaving(false);
      logClientEvent('draft.track.failed', {
        message: error instanceof Error ? error.message : 'Unknown error',
        level: 'warn',
        context: { status: error instanceof ApiError ? error.status : undefined },
      });
      if (error instanceof ApiError && [404, 410].includes(error.status)) {
        if (pause) {
          closeSheet();
          say(`${pause.name} is still tracked.`);
        }
        // Tracked from another device, or past its end.
        act.end();
        return null;
      }
      if (error instanceof ApiError && error.pausingHelps && !pause) {
        setSheet({ asked: { name: 'full' }, open: true });
        return null;
      }
      if (pause) return `${problemText(error)} ${pause.name} is still tracked.`;
      setSheet({ asked: { name: 'unsaved', why: problemText(error) }, open: true });
      return null;
    }
  };
  const again = async () => {
    if (!trip || !userId) return;
    await formStore.saveForm(userId, { form: formOf(trip, todayIso()), draftId: null });
    router.replace('/trip/new?continue=1');
  };

  const first = draft?.check === 'running' && detail?.price_history.length === 0;
  const broken = draft?.check === 'failed' || draft?.check === 'not_started';
  const status = review
    ? first
      ? 'Finding flights and hotels. This usually takes under a minute.'
      : (review.why ?? (review.total === null ? null : `Trip price ${formatPrice(review.total)}`))
    : null;
  useSpoken(draft ? status : ended ? 'This review ended' : null);
  useSpoken(wrong);

  let body: React.ReactNode = null;
  if (!ready) body = <Hint size={15}>Loading your trip…</Hint>;
  else if (failed)
    body = (
      <Notice action={{ label: 'Try again', testID: 'retry-load', onPress: () => void reload() }}>{failed}</Notice>
    );
  else if (gone || ended)
    body = (
      <View testID={ended ? 'review-ended' : 'review-gone'} accessibilityLiveRegion="polite" style={styles.empty}>
        <T size={24.4} weight={800} tracking={-0.025} accessibilityRole="header" style={styles.centered}>
          {ended ? 'This review ended' : 'No trip to review'}
        </T>
        <T size={16.8} line={1.45} c="muted" style={styles.centered}>
          {ended
            ? 'Prices are held for review for a limited time. Nothing was saved or paused. Your dates and settings can be used again.'
            : 'It was saved, discarded or ended. Your trips are as you left them.'}
        </T>
        <Action
          testID="check-again"
          label={ended ? 'Check prices again' : 'New trip'}
          onPress={() => (ended ? void again() : router.replace('/trip/new'))}
        />
        <TextLink label="Back to trips" testID="back-to-trips" size={16} onPress={() => router.dismissTo('/')} />
      </View>
    );
  else if (draft && trip && review) {
    const { lost, landsAfterCheckIn: lands } = review;
    const settled = !running && !broken && lost.length === 0 && !dropped;
    const note = me?.email_notifications_enabled
      ? 'We’ll email you about price drops.'
      : me?.push_notifications_enabled
        ? 'Push alerts are on.'
        : 'Notifications are off.';
    const text = review.total === null ? null : formatPrice(review.total);
    const size = beside ? Math.min(layout.amount, 54) : layout.amount;
    const board = (
      <>
        <DarkCard testID="review-board">
          <View
            accessible
            accessibilityLabel={`Total for ${partyText(trip.adults ?? 1)} in USD, ${text ?? (running ? 'checking' : 'no total')}`}
          >
            <Kicker>{`Total · ${partyText(trip.adults ?? 1)} · USD`}</Kicker>
            {text === null ? (
              <T testID="trip-total" size={layout.pending} weight={800} c="boardInk" allowFontScaling={false} style={styles.amount}>
                {running ? 'Checking…' : 'No total'}
              </T>
            ) : (
              <View testID="trip-total" style={[styles.amount, styles.flaps]}>
                <T size={size * 0.74} weight={800} c="boardSign" allowFontScaling={false} style={{ marginRight: size * 0.05 }}>
                  $
                </T>
                <Flaps text={text.slice(1)} size={size} />
              </View>
            )}
          </View>
          {first || review.why ? (
            <T size={15.2} line={1.45} c="boardMuted" accessibilityLiveRegion="polite" style={styles.why}>
              {status}
            </T>
          ) : null}
          <Lines>
            {review.flies ? (
              <Line
                icon={Plane}
                label="Flights"
                value={review.flight === null || review.checking ? '—' : formatPrice(review.flight)}
              />
            ) : null}
            {review.stays ? <Line icon={BedDouble} label="Hotel" value={formatPrice(review.hotel)} /> : null}
          </Lines>
          <Action
            ref={focus(TRACK)}
            testID={TRACK}
            label={saving ? 'Saving…' : `Track ${draft.name}`}
            disabled={!settled || saving}
            onPress={() => void track(null)}
          />
        </DarkCard>
        <View style={styles.note}>
          <Hint>
            {`Uses one active trip. ${note} You can adjust alerts after saving. ${expiryText(draft.expires_at, new Date())}`}
          </Hint>
        </View>
      </>
    );
    const choices = first ? null : (
      <View testID="review-choices" style={{ gap: by(17, 30, 30, 30) }}>
        {review.flies ? (
          <FlightGroups
            legs={trip.legs ?? []}
            tickets={trip.tickets ?? []}
            move={null}
            since={null}
            busyLegId={busy !== 'hotel' && busy !== 'check' ? busy : null}
            focus={focus}
            onOpened={() => undefined}
            onCompare={(legId, opener) => setComparing({ side: 'flight', legId, opener })}
            onGrouping={group}
            onRetry={recheck}
          />
        ) : null}
        {review.stays ? (
          <HotelGroup
            hotel={review.chosen}
            pickedName={trip.picked_hotel?.name ?? null}
            picked={Boolean(trip.picked_hotel)}
            count={review.hotels.length}
            price={review.hotel}
            nights={review.nights}
            stay={review.stay}
            move={null}
            since={null}
            checking={review.hotelChecking}
            saving={busy === 'hotel'}
            isRemoving={false}
            focus={focus}
            onOpened={() => undefined}
            onCompare={(opener) => setComparing({ side: 'hotel', opener })}
            onRemove={null}
          />
        ) : null}
      </View>
    );
    body = (
      <>
        {offline ? <Notice>Can’t get the latest prices right now. This page catches up by itself.</Notice> : null}
        {wrong ? <Notice>{wrong}</Notice> : null}
        {broken ? (
          <Notice
            title="Prices unavailable"
            action={{ label: 'Try again', testID: 'retry-check', disabled: busy === 'check', onPress: recheck }}
          >
            Your trip is saved as a draft.
          </Notice>
        ) : null}
        {dropped ? (
          <Notice action={{ label: 'Use the cheapest', testID: 'accept-dropped', onPress: () => decided() }}>
            {droppedText(dropped)}
          </Notice>
        ) : null}
        {running
          ? null
          : lost.map((pick) => (
              <Notice
                key={pick.legId ?? 'hotel'}
                action={{
                  label: 'Use the cheapest',
                  testID: `cheapest-${pick.legId ?? 'hotel'}`,
                  disabled: busy !== null,
                  onPress: () => void takeCheapest(pick),
                }}
              >
                {`${pick.text} Choose another below, or use the cheapest.`}
              </Notice>
            ))}
        {!running && lands ? (
          <Notice
            action={{
              label: `Check in ${formatShortDate(lands)}`,
              testID: 'check-in-later',
              disabled: busy !== null,
              onPress: () => checkInOn(lands),
            }}
          >
            {`Your flight lands ${formatShortDate(lands)}, but the hotel starts ${formatShortDate(review.stay?.from ?? lands)}.`}
          </Notice>
        ) : null}
        <View style={beside ? styles.columns : null}>
          <View style={beside ? styles.side : null}>{board}</View>
          <View style={beside ? styles.main : styles.below}>{choices}</View>
        </View>
      </>
    );
  }

  const legs = trip?.legs ?? [];
  const leg = comparing?.side === 'flight' ? legs.find(({ id }) => id === comparing.legId) : undefined;
  const ticket = trip?.tickets?.find(({ id }) => id === leg?.ticket_id);
  const firstLeg = legs.find(({ id }) => id === (ticket?.leg_ids ?? [])[0]);
  const closePicker = () => {
    if (comparing) returnTo(comparing.opener);
    setComparing(null);
  };
  const asked = sheet?.asked;

  return (
    <Page testID="review-trip">
      <PageTitle
        right={
          draft && !failed ? (
            <TextLink
              label="Edit trip"
              testID="edit-trip"
              size={phone ? 14.6 : 16}
              before={Pencil}
              boxed={!phone}
              onPress={() => router.push('/trip/new?draft=1')}
            />
          ) : null
        }
      >
        Review prices
      </PageTitle>
      {trip && draft ? (
        <View accessible style={styles.meta}>
          <T size={by(15, 17, 17, 17)} c="muted">
            {draft.name}
          </T>
          <View style={styles.inline}>
            <Calendar size={17} color={c.muted} />
            <T size={by(15, 17, 17, 17)} c="muted">
              {dateSpan(trip.depart_date, trip.return_date)}
            </T>
          </View>
          <T size={by(15, 17, 17, 17)} c="muted">
            {partyText(trip.adults ?? 1)}
          </T>
        </View>
      ) : null}
      <View style={{ marginTop: phone ? 16 : 26 }}>{body}</View>

      {leg && ticket && draft ? (
        <FlightPicker
          key={leg.id}
          leg={leg}
          ticket={ticket}
          adults={trip?.adults ?? 1}
          outboundLabel={firstLeg && firstLeg.id !== leg.id ? (firstLeg.picked_label ?? null) : null}
          busy={busy !== null}
          onPick={(key) => {
            if (key !== (leg.picked_key ?? null)) void pickFlight(leg.id, key);
            closePicker();
          }}
          onClose={closePicker}
        />
      ) : null}
      {comparing?.side === 'hotel' && trip && review && draft ? (
        <HotelPicker
          hotels={review.hotels}
          city={trip.hotel_prefs?.city ?? null}
          nights={review.nights}
          stay={review.stay}
          pickedKey={trip.picked_hotel?.key ?? null}
          pickedName={trip.picked_hotel?.name ?? null}
          busy={busy !== null}
          onPick={(hotel) => {
            if ((hotel?.stable_key ?? null) !== (trip.picked_hotel?.key ?? null)) void pickHotel(hotel);
            closePicker();
          }}
          onClose={closePicker}
        />
      ) : null}

      <Sheet
        title={asked?.name === 'unsaved' ? 'Couldn’t save' : 'Active trip limit'}
        open={sheet?.open === true}
        onClose={() => closeSheet()}
      >
        {asked?.name === 'full' ? <Capacity onPause={track} onClose={() => closeSheet()} /> : null}
        {asked?.name === 'unsaved' ? (
          <>
            <T size={15} weight={700} c="stop" accessibilityLiveRegion="polite" style={styles.wrong}>
              {asked.why}
            </T>
            <Note>Your choices are still here.</Note>
            {/* A refusal may open another sheet, which iOS drops while this one fades. */}
            <Action testID="retry-save" label="Retry save" onPress={() => closeSheet(() => void track(null))} />
          </>
        ) : null}
      </Sheet>
    </Page>
  );
}

const styles = StyleSheet.create({
  inline: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  meta: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 4, marginTop: 3 },
  amount: { marginTop: 10 },
  flaps: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  why: { marginTop: 10 },
  note: { marginTop: 10 },
  wrong: { marginBottom: 12 },
  columns: { flexDirection: 'row', alignItems: 'flex-start', columnGap: 56 },
  side: { flex: 1, minWidth: 0 },
  main: { flex: 1.36, minWidth: 0 },
  below: { marginTop: 21 },
  empty: { alignItems: 'center', gap: 12, maxWidth: 540, alignSelf: 'center', marginTop: 48 },
  centered: { textAlign: 'center', maxWidth: 390 },
});
