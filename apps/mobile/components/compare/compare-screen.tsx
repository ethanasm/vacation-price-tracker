import React from 'react';
import { AccessibilityInfo, Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardScrollView } from '@/components/keyboard-scroll';
import { BoardBand, BoardTabs } from '@/components/trip-detail/board-band';
import { MODAL_CLOSE_MS, useFocusTargets } from '@/components/trip-detail/focus';
import { Sheet } from '@/components/trip-detail/sheets';
import { T } from '@/components/trip-detail/text';
import { useBoardLayout } from '@/components/trip-detail/use-board-layout';
import { wayBackStore } from '@/components/journeys/form-store';
import { PageWait } from '@/components/journeys/page-wait';
import { useFeatures } from '@/components/use-features';
import type { Comparison } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { useApiClient } from '@/lib/api/provider';
import {
  allowanceText,
  bestDays,
  type DayView,
  dayViews,
  firstChoice,
  outcomeText,
  partyText,
  savingText,
  trackedText,
  weekName,
} from '@/lib/compare';
import { Calendar, ChevronLeft, Pencil, Users, type LucideIcon } from '@/lib/icons';
import { compareLayout } from '@/lib/layout/compare-layout';
import { PAGE_MAX_WIDTH } from '@/lib/layout/trip-board-layout';
import { useTheme } from '@/lib/theme';
import { daySpan } from '@/lib/trip-board';
import { alertPayload, DEFAULT_ALERT } from '@/lib/trip-form';
import { invalidateTripLists } from '@/lib/trip-queries';
import { DepartureCalendar } from './calendar';
import { HowItWorks, MakeRoom, PriceDetails } from './info-sheets';
import { Action, Hint, TextLink } from './parts';
import { placeFor } from './place';
import { NearbyForm, SearchForm } from './search-sheet';
import { COMPARISON_KEY, problemText, useComparison } from './use-comparison';
import { TopOptions, WeekCard } from './week-card';

type SheetName = 'search' | 'details' | 'limits' | 'full';

/** Where a screen reader goes once a sheet has closed. */
const OPENER: Record<SheetName, string> = {
  search: 'edit-search',
  details: 'open-details',
  limits: 'open-limits',
  full: 'track-week',
};

/** Shows nothing of it until the server says the feature is on. */
export function CompareGate({ tripId = null }: { tripId?: string | null }): React.JSX.Element {
  const { ready, compareWeeks } = useFeatures();
  if (!ready) return <PageWait />;
  return compareWeeks ? <CompareScreen tripId={tripId} /> : <Redirect href="/" />;
}

/**
 * The Best Week Finder, or a trip's Nearby Dates when it has a `tripId`. It opens on
 * the last comparison: one goes on by itself on the server, so leaving loses nothing.
 */
