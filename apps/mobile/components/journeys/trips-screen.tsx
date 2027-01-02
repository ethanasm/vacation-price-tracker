import React from 'react';
import { Linking, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Action, Hint, TextLink } from '@/components/compare/parts';
import { placeFor } from '@/components/compare/place';
import { COMPARISON_KEY, problemText } from '@/components/compare/use-comparison';
import { MODAL_CLOSE_MS, type FocusTarget, useFocusTargets } from '@/components/trip-detail/focus';
import { type BillLine, BillSheet, MenuItem, Note, RenameSheet, Save, Sheet } from '@/components/trip-detail/sheets';
import { PressRow, PressTint } from '@/components/trip-detail/press-row';
import { T } from '@/components/trip-detail/text';
import { useBoardLayout } from '@/components/trip-detail/use-board-layout';
import { useTripsList } from './use-trips-list';
import { useFeatures } from '@/components/use-features';
import { alertPrices } from '@/lib/alert-line';
import type { TripSummary } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { useApiClient } from '@/lib/api/provider';
import { pollRefreshStatus } from '@/lib/api/trip-refresh';
import { useAuth } from '@/lib/auth';
import { paymentsNote, remainingAlert } from '@/lib/bought';
import { offersNearby } from '@/lib/compare';
import {
  Bell,
  Calendar,
  ChevronRight,
  Clock,
  Ellipsis,
  type LucideIcon,
  MapPin,
  Pencil,
  Plane,
  Plus,
  RefreshCw,
} from '@/lib/icons';
import { refreshErrorCopy } from '@/lib/limits';
import { isStarted, pauseProblem } from '@/lib/new-trip';
import { formatMoney, nothingLeftToTrack } from '@/lib/purchases';
import { PINPOINTS_URL, previewOf, stillWaiting } from '@/lib/pinpoints';
import { useTheme } from '@/lib/theme';
import { alertFollows, centsShown, trackingOf } from '@/lib/trip-board';
import { todayIso } from '@/lib/trip-form';
import { INSIGHTS_KEY, invalidateTrip, invalidateTripLists, refetchInsights } from '@/lib/trip-queries';
import {
  activeText,
  comparisonRow,
  pacificTime,
  type TripRowView,
  tripDays,
  tripRoute,
  tripRow,
} from '@/lib/trips-list';
import { AlertsForm } from './alerts-form';
import { Capacity } from './capacity';
import { formStore } from './form-store';
import { useWaitingRoute } from './route-store';
import { Notice, Page, PageTitle } from './parts';
import { say } from './toast';

const menuId = (tripId: string) => `trip-menu-${tripId}`;

type Kind = 'menu' | 'alerts' | 'bill' | 'rename' | 'delete' | 'full';
const TITLES: Record<Exclude<Kind, 'menu'>, string> = {
  alerts: 'Price alerts',
  bill: 'Price breakdown',
  rename: 'Rename trip',
  delete: 'Delete this trip?',
  full: 'Active trip limit',
};

const number = (value: string | null | undefined) => (value == null ? null : Number(value));
const place = (code: string) => placeFor(code) ?? code;

/**
 * The trips list: what each costs, how it moved, and when it is checked next.
 * Web twin: apps/web/src/components/journeys/trips-page.tsx.
 */