export function CompareScreen({ tripId }: { tripId: string | null }): React.JSX.Element {
  const api = useApiClient();
  const router = useRouter();
  const queryClient = useQueryClient();
  const c = useTheme().tokens.color;
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const { by, pad } = useBoardLayout();
  const layout = compareLayout({ width, fontScale, pad, sideInsets: insets.left + insets.right });
  const { focus, returnTo } = useFocusTargets();
  const { ready, failed, offline, nearby, comparison, show, reload } = useComparison(tripId);

  const firstQuestion = tripId ? 'Compare nearby dates' : 'Find your best week';
  const titles: Record<SheetName, string> = {
    search: comparison && !tripId ? 'Edit search' : firstQuestion,
    details: 'Price details',
    limits: 'Comparisons',
    full: 'Make room for this trip',
  };
  // The sheet's name outlives its closing, so its words stay while it fades. `turn` starts a form afresh.
  const [sheet, setSheet] = React.useState<{ name: SheetName; title: string; open: boolean; turn: number } | null>(null);
  const openSheet = (name: SheetName) => setSheet((was) => ({ name, title: titles[name], open: true, turn: (was?.turn ?? 0) + 1 }));
  const closeSheet = () => {
    if (!sheet?.open) return;
    setSheet({ ...sheet, open: false });
    returnTo(OPENER[sheet.name]);
  };
  const [picked, setPicked] = React.useState<{ id: string; depart: string } | null>(null);

  // Nothing to show yet: start with the question.
  const empty = ready && !failed && !comparison;
  const asked = React.useRef(false);
  React.useEffect(() => {
    if (!empty || asked.current) return;
    asked.current = true;
    setSheet({ name: 'search', title: firstQuestion, open: true, turn: 0 });
  }, [empty, firstQuestion]);

  const running = comparison?.status === 'running';
  const days = React.useMemo(() => (comparison ? dayViews(comparison, nearby) : []), [comparison, nearby]);
  const [best] = bestDays(days, false);
  const verified = bestDays(days, false).length;

  // Android reads the news through the live region; iOS has to be told.
  const news = running ? 'Comparing dates.' : `${verified} ${verified === 1 ? 'option' : 'options'} verified.`;
  const wasRunning = React.useRef(running);
  React.useEffect(() => {
    if (wasRunning.current === running) return;
    wasRunning.current = running;
    if (comparison && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(news);
  }, [running, comparison, news]);

  const search = comparison?.search ?? nearby?.search ?? null;
  const place = search ? (placeFor(search.destination) ?? search.destination) : '';
  const chosen = picked?.id === comparison?.id ? days.find(({ depart }) => depart === picked?.depart) : null;
  const day = chosen ?? firstChoice(days, running);
  const allowance = allowanceText(comparison?.comparisons);

  const track = useMutation({
    mutationFn: ({ id, wanted }: { id: string; wanted: DayView }) =>
      api.comparisons.track(id, {
        depart: wanted.depart,
        name: weekName(place, wanted),
        notification_prefs: alertPayload(DEFAULT_ALERT),
      }),
    onSuccess: ({ trip_id }, { id }) => {
      void wayBackStore.pass(id, trip_id);
      void invalidateTripLists(queryClient);
      void queryClient.invalidateQueries({ queryKey: COMPARISON_KEY });
      router.push(`/trip/${trip_id}`);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.pausingHelps) openSheet('full');
      else if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(problemText(error));
    },
  });
  const save = () => {
    if (comparison && day && !track.isPending) track.mutate({ id: comparison.id, wanted: day });
  };
  const refused =
    track.error && !(track.error instanceof ApiError && track.error.pausingHelps) ? problemText(track.error) : null;
  const pick = (depart: string) => {
    if (!comparison) return;
    setPicked({ id: comparison.id, depart });
    track.reset();
  };
  const started = (next: Comparison) => {
    // Other dates for the same place are still the trip from Pinpoints.
    if (next.search.destination === search?.destination) void wayBackStore.pass(tripId ?? comparison?.id, next.id);
    closeSheet();
    setPicked(null);
    track.reset();
    if (next.status === 'done' && Platform.OS === 'ios')
      AccessibilityInfo.announceForAccessibility('Recent results. No comparison used.');
    show(next);
  };

  const toTrips = () => router.dismissTo('/');
  const toChat = () => router.dismissTo('/chat');
  const title = tripId ? 'Nearby dates' : 'Best Week Finder';
  const phone = layout.folds;
  const edge = { paddingLeft: pad + insets.left, paddingRight: pad + insets.right };

  const change = (
    <TextLink
      ref={focus('edit-search')}
      testID="edit-search"
      label={tripId ? 'Change dates' : 'Edit search'}
      size={phone ? 14.6 : 16}
      before={phone ? undefined : Pencil}
      boxed={!phone}
      onPress={() => openSheet('search')}
    />
  );
  const next =
    running || day?.state === 'original' ? null : best ? (
      <Action label="Back to best verified dates" testID="back-to-best" onPress={() => pick(best.depart)} />
    ) : (
      <Action label="Change dates" testID="change-dates" onPress={() => openSheet('search')} />
    );

  let body: React.ReactNode = null;
  if (!ready) body = <Hint size={15}>Loading your last comparison…</Hint>;
  else if (failed)
    body = (
      <View accessibilityLiveRegion="polite" style={[styles.notice, { backgroundColor: c.signTint }]}>
        <T size={15} line={1.4} style={styles.shrink}>
          {failed}
        </T>
        <TextLink label="Try again" testID="reload" c="ink" onPress={reload} />
      </View>
    );
  else if (comparison && day) {
    const card = (
      <WeekCard
        day={day}
        search={comparison.search}
        running={running}
        saving={savingText(day, nearby?.tracked ?? null, new Date())}
        savedTrip={comparison.trips[day.depart] ?? (nearby?.depart === day.depart ? nearby.trip_id : null)}
        tracking={track.isPending}
        action={next}
        layout={layout}
        focus={focus}
        onDetails={() => openSheet('details')}
        onTrack={save}
        onOpenTrip={(id) => router.push(`/trip/${id}`)}
      />
    );
    const options = (
      <TopOptions
        days={days}
        running={running}
        outcome={outcomeText(comparison)}
        selected={day.depart}
        layout={layout}
        onPick={pick}
      />
    );
    const side = (
      <>
        <DepartureCalendar
          days={days}
          search={comparison.search}
          selected={day.depart}
          folds={layout.folds}
          onPick={pick}
        />
        <View style={[styles.allowance, phone ? null : [styles.ruled, { borderTopColor: c.soft }]]}>
          <View style={styles.shrink}>{allowance ? <Hint size={phone ? 14 : 15}>{allowance}</Hint> : null}</View>
          <TextLink
            ref={focus('open-limits')}
            testID="open-limits"
            label="How it works"
            size={phone ? 14.6 : 15}
            onPress={() => openSheet('limits')}
          />
        </View>
      </>
    );
    body = (
      <>
        {offline ? (
          <Notice>
            Can’t get the latest prices right now. The comparison goes on, and this page catches up by itself.
          </Notice>
        ) : null}
        {refused ? <Notice>{refused}</Notice> : null}
        {layout.columns === 3 ? (
          <View style={[styles.across, { gap: layout.gap }]}>
            <View style={styles.flex}>{side}</View>
            <View style={{ width: layout.card, gap: 22 }}>
              {card}
              {options}
            </View>
          </View>
        ) : (
          <>
            {layout.columns === 2 ? (
              <View style={[styles.across, styles.middle, { gap: layout.gap }]}>
                <View style={{ width: layout.card }}>{card}</View>
                <View style={styles.flex}>{options}</View>
              </View>
            ) : (
              <View style={{ gap: 21 }}>
                {card}
                {options}
              </View>
            )}
            <View style={{ marginTop: phone ? 21 : 34 }}>{side}</View>
          </>
        )}
      </>
    );
  } else
    body = (
      <Hint size={15}>
        {tripId
          ? 'See what the same trip costs on the days around it.'
          : 'Give a window of departure days, and we’ll find the cheapest ones and verify their prices.'}
      </Hint>
    );

  const full = track.error ? problemText(track.error) : '';

  return (
    <View testID="compare-screen" style={[styles.fill, { backgroundColor: c.page }]}>
      <BoardBand onTrips={toTrips} onChat={toChat} />
      <KeyboardScrollView
        style={styles.fill}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          edge,
          styles.shell,
          { paddingTop: by(20, 34, 36, 34), paddingBottom: phone ? 20 : 52 + insets.bottom },
        ]}
      >
        <View style={[styles.title, { marginBottom: phone ? 18 : 26 }]}>
          <View style={styles.titleRow}>
            <T
              size={by(Math.min(34.4, width * 0.085), 46.4, 46.4, 50)}
              weight={900}
              line={1.17}
              tracking={-0.043}
              accessibilityRole="header"
              maxFontSizeMultiplier={1.5}
              style={styles.shrink}
            >
              {title}
            </T>
            {ready && !failed ? change : null}
          </View>
          {search ? (
            <View accessible style={styles.meta}>
              <Meta>{`${search.origin} → ${place}`}</Meta>
              <Meta icon={Users}>{partyText(search.adults)}</Meta>
              <Meta icon={Calendar}>{`${search.nights} nights away`}</Meta>
            </View>
          ) : null}
          {tripId ? (
            <View style={styles.baseline}>
              <TextLink
                label="Original trip"
                testID="original-trip"
                size={phone ? 14.6 : 16}
                before={ChevronLeft}
                onPress={() => router.dismissTo(`/trip/${tripId}`)}
              />
              {nearby ? (
                <T size={phone ? 14.4 : 16}>
                  {[
                    daySpan(nearby.depart, nearby.back),
                    trackedText(nearby.tracked, new Date()),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </T>
              ) : null}
            </View>
          ) : null}
        </View>
        {body}
      </KeyboardScrollView>
      <BoardTabs onTrips={toTrips} onChat={toChat} />

      <Sheet title={sheet?.title ?? ''} open={sheet?.open === true} onClose={closeSheet}>
        {sheet?.name === 'search' && !tripId ? (
          <SearchForm key={sheet.turn} before={comparison?.search ?? null} onStarted={started} />
        ) : null}
        {sheet?.name === 'search' && nearby ? (
          <NearbyForm key={sheet.turn} start={nearby} last={comparison?.search ?? null} onStarted={started} />
        ) : null}
        {sheet?.name === 'details' && comparison && day?.week ? (
          <PriceDetails place={place} day={day} week={day.week} search={comparison.search} onClose={closeSheet} />
        ) : null}
        {sheet?.name === 'limits' && comparison ? (
          <HowItWorks left={comparison.comparisons} onClose={closeSheet} />
        ) : null}
        {sheet?.name === 'full' ? (
          <MakeRoom
            reason={full}
            onPaused={() => {
              void invalidateTripLists(queryClient);
              closeSheet();
              // iOS drops a sheet shown while this one fades, and a second refusal shows one.
              setTimeout(save, MODAL_CLOSE_MS);
            }}
            onClose={closeSheet}
          />
        ) : null}
      </Sheet>
    </View>
  );
}

function Meta({ icon: Icon, children }: { icon?: LucideIcon; children: string }): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { by } = useBoardLayout();
  return (
    <View style={styles.inline}>
      {Icon ? <Icon size={17} color={c.muted} /> : null}
      <T size={by(15, 17, 17, 17)} c="muted" style={styles.shrink}>
        {children}
      </T>
    </View>
  );
}

function Notice({ children }: { children: string }): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <View accessibilityLiveRegion="polite" style={[styles.notice, { backgroundColor: c.signTint }]}>
      <T size={15} line={1.4} style={styles.shrink}>
        {children}
      </T>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  flex: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  shell: { width: '100%', maxWidth: PAGE_MAX_WIDTH, alignSelf: 'center' },
  title: { gap: 3 },
  titleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 10,
  },
  meta: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 4 },
  baseline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12 },
  across: { flexDirection: 'row', alignItems: 'flex-start' },
  middle: { alignItems: 'center' },
  allowance: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    marginTop: 8,
  },
  ruled: { borderTopWidth: 1, paddingTop: 9 },
  notice: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    marginBottom: 16,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
});