export function TripsHome(): React.JSX.Element {
  const api = useApiClient();
  const router = useRouter();
  const queryClient = useQueryClient();
  const c = useTheme().tokens.color;
  const { compareWeeks } = useFeatures();
  const { user, isLoading } = useAuth();
  const { by, shape } = useBoardLayout();
  const phone = shape === 'phone';
  const { focus, returnTo } = useFocusTargets();
  const enabled = !isLoading && user !== null;
  const userId = user?.id;

  const query = useTripsList();
  const trips = query.data ?? [];
  // None of these holds up the list, nor hides it when it fails.
  const draft = useQuery({ queryKey: ['draft'], queryFn: () => api.drafts.current(), enabled }).data ?? null;
  const comparison = useQuery({
    queryKey: [...COMPARISON_KEY, 'newest'],
    queryFn: () => api.comparisons.newest(),
    enabled: enabled && compareWeeks,
  }).data;
  const insights = useQuery({ queryKey: INSIGHTS_KEY, queryFn: () => api.getInsights(), enabled: trips.length > 0 }).data;
  const plan = useQuery({ queryKey: ['plan'], queryFn: () => api.getPlan(), enabled }).data ?? null;

  const held = useWaitingRoute();
  const route = held && userId ? stillWaiting(held, userId) : null;
  const waits = route && !('ended' in route) ? route : null;
  // Reviewed before signing in: its form is next.
  const accepted = held?.stage === 'accepted' && enabled;
  // Not before it is known whether the account has a plan: without one, the route waits behind the plan page.
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.getMe(), enabled: accepted }).data;
  const open = accepted && me?.locked === false;
  React.useEffect(() => {
    if (open) router.push('/trip/new?pinpoints=1');
  }, [open, router]);

  /** Where the form left on this phone goes, or null without one. */
  const [local, setLocal] = React.useState<string | null>(null);
  /** It began as a Pinpoints route. */
  const [fromPinpoints, setFromPinpoints] = React.useState(false);
  useFocusEffect(
    React.useCallback(() => {
      if (!userId) return;
      let here = true;
      void queryClient.invalidateQueries({ queryKey: ['draft'] });
      void formStore.savedForm(userId, todayIso()).then((kept) => {
        if (!here) return;
        const form = kept && (kept.arrival || isStarted(kept.form)) ? kept.form : null;
        setFromPinpoints(Boolean(kept?.arrival));
        setLocal(form && (form.kind === 'multi_city' ? (form.flights[0]?.destination ?? '') : form.destination || form.city));
      });
      return () => {
        here = false;
      };
    }, [queryClient, userId]),
  );

  // The sheet's name outlives its closing, so its words stay while it fades.
  const [sheet, setSheet] = React.useState<{ kind: Kind; trip: TripSummary; open: boolean } | null>(null);
  const close = (then?: () => void) => {
    if (sheet?.open) returnTo(menuId(sheet.trip.id));
    setSheet((was) => was && { ...was, open: false });
    if (then) setTimeout(then, MODAL_CLOSE_MS);
  };
  /** What the server said there is no room for. */
  const [full, setFull] = React.useState('');
  const saving = React.useRef(false);
  const swap = (kind: Kind) => setSheet((was) => was && { ...was, kind });
  const [wrong, setWrong] = React.useState<string | null>(null);

  const refresh = useMutation({
    mutationFn: async (trip: TripSummary | null) => {
      const { refresh_group_id } = await (trip ? api.refreshTrip(trip.id) : api.refreshAll());
      say('Checking prices…');
      return pollRefreshStatus(refresh_group_id, { getStatus: (id) => api.getRefreshStatus(id) });
    },
    onSuccess: (outcome) => {
      if (outcome.kind === 'completed') say('Prices checked');
      else if (outcome.kind === 'failed') say('Prices couldn’t be checked. Your last prices are still here.');
    },
    onError: (error) => say(refreshErrorCopy(error)?.message ?? problemText(error)),
    onSettled: () => void invalidateTripLists(queryClient),
  });

  /** Pausing another trip for this one is a single save on the server: both happen or neither. */
  const track = async (trip: TripSummary, on: boolean, pause?: TripSummary): Promise<string | null> => {
    let paused = false;
    saving.current = true;
    try {
      paused = await api.updateTripStatus(trip.id, on ? 'active' : 'paused', pause?.id);
    } catch (error) {
      if (error instanceof ApiError && error.pausingHelps && !pause) {
        setFull(problemText(error));
        swap('full');
        return null;
      }
      const why = problemText(error);
      if (pause) {
        // Without an answer, the list shows what was saved.
        void invalidateTripLists(queryClient);
        return pauseProblem(why, pause.name, error instanceof ApiError ? error.status : null);
      }
      close();
      say(why);
      return why;
    } finally {
      saving.current = false;
    }
    close();
    say(on ? `Tracking ${trip.name}${pause && paused ? `. ${pause.name} is paused.` : ''}` : 'Tracking paused');
    void invalidateTrip(queryClient, trip.id);
    if (pause) void invalidateTrip(queryClient, pause.id);
    return null;
  };
  const rename = useMutation({
    mutationFn: ({ trip, name }: { trip: TripSummary; name: string }) => api.updateTrip(trip.id, { name }),
    onSuccess: (_saved, { trip }) => {
      close();
      say('Trip renamed');
      void invalidateTrip(queryClient, trip.id);
    },
    onError: (error) => setWrong(problemText(error)),
  });
  const remove = useMutation({
    mutationFn: (trip: TripSummary) => api.deleteTrip(trip.id),
    onSuccess: () => {
      close();
      say('Trip deleted');
      void invalidateTripLists(queryClient);
    },
    onError: (error) => setWrong(problemText(error)),
  });

  const now = new Date();
  const loaded = query.data !== undefined;
  const empty = loaded && trips.length === 0;
  const continues = local !== null || draft !== null;
  const last = compareWeeks ? comparisonRow(comparison ?? null, placeFor) : null;
  const byTrip = new Map((insights?.trips ?? []).map((each) => [each.trip_id, each]));
  const newTrip = (
    <Action label="New trip" testID="new-trip-fab" leading={Plus} onPress={() => router.push('/trip/new')} />
  );

  let list: React.ReactNode = null;
  if (!loaded && !query.isError)
    list = (
      <View accessible accessibilityLabel="Loading your trips" style={styles.skeleton}>
        {[0, 1, 2].map((row) => (
          <View key={row} style={[styles.bone, { backgroundColor: c.surfaceAlt }]} />
        ))}
      </View>
    );
  else if (empty)
    list = (
      <View testID="no-trips" style={styles.empty}>
        <View style={[styles.runway, { backgroundColor: c.board }]}>
          <Plane size={38} color={c.boardSign} />
        </View>
        <T size={by(24.4, 28.8, 28.8, 28.8)} weight={800} tracking={-0.025} accessibilityRole="header" style={styles.centered}>
          Your first trip starts here
        </T>
        <T size={16.8} line={1.45} c="muted" style={styles.centered}>
          Pick your flights or hotel. We’ll check the price and let you know when it drops.
        </T>
        {continues ? null : newTrip}
        <TextLink
          label="Explore in Pinpoints"
          testID="open-pinpoints"
          size={16}
          before={MapPin}
          onPress={() => void Linking.openURL(PINPOINTS_URL)}
        />
      </View>
    );
  else if (loaded)
    list = (
      <>
        <View testID="trips-list" style={[styles.list, { borderTopColor: c.soft }]}>
          {trips.map((trip) => (
            <Entry
              key={trip.id}
              trip={trip}
              view={tripRow(trip, byTrip.get(trip.id), now)}
              focus={focus}
              onOpen={() => router.push(`/trip/${trip.id}`)}
              onMenu={() => {
                setWrong(null);
                setSheet({ kind: 'menu', trip, open: true });
              }}
            />
          ))}
        </View>
        <Hint>Changes are measured from the day before’s check. Times are Pacific.</Hint>
      </>
    );

  const picked = sheet?.trip;
  return (
    <Page
      testID="trips-home"
      home
      refreshControl={
        <RefreshControl
          refreshing={query.isRefetching}
          onRefresh={() => {
            void query.refetch();
            void refetchInsights(queryClient);
          }}
          tintColor={c.ink}
          colors={[c.primary]}
        />
      }
    >
      <PageTitle
        right={
          <View style={styles.tools}>
            {trips.length > 0 ? (
              <Pressable
                testID="refresh-trips"
                accessibilityRole="button"
                accessibilityLabel={refresh.isPending ? 'Checking prices' : 'Refresh trips'}
                accessibilityState={{ disabled: refresh.isPending, busy: refresh.isPending }}
                disabled={refresh.isPending}
                onPress={() => refresh.mutate(null)}
                style={[styles.round, { borderColor: c.soft, opacity: refresh.isPending ? 0.5 : 1 }]}
              >
                <RefreshCw size={19} color={c.ink} />
              </Pressable>
            ) : null}
            {empty ? null : newTrip}
          </View>
        }
      >
        Trips
      </PageTitle>
      {loaded ? (
        <T size={by(15, 17, 17, 17)} c="muted" testID="trips-count">
          {activeText(trips, plan)}
        </T>
      ) : null}
      <View style={{ marginTop: phone ? 14 : 26 }}>
        {query.isError ? (
          <Notice
            title={loaded ? 'You’re offline' : undefined}
            action={{ label: 'Try again', testID: 'retry-load', onPress: () => void query.refetch() }}
          >
            {loaded ? 'Saved prices are still here. Reconnect for the latest checks.' : problemText(query.error)}
          </Notice>
        ) : null}
        {last ? (
          <RowLink
            testID="last-comparison"
            icon={Calendar}
            title={last.title}
            about={last.about}
            onPress={() => router.push('/trip/compare')}
          />
        ) : null}
        {waits && !accepted ? (
          <RowLink
            testID="continue-route-row"
            icon={Pencil}
            title="Continue your Pinpoints draft"
            about={previewOf(waits.route, todayIso(), placeFor, String).title}
            onPress={() => router.push('/trip/new?pinpoints=1')}
          />
        ) : null}
        {loaded && continues ? (
          <RowLink
            testID="continue-draft-row"
            icon={Pencil}
            title={`Continue your ${(local === null ? draft && draft.source !== 'vpt' : fromPinpoints) ? 'Pinpoints ' : ''}draft`}
            about={
              local !== null
                ? local
                  ? place(local)
                  : 'Finish your trip'
                : draft?.track_flights
                  ? `${place(draft.origin_airport)} → ${place(draft.destination_code)}`
                  : place(draft?.destination_code ?? '')
            }
            onPress={() => router.push(local !== null ? '/trip/new?continue=1' : '/trip/review')}
          />
        ) : null}
        {list}
      </View>

      {/* One modal for them all: going from the menu to another never closes it. */}
      <Sheet
        title={sheet ? (sheet.kind === 'menu' ? sheet.trip.name : TITLES[sheet.kind]) : ''}
        open={sheet?.open === true}
        onClose={() => {
          // What is being saved goes on, so its answer needs somewhere to be read.
          if (!saving.current) close();
        }}
      >
        {sheet?.kind === 'menu' && picked ? (
          <Menu
            trip={picked}
            view={tripRow(picked, undefined, now)}
            nearby={compareWeeks && offersNearby(picked, todayIso())}
            onOpen={swap}
            onTrack={(on) => void track(picked, on)}
            onRefresh={() => close(() => refresh.mutate(picked))}
            onNearby={() => close(() => router.push(`/trip/${picked.id}/nearby`))}
          />
        ) : null}
        {sheet?.kind === 'alerts' && picked ? (
          <AlertsForm
            key={picked.id}
            trip={picked}
            onSaved={(words) => {
              close();
              say(words);
              void invalidateTrip(queryClient, picked.id);
            }}
          />
        ) : null}
        {sheet?.kind === 'bill' && picked ? <Bill trip={picked} /> : null}
        {sheet?.kind === 'rename' && picked ? (
          <RenameSheet
            name={picked.name}
            saving={rename.isPending}
            onSave={(name) => rename.mutate({ trip: picked, name })}
          />
        ) : null}
        {sheet?.kind === 'delete' && picked ? (
          <>
            <Note>{`This permanently deletes ${picked.name} and all its price history.`}</Note>
            <Save
              danger
              testID="delete-trip"
              label="Delete trip"
              disabled={remove.isPending}
              onPress={() => remove.mutate(picked)}
            />
            <MenuItem label="Cancel" onPress={() => close()} />
          </>
        ) : null}
        {sheet?.kind === 'full' && picked ? (
          <Capacity why={full} onPause={(pause) => track(picked, true, pause)} onClose={() => close()} />
        ) : null}
        {wrong && (sheet?.kind === 'rename' || sheet?.kind === 'delete') ? (
          <T size={15} weight={700} c="stop" accessibilityLiveRegion="polite" style={styles.wrong}>
            {wrong}
          </T>
        ) : null}
      </Sheet>
    </Page>
  );
}

function RowLink({
  icon: Icon,
  title,
  about,
  testID,
  onPress,
}: {
  icon: LucideIcon;
  title: string;
  about: string;
  testID: string;
  onPress: () => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <PressRow
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${about}`}
      onPress={onPress}
      style={[styles.rowLink, { borderTopColor: c.soft }]}
    >
      <Icon size={20} color={c.ink} />
      <View style={styles.grow}>
        <T size={16} weight={700}>
          {title}
        </T>
        <Hint>{about}</Hint>
      </View>
      <ChevronRight size={18} color={c.ink} />
    </PressRow>
  );
}

const TONES = { good: 'go', warm: 'hold', plain: 'ink' } as const;

function Entry({
  trip,
  view,
  focus,
  onOpen,
  onMenu,
}: {
  trip: TripSummary;
  view: TripRowView;
  focus: FocusTarget;
  onOpen: () => void;
  onMenu: () => void;
}): React.JSX.Element {
  const [pressed, setPressed] = React.useState(false);
  const c = useTheme().tokens.color;
  const { shape, stackedRows } = useBoardLayout();
  const phone = shape === 'phone';
  const big = phone ? 19.2 : 23.4;
  const timing = (
    <View style={phone ? styles.timingPhone : styles.timing}>
      <T size={phone ? 14 : 16} weight={700} c={TONES[view.tone]}>
        {view.status}
      </T>
      <T size={14} c="muted">
        {view.schedule}
      </T>
    </View>
  );
  const quote = (
    <View style={stackedRows ? styles.quoteStacked : phone ? styles.quotePhone : styles.quote}>
      <View style={[styles.price, stackedRows ? null : styles.right]}>
        {view.change ? (
          <View style={[styles.badge, { backgroundColor: view.change.up ? c.holdBg : c.goBg }]}>
            <T size={phone ? 12.8 : 13.8} weight={700} c={view.change.up ? 'hold' : 'go'}>
              {view.change.text}
            </T>
          </View>
        ) : null}
        <T size={big} weight={800} tracking={-0.022}>
          {view.price}
        </T>
      </View>
      <T size={14} c="muted" style={stackedRows ? null : styles.textRight}>
        {view.about}
      </T>
    </View>
  );
  const name = (
    <View style={styles.grow}>
      <T size={big} weight={800} tracking={-0.022}>
        {view.name}
      </T>
      <T size={14} c="muted" style={styles.route}>
        {view.route}
      </T>
    </View>
  );
  return (
    <View testID="trip-entry" style={[styles.entry, { borderBottomColor: c.soft }]}>
      {pressed ? <PressTint /> : null}
      <Pressable
        testID={`trip-row-${trip.id}`}
        accessibilityRole="button"
        accessibilityLabel={[
          view.name,
          view.route,
          view.price === '—' ? null : view.price,
          view.about,
          view.change?.spoken,
          view.status,
          view.schedule,
        ]
          .filter(Boolean)
          .join(', ')}
        onPress={onOpen}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        style={phone ? styles.openPhone : styles.open}
      >
        {phone ? (
          <>
            <View style={stackedRows ? styles.stacked : styles.topRow}>
              {name}
              {quote}
            </View>
            {timing}
          </>
        ) : (
          <>
            <View style={styles.dest}>
              <View style={[styles.datebox, { backgroundColor: c.board }]}>
                <T size={12.8} weight={700} c="boardSign" allowFontScaling={false}>
                  {view.month.toUpperCase()}
                </T>
                <T size={24} weight={800} c="boardInk" line={1.13} allowFontScaling={false}>
                  {view.day}
                </T>
              </View>
              {name}
            </View>
            {timing}
            {quote}
          </>
        )}
      </Pressable>
      <Pressable
        ref={focus(menuId(trip.id))}
        testID={menuId(trip.id)}
        accessibilityRole="button"
        accessibilityLabel={`Actions for ${view.name}, ${tripDays(trip)}`}
        onPress={onMenu}
        style={[styles.dots, phone ? null : styles.dotsMiddle]}
      >
        <Ellipsis size={22} color={c.muted} />
      </Pressable>
    </View>
  );
}

function MenuRow({
  icon: Icon,
  label,
  about,
  danger = false,
  testID,
  onPress,
}: {
  icon?: LucideIcon;
  label: string;
  about?: string;
  danger?: boolean;
  testID: string;
  onPress: () => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const ink = danger ? c.stop : c.ink;
  return (
    <PressRow
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={[label, about].filter(Boolean).join(', ')}
      onPress={onPress}
      style={[styles.menuRow, { borderBottomColor: c.soft }]}
    >
      {Icon ? <Icon size={20} color={ink} /> : null}
      <View style={styles.grow}>
        <T size={16} weight={700} c={danger ? 'stop' : 'ink'}>
          {label}
        </T>
        {about ? <Hint>{about}</Hint> : null}
      </View>
      <ChevronRight size={18} color={ink} />
    </PressRow>
  );
}

function Menu({
  trip,
  view,
  nearby,
  onOpen,
  onTrack,
  onRefresh,
  onNearby,
}: {
  trip: TripSummary;
  view: TripRowView;
  nearby: boolean;
  onOpen: (kind: Kind) => void;
  onTrack: (on: boolean) => void;
  onRefresh: () => void;
  onNearby: () => void;
}): React.JSX.Element {
  const paused = trip.status === 'paused';
  const live = !view.done && trip.status !== 'expired';
  const target = Number(trip.alert?.threshold_value ?? 0);
  const alert =
    remainingAlert(trip, trackingOf(trip.status)) ??
    (!trip.alert ? 'Off' : target > 0 ? `Trip budget ${formatMoney(target)}` : 'Any price drop');
  return (
    <View testID="trip-menu">
      <T size={17} weight={700}>{`${tripRoute(trip)} · ${tripDays(trip)}`}</T>
      <View style={styles.menuIntro}>
        <Hint>
          {[
            trip.last_refreshed ? `Last checked ${pacificTime(trip.last_refreshed)}` : 'No successful check yet',
            trip.receipt?.next_check_at ? view.schedule : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </Hint>
      </View>
      {live ? (
        <>
          <MenuRow icon={Bell} testID="menu-alerts" label="Price alerts" about={alert} onPress={() => onOpen('alerts')} />
          <MenuRow
            icon={Clock}
            testID="menu-track"
            label={paused ? 'Resume tracking' : 'Pause tracking'}
            about={paused ? 'Uses one active trip' : 'Keep prices and history'}
            onPress={() => onTrack(paused)}
          />
        </>
      ) : null}
      {live && !paused ? (
        <MenuRow icon={RefreshCw} testID="menu-refresh" label="Check again" about="Refresh this trip" onPress={onRefresh} />
      ) : null}
      {nearby ? (
        <MenuRow
          icon={Calendar}
          testID="menu-nearby"
          label="Compare nearby dates"
          about="See the cost before comparing"
          onPress={onNearby}
        />
      ) : null}
      {view.missing ? null : <MenuRow testID="menu-bill" label="Price breakdown" onPress={() => onOpen('bill')} />}
      <MenuRow testID="menu-rename" label="Rename trip" onPress={() => onOpen('rename')} />
      <MenuRow testID="menu-delete" label="Delete trip" danger onPress={() => onOpen('delete')} />
    </View>
  );
}

function Bill({ trip }: { trip: TripSummary }): React.JSX.Element {
  const purchases = trip.purchases ?? [];
  const bought = (kind: string) => purchases.some((each) => each.kind === kind);
  const sides = {
    trackFlights: trip.track_flights === true && !bought('flight'),
    trackHotels: trip.track_hotels === true && !bought('hotel'),
  };
  const prices = {
    flight: sides.trackFlights ? number(trip.current_flight_price) : null,
    hotel: sides.trackHotels ? number(trip.current_hotel_price) : null,
    total: number(trip.receipt?.tracked_total) ?? number(trip.total_price),
  };
  const lines: BillLine[] = [
    ...(sides.trackFlights ? [{ label: 'Flights', amount: prices.flight }] : []),
    ...(sides.trackHotels ? [{ label: 'Hotel', amount: prices.hotel }] : []),
  ];
  const all = nothingLeftToTrack(trip);
  const held = alertPrices(prices, sides);
  const tracking = trackingOf(trip.status);
  const cents = centsShown(trip.alert, held, tracking, sides);
  return (
    <BillSheet
      about={`${trip.name} · ${tripDays(trip)}`}
      lines={lines}
      paid={purchases.map(({ kind, price }) => ({
        label: kind === 'flight' ? 'Flights · Paid' : 'Hotel · Paid',
        amount: formatMoney(price),
      }))}
      paidNote={paymentsNote(trip, all)}
      total={all ? null : prices.total}
      cents={cents.total || cents.flight || cents.hotel}
      follows={alertFollows(trip.alert, held, tracking)}
      extras={(trip.receipt?.extra_costs ?? []).map(({ label, amount }) => ({ label, amount: Number(amount) }))}
      estimate={number(trip.receipt?.estimated_total)}
    />
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  centered: { textAlign: 'center', maxWidth: 390 },
  right: { justifyContent: 'flex-end' },
  textRight: { textAlign: 'right' },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  round: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 22 },
  skeleton: { gap: 22 },
  bone: { height: 76, borderRadius: 8 },
  empty: { alignItems: 'center', gap: 14, marginTop: 48 },
  runway: { width: 66, height: 66, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  list: { marginBottom: 16, borderTopWidth: 1 },
  rowLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 62,
    paddingVertical: 9,
    paddingHorizontal: 2,
    borderTopWidth: 1,
  },
  // The trip opens from anywhere in its row. The menu's button lies over the room kept free for it.
  entry: { borderBottomWidth: 1 },
  open: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 24, paddingRight: 48 },
  openPhone: { paddingVertical: 18, gap: 10, paddingRight: 48 },
  topRow: { flexDirection: 'row', gap: 8 },
  stacked: { gap: 10 },
  route: { marginTop: 4 },
  dest: { flex: 1.3, flexDirection: 'row', alignItems: 'center', gap: 16, minWidth: 0 },
  datebox: { width: 54, paddingTop: 8, paddingBottom: 7, borderRadius: 10, alignItems: 'center' },
  timing: { flex: 0.85, gap: 5, minWidth: 0 },
  timingPhone: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 2 },
  quote: { flex: 0.72, gap: 4, minWidth: 0 },
  quotePhone: { gap: 4, maxWidth: '55%' },
  quoteStacked: { gap: 4 },
  price: { flexDirection: 'row', flexWrap: 'wrap-reverse', alignItems: 'center', columnGap: 6, rowGap: 4 },
  badge: { paddingVertical: 3, paddingHorizontal: 5, borderRadius: 6 },
  dots: { position: 'absolute', top: 0, right: 0, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  dotsMiddle: { top: '50%', marginTop: -22 },
  menuIntro: { marginBottom: 12 },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
    paddingVertical: 8,
    paddingHorizontal: 2,
    borderBottomWidth: 1,
  },
  wrong: { marginTop: 12 },
});
