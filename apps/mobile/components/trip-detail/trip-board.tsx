import React from 'react';
import { AccessibilityInfo, Alert, Linking, Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Calendar,
  ChevronDown,
  Clock,
  Ellipsis,
  Users,
  type LucideIcon,
} from '@/lib/icons';
import { KeyboardScrollView } from '@/components/keyboard-scroll';
import {
  alertDraft,
  type AlertPrefs,
  alertPrices,
} from '@/lib/alert-line';
import type { PurchaseKind, TripDetail } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { useApiClient } from '@/lib/api/provider';
import type { HotelOffer, PriceSnapshot } from '@/lib/aurora';
import { BOOK_COPY } from '@/lib/booking';
import { type BudgetLine, budgetLines, paymentsNote, remainingAlert } from '@/lib/bought';
import type { PickedHotel } from '@/lib/hotel-pick';
import { PAGE_MAX_WIDTH } from '@/lib/layout/trip-board-layout';
import { isPricing, SLOW_PRICING_MS, SLOW_PRICING_TEXT } from '@/lib/leg-board';
import { formatMoney, orderedPurchases, paidTotal, purchaseFor } from '@/lib/purchases';
import { useTheme } from '@/lib/theme';
import {
  alertFollows,
  alertStatus,
  cabinName,
  dailyPrices,
  centsShown,
  dateSpan,
  dayBefore,
  type DayPrices,
  formatDateTime,
  noPriceNote,
  priceMove,
  quote,
  recentPoints,
  ticketTitle,
  TRACKING_STOPPED,
  trackingOf,
  typicalOf,
  watchedSide,
} from '@/lib/trip-board';
import { invalidateTrip, invalidateTripLists } from '@/lib/trip-queries';
import { BoardBand, BoardTabs } from './board-band';
import { BoughtGroup, MarkBoughtLink } from './bought-group';
import { TextLink } from '@/components/compare/parts';
import { wayBackStore } from '@/components/journeys/form-store';
import { FlightPicker, HotelPicker } from './compare-picker';
import { MODAL_CLOSE_MS, useFocusTargets } from './focus';
import { FlightGroups, HotelGroup, Pair, Rule } from './itinerary';
import { PaidBoard, PriceBoard } from './price-board';
import { type PurchaseRequest, PurchaseSheet, type SideForSale } from './purchase-sheet';
import {
  AlertSheet,
  type BillLine,
  BillSheet,
  HistorySheet,
  type MenuEntry,
  MenuItem,
  Note,
  RenameSheet,
  Save,
  Sheet,
  type SheetName,
} from './sheets';
import { T } from './text';
import { useBoardLayout } from './use-board-layout';

/** What the alert's price is for. */
const ALERT_COVERS = {
  trip_total: 'Flights and hotel for your group. Extras are excluded.',
  flight_total: 'Flights for your group.',
  hotel_total: 'Hotel for your group.',
} as const;

const SHEET_TITLES: Record<SheetName, string> = {
  more: 'Trip actions',
  alert: 'Edit price alert',
  bill: 'Price breakdown',
  history: 'Price history',
  schedule: 'Price checks',
  rename: 'Rename trip',
  delete: 'Delete this trip?',
};

const HOTEL = 'hotel';
const SIDES = ['flight', 'hotel'] as const;
const TAB_BAR = 54;
const SAID_MS = 8_000;

export interface TripBoardProps {
  /** The trip as it reads now, a pick being saved included. */
  trip: TripDetail;
  /** Offers "Compare nearby dates". */
  nearby?: boolean;
  sides: { trackFlights: boolean; trackHotels: boolean };
  prices: { total: number | null; flight: number | null; hotel: number | null };
  /** The flights' price is the last pick's until the new one is checked. */
  old: boolean;
  checking: boolean;
  /** Each day's checks of these flights, and every check for the hotel's own days. */
  flightHistory: PriceSnapshot[];
  history: PriceSnapshot[];
  hotels: HotelOffer[];
  hotel: HotelOffer | null;
  pickedHotel: PickedHotel | null;
  hotelNote: string | null;
  nights: number;
  target: number | null;
  busyLegId: string | null;
  busy: { hotel: boolean; refresh: boolean; remove: boolean };
  splitNote: React.ReactNode;
  /** Nothing is left to track. */
  allBought: boolean;
  /** Whether a booked hotel's cancellation deadline can be saved. */
  deadlines: boolean;
  /** What the purchase sheet is open for, and what it knows of the sides still tracked. */
  purchase: PurchaseRequest | null;
  forSale: Partial<Record<PurchaseKind, SideForSale>>;
  /** What was just removed from tracking, for a while. */
  removedNote: React.ReactNode;
  /** Stands in for the board and itinerary before the first price. */
  instead: React.ReactNode | null;
  canBook: (kind: PurchaseKind) => boolean;
  onPick: (legId: string, key: string | null) => void;
  onGrouping: (legId: string, separate: boolean) => void;
  onPickHotel: (pick: PickedHotel | null) => void;
  onRemoveHotel: (offerKey: string) => void;
  onSaveAlert: (prefs: AlertPrefs) => Promise<boolean>;
  onRefresh: () => void;
  /** Booking is open over the page. */
  dialogOpen: boolean;
  onBook: (kind: PurchaseKind) => void;
  /** Open the purchase sheet, or close it. */
  onPurchase: (request: PurchaseRequest | null) => void;
  /** Read the trip again. Null when that failed. */
  onReload: () => Promise<TripDetail | null>;
}

const failed = (title: string) => (err: unknown) =>
  Alert.alert(title, err instanceof ApiError ? err.detail : 'Please try again in a moment.');

/** What the menu changes about the trip itself. */
function useTripActions(tripId: string, onRenamed: () => void) {
  const api = useApiClient();
  const router = useRouter();
  const queryClient = useQueryClient();
  const rename = useMutation({
    mutationFn: (name: string) => api.updateTrip(tripId, { name }),
    onSuccess: async () => {
      await invalidateTrip(queryClient, tripId);
      onRenamed();
    },
    onError: failed('Couldn’t save that'),
  });
  const status = useMutation({
    mutationFn: (next: 'active' | 'paused') => api.updateTripStatus(tripId, next),
    onSuccess: () => invalidateTrip(queryClient, tripId),
    onError: failed('Update failed'),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteTrip(tripId),
    onSuccess: () => {
      void invalidateTripLists(queryClient);
      router.dismissAll();
    },
    onError: failed('Delete failed'),
  });
  return { rename, status, remove };
}

/** The redesigned trip page: one tracked price, the itinerary it is for, and everything else a press away. */
export function TripBoard(props: TripBoardProps): React.JSX.Element {
  const { trip, sides, prices, old, hotels, hotel, pickedHotel, nights, busyLegId, busy, instead } = props;
  const router = useRouter();
  const { tokens } = useTheme();
  const c = tokens.color;
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const layout = useBoardLayout();
  const { by, shape, pad } = layout;
  const phone = shape === 'phone';
  const { focus, returnTo } = useFocusTargets();

  // The sheet's name outlives its closing, so its words stay while it fades.
  const [sheet, setSheet] = React.useState<{ name: SheetName; opener: string; open: boolean } | null>(null);
  const [comparing, setComparing] = React.useState<{ id: string; opener: string } | null>(null);
  const openSheet = (name: SheetName, opener: string) => setSheet({ name, opener, open: true });
  const closeSheet = () => {
    if (!sheet?.open) return;
    setSheet({ ...sheet, open: false });
    returnTo(sheet.opener);
  };
  const closeComparison = () => {
    if (comparing) returnTo(comparing.opener);
    setComparing(null);
  };
  const actions = useTripActions(trip.id, () => {
    if (sheet?.name === 'rename') closeSheet();
  });
  // Booking opens from the menu, over the page.
  const { dialogOpen } = props;
  const wasOpen = React.useRef(dialogOpen);
  React.useEffect(() => {
    if (wasOpen.current && !dialogOpen) returnTo('open-more');
    wasOpen.current = dialogOpen;
  }, [dialogOpen, returnTo]);
  const closePurchase = (opener: string) => {
    returnTo(opener);
    props.onPurchase(null);
  };
  // What buying or undoing changed, said on the page for a while.
  const [pinpoints, setPinpoints] = React.useState<string | null>(null);
  React.useEffect(() => void wayBackStore.from(trip.id).then(setPinpoints), [trip.id]);
  const [said, setSaid] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!said) return;
    // iOS drops an announcement made while focus is still moving.
    const tell = setTimeout(
      () => Platform.OS === 'ios' && AccessibilityInfo.announceForAccessibility(said),
      MODAL_CLOSE_MS * 2,
    );
    const clear = setTimeout(() => setSaid(null), SAID_MS);
    return () => {
      clearTimeout(tell);
      clearTimeout(clear);
    };
  }, [said]);

  const legs = trip.legs ?? [];
  const tickets = sides.trackFlights ? (trip.tickets ?? []) : [];
  const both = sides.trackFlights && sides.trackHotels;
  const covers = both ? 'Flights + hotel' : sides.trackFlights ? 'Flights' : 'Hotel';
  const tracking = trackingOf(trip.status);
  const paused = tracking === 'paused';
  const adults = trip.adults ?? 1;
  const people = `${adults} ${adults === 1 ? 'adult' : 'adults'}`;
  const dates = dateSpan(trip.depart_date, trip.return_date);
  const stayFrom = trip.hotel_prefs?.check_in ?? trip.depart_date;
  const stayTo = trip.hotel_prefs?.check_in ? trip.hotel_prefs.check_out : trip.return_date;
  const stay = stayFrom && stayTo ? { from: stayFrom, to: stayTo } : null;

  // One comparison day for the board and both sides, so the two changes add up to the total's.
  const days = React.useMemo(() => dailyPrices(props.flightHistory, both), [props.flightHistory, both]);
  // The hotel's own days: its price stands whatever flights a check was for.
  const hotelDays = React.useMemo(
    () => dailyPrices(props.history.map((check) => ({ ...check, flight_price: null, total_price: null })), false),
    [props.history],
  );
  const points = recentPoints(days, (row: DayPrices) =>
    both ? row.total : sides.trackFlights ? row.minFlight : row.minHotel,
  );
  const before = dayBefore(points);
  const since = before?.label ?? null;
  const beforeRow = days.find((row) => row.day === before?.day);
  const hotelBefore = beforeRow
    ? { value: beforeRow.minHotel, label: beforeRow.label }
    : dayBefore(recentPoints(hotelDays, (row) => row.minHotel));
  const typical = typicalOf(points);

  const pricing = isPricing(tickets);
  const [slow, setSlow] = React.useState(false);
  React.useEffect(() => {
    if (!pricing) return;
    const timer = setTimeout(() => setSlow(true), SLOW_PRICING_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [pricing]);

  const held = old ? { total: null, flight: null, hotel: prices.hotel } : alertPrices(prices, sides);
  const watched = held[watchedSide(trip.alert)];
  // The last pick's price keeps its cents while the new one is checked.
  const cents = centsShown(trip.alert, alertPrices(prices, sides), tracking, sides);
  const fareFailed = tickets.some((ticket) => ticket.status === 'failed');
  let message: string | null = null;
  if (old || props.checking) message = 'Checking the ticket price…';
  else if (props.hotelNote) message = props.hotelNote;
  else if (prices.total === null)
    message = fareFailed
      ? 'The total returns when this fare can be checked.'
      : tickets.some((ticket) => ticket.status === 'no_fare')
        ? 'No fare fits your settings today.'
        : 'Choose an available option for a total.';
  else if (points.length < 2) message = 'History starts with this selection.';

  // Android reads the message through its live region; iOS has to be told, and told the new total.
  const news = instead || props.allBought ? null : (message ?? `Trip price ${quote(prices.total, cents.total)}`);
  // A new alert can only change how the same total is written: that is no news.
  const newsOf = news === null ? null : (message ?? prices.total);
  const told = React.useRef(newsOf);
  React.useEffect(() => {
    if (newsOf === told.current) return;
    told.current = newsOf;
    if (news && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(news);
  }, [news, newsOf]);

  const scroll = React.useRef<React.ComponentRef<typeof KeyboardScrollView>>(null);
  const scrolled = React.useRef(0);
  // On a phone the details open under the tabs: bring them into view.
  const showRow = (row: React.ComponentRef<typeof View> | null) =>
    row?.measureInWindow((_x, top, _width, rowHeight) => {
      const bottom = height - (phone ? TAB_BAR + insets.bottom : insets.bottom) - 12;
      const ceiling = insets.top + by(52, 56, 56, 68) + 12;
      const over = Math.min(top + rowHeight - bottom, top - ceiling);
      if (over > 0) scroll.current?.scrollTo({ y: scrolled.current + over, animated: true });
    });

  const openSides = SIDES.filter((kind) => (kind === 'flight' ? sides.trackFlights : sides.trackHotels));
  const tracked = openSides.length > 0;
  const swap = (name: SheetName) => () => setSheet((current) => current && { ...current, name });
  // iOS drops a screen or sheet shown while this one is still fading out.
  const then = (run: () => void) => () => {
    setSheet((current) => current && { ...current, open: false });
    setTimeout(run, MODAL_CLOSE_MS);
  };
  const menu: MenuEntry[] = [
    ...(tracked && !instead
      ? [
          { label: 'Edit price alert', onPress: swap('alert') },
          { label: 'Price breakdown', onPress: swap('bill') },
        ]
      : []),
    ...(tracked ? [{ label: 'Check schedule & refresh', onPress: swap('schedule') }] : []),
    ...(instead
      ? []
      : openSides.flatMap((kind) => [
          {
            label: BOOK_COPY[kind].button,
            onPress: then(() => props.onBook(kind)),
            disabled: !props.canBook(kind) || (kind === 'flight' ? prices.flight : prices.hotel) === null,
          },
        ])),
    { label: 'Rename trip', onPress: swap('rename') },
    { label: 'Edit trip', onPress: then(() => router.push(`/trip/${trip.id}/edit`)) },
    {
      label: trip.status === 'active' ? 'Pause tracking' : 'Resume tracking',
      onPress: () => {
        closeSheet();
        actions.status.mutate(trip.status === 'active' ? 'paused' : 'active');
      },
      disabled: actions.status.isPending,
    },
    { label: 'Delete trip', onPress: swap('delete'), danger: true },
  ];

  const billLines: BillLine[] = [
    ...tickets.map((ticket, index) => ({
      label: [
        ticketTitle(ticket, index, tickets.length).split(' · ')[0],
        tickets.length > 1 &&
          legs
            .filter((leg) => leg.ticket_id === ticket.id)
            .map((leg) => `${leg.origin} → ${leg.destination}`)
            .join(', '),
      ]
        .filter(Boolean)
        .join(' · '),
      amount: !old && (ticket.status === 'ok' || ticket.status === 'pricing') && ticket.price != null ? Number(ticket.price) : null,
    })),
    ...(sides.trackHotels
      ? [
          {
            label: nights > 0 ? `Hotel · ${nights} ${nights === 1 ? 'night' : 'nights'}` : 'Hotel',
            amount: prices.hotel,
          },
        ]
      : []),
  ];
  const paid: BudgetLine[] = orderedPurchases(trip.purchases).map(({ kind, price }) => ({
    label: kind === 'flight' ? 'Flights · Paid' : 'Hotel · Paid',
    amount: formatMoney(price),
  }));
  const extras: BillLine[] = (trip.receipt?.extra_costs ?? []).map(({ label, amount }) => ({
    label,
    amount: Number(amount),
  }));
  const estimate =
    trip.receipt?.estimated_total != null && !old && (prices.total !== null || props.allBought)
      ? Number(trip.receipt.estimated_total)
      : null;

  const openLeg = legs.find((leg) => leg.id === comparing?.id);
  const openTicket = tickets.find((ticket) => ticket.id === openLeg?.ticket_id);
  const firstLeg = legs.find((leg) => leg.id === (openTicket?.leg_ids ?? [])[0]);

  const toTrips = () => router.dismissTo('/');
  const toChat = () => router.push(`/trip/${trip.id}/chat`);
  const checked = trip.last_refreshed
    ? `Checked ${formatDateTime(trip.last_refreshed).replace(', ', ' at ')}`
    : 'Not checked yet';
  /** Under the dates on a phone, beside the name on anything wider. */
  const nearby = props.nearby ? (
    <TextLink
      testID="compare-nearby"
      label="Compare nearby dates"
      size={phone ? 15 : 16}
      before={Calendar}
      boxed={!phone}
      onPress={() => router.push(`/trip/${trip.id}/nearby`)}
    />
  ) : null;
  /** A trip that began there. The phone opens the Pinpoints app if it takes the link, and the website if not. */
  const toPinpoints = pinpoints ? (
    <View style={styles.toPinpoints}>
      <TextLink
        testID="return-to-pinpoints"
        role="link"
        label="Return to Pinpoints"
        size={phone ? 15 : 16}
        before={ArrowLeft}
        onPress={() => void Linking.openURL(pinpoints).catch(() => setSaid('Couldn’t open the page'))}
      />
    </View>
  ) : null;
  const schedule = (id: string) => (
    <Pressable
      ref={focus(id)}
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={`${paused ? 'Paused, ' : ''}${checked}, price checks`}
      onPress={() => openSheet('schedule', id)}
      style={styles.schedule}
    >
      <Clock size={16} color={c.muted} />
      <T size={by(13.8, 15.4, 15.4, 15.4)} weight={600} c="muted" style={styles.shrink}>
        {`${paused ? 'Paused · ' : ''}${checked}`}
      </T>
      <ChevronDown size={16} color={c.muted} />
    </Pressable>
  );

  const notices = [
    trip.status === 'error' || trip.status === 'expired' ? (
      <Notice key="stopped">
        {TRACKING_STOPPED[tracking] ?? 'The last check didn’t start. We’ll check again in the morning.'}
      </Notice>
    ) : null,
    fareFailed ? (
      <Notice
        key="failed"
        action={{ label: busy.refresh ? 'Checking…' : 'Try again', disabled: busy.refresh, onPress: props.onRefresh }}
      >
        Couldn’t check this fare.
      </Notice>
    ) : null,
    slow ? <Notice key="slow">{SLOW_PRICING_TEXT}</Notice> : null,
    props.splitNote ? <Notice key="split">{props.splitNote}</Notice> : null,
  ].filter(Boolean);

  const markLink = (kind: PurchaseKind) => (
    <MarkBoughtLink kind={kind} focus={focus} onPress={() => props.onPurchase({ step: 'mark', kind })} />
  );
  const bought = (kind: PurchaseKind) => {
    const purchase = purchaseFor(trip.purchases, kind);
    return purchase ? (
      <BoughtGroup
        trip={trip}
        purchase={purchase}
        deadlines={props.deadlines}
        focus={focus}
        onUndo={() => props.onPurchase({ step: 'undo', kind })}
        onDeadline={() => props.onPurchase({ step: 'deadline' })}
      />
    ) : null;
  };

  const list = (
    <View testID="itinerary" style={{ gap: by(17, 30, 30, 30) }}>
      {props.removedNote}
      {bought('flight')}
      {sides.trackFlights ? (
        <FlightGroups
          legs={legs}
          tickets={tickets}
          cents={cents.flight}
          move={old ? null : priceMove(prices.flight, beforeRow?.minFlight)}
          since={since}
          busyLegId={busyLegId}
          focus={focus}
          onOpened={showRow}
          onCompare={(id, opener) => setComparing({ id, opener })}
          onGrouping={props.onGrouping}
          onRetry={props.onRefresh}
          after={markLink('flight')}
        />
      ) : null}
      {bought('hotel')}
      {sides.trackHotels ? (
        <HotelGroup
          hotel={hotel}
          pickedName={pickedHotel?.name ?? null}
          picked={pickedHotel !== null}
          count={hotels.length}
          price={prices.hotel}
          cents={cents.hotel}
          nights={nights}
          stay={stay}
          move={priceMove(prices.hotel, hotelBefore?.value)}
          since={hotelBefore?.label ?? null}
          checking={trip.hotel_check === 'checking'}
          saving={busy.hotel}
          isRemoving={busy.remove}
          focus={focus}
          onOpened={showRow}
          onCompare={(opener) => setComparing({ id: HOTEL, opener })}
          onRemove={props.onRemoveHotel}
          after={markLink('hotel')}
        />
      ) : null}
    </View>
  );

  const board = props.allBought ? (
    <PaidBoard
      paid={formatMoney(paidTotal(trip.purchases ?? []))}
      people={people}
      focus={focus}
      onOpen={openSheet}
    />
  ) : (
    <PriceBoard
      covers={covers}
      tracking={tracking}
      total={prices.total}
      cents={cents.total}
      old={old}
      message={message}
      move={old ? null : priceMove(prices.total, before?.value)}
      since={since}
      points={points}
      typical={typical}
      target={props.target}
      alertText={remainingAlert(trip, tracking) ?? alertStatus(trip.alert, held, tracking)}
      budget={budgetLines(trip)}
      focus={focus}
      onOpen={openSheet}
    />
  );

  const edge = { paddingLeft: pad + insets.left, paddingRight: pad + insets.right };
  return (
    <View testID="trip-board" style={[styles.fill, { backgroundColor: c.page }]}>
      <BoardBand onTrips={toTrips} onChat={toChat} />

      <KeyboardScrollView
        ref={scroll}
        style={styles.fill}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={32}
        onScroll={(event) => {
          scrolled.current = event.nativeEvent.contentOffset.y;
        }}
        contentContainerStyle={[
          edge,
          styles.shell,
          { paddingTop: by(20, 36, 48, 48), paddingBottom: phone ? 20 : 52 + insets.bottom },
        ]}
      >
        <View style={[styles.title, { marginBottom: by(16, 32, 32, 32) }]}>
          <View style={styles.titleText}>
            <T
              size={by(34.4, 46.4, 46.4, 50)}
              weight={900}
              line={1.17}
              tracking={-0.043}
              accessibilityRole="header"
              maxFontSizeMultiplier={1.5}
            >
              {trip.name}
            </T>
            <View style={styles.when}>
              <When icon={Calendar}>{dates}</When>
              <When icon={Users}>{people}</When>
            </View>
            {phone ? nearby : null}
          </View>
          <View style={[styles.inline, styles.shrink, { gap: 8 }]}>
            {phone ? null : nearby}
            {tracked && !phone ? schedule('open-schedule') : null}
            <Pressable
              ref={focus('open-more')}
              testID="open-more"
              accessibilityRole="button"
              accessibilityLabel="Trip actions"
              disabled={actions.remove.isPending}
              onPress={() => openSheet('more', 'open-more')}
              style={[styles.more, { borderColor: c.soft }]}
            >
              <Ellipsis size={23} color={c.ink} />
            </Pressable>
          </View>
        </View>

        {instead ? (
          <>
            {instead}
            {toPinpoints}
          </>
        ) : (
          <>
            {notices.length > 0 ? <View style={styles.notices}>{notices}</View> : null}
            {/* The same views in both shapes, so a row opened in one stays open in the other. */}
            <View style={shape === 'beside' ? styles.columns : null}>
              <View style={shape === 'beside' ? { width: layout.board } : null}>
                {board}
                {toPinpoints}
              </View>
              <View style={shape === 'beside' ? [styles.flex, { marginLeft: layout.gap }] : { marginTop: by(21, 0, 36, 0) }}>
                {list}
              </View>
            </View>
            {phone && tracked ? (
              <View style={[styles.foot, { borderTopColor: c.soft }]}>{schedule('open-schedule-foot')}</View>
            ) : null}
          </>
        )}
      </KeyboardScrollView>

      {said ? (
        <View pointerEvents="box-none" style={styles.saidRow}>
          <Pressable
            testID="purchase-said"
            accessibilityRole="button"
            accessibilityHint="Closes this message"
            accessibilityLiveRegion="polite"
            onPress={() => setSaid(null)}
            style={[
              styles.said,
              { backgroundColor: c.ink, bottom: phone ? TAB_BAR + insets.bottom + 12 : insets.bottom + 24 },
            ]}
          >
            <T size={15} weight={600} line={1.4} c="page">
              {said}
            </T>
          </Pressable>
        </View>
      ) : null}

      <BoardTabs onTrips={toTrips} onChat={toChat} />

      {openLeg && openTicket && !instead ? (
        <FlightPicker
          key={openLeg.id}
          leg={openLeg}
          ticket={openTicket}
          adults={adults}
          outboundLabel={firstLeg && firstLeg.id !== openLeg.id ? (firstLeg.picked_label ?? null) : null}
          busy={busyLegId !== null}
          onPick={(key) => {
            if (key !== (openLeg.picked_key ?? null)) props.onPick(openLeg.id, key);
            closeComparison();
          }}
          onClose={closeComparison}
        />
      ) : null}
      {comparing?.id === HOTEL && sides.trackHotels && !instead ? (
        <HotelPicker
          hotels={hotels}
          city={trip.hotel_prefs?.city ?? null}
          nights={nights}
          stay={stay}
          pickedKey={pickedHotel?.key ?? null}
          pickedName={pickedHotel?.name ?? null}
          busy={busy.hotel}
          onPick={(next) => {
            const pick = next?.stable_key ? { key: next.stable_key, name: next.name } : null;
            if ((pick?.key ?? null) !== (pickedHotel?.key ?? null)) props.onPickHotel(pick);
            closeComparison();
          }}
          onClose={closeComparison}
        />
      ) : null}

      {/* One modal for them all: going from the menu to another never closes it. */}
      <Sheet title={sheet ? SHEET_TITLES[sheet.name] : ''} open={sheet?.open === true} onClose={closeSheet}>
        {sheet?.name === 'more' ? menu.map((entry) => <MenuItem key={entry.label} {...entry} />) : null}
        {sheet?.name === 'alert' ? (
          <AlertSheet
            trip={trip}
            now={watched === null ? noPriceNote(tracking) : `Currently ${quote(watched, cents[watchedSide(trip.alert)])}`}
            covers={
              ALERT_COVERS[alertDraft(trip).type]
            }
            onSave={props.onSaveAlert}
            onClose={closeSheet}
          />
        ) : null}
        {sheet?.name === 'bill' ? (
          <BillSheet
            about={[trip.name, people, sides.trackFlights && cabinName(trip.flight_prefs?.cabin)]
              .filter(Boolean)
              .join(' · ')}
            lines={billLines}
            paid={paid}
            paidNote={paymentsNote(trip, props.allBought)}
            total={old ? null : prices.total}
            cents={cents.total || cents.flight || cents.hotel}
            follows={alertFollows(trip.alert, held, tracking)}
            extras={extras}
            estimate={estimate}
          />
        ) : null}
        {sheet?.name === 'history' ? (
          <HistorySheet
            covers={covers}
            points={points}
            now={old || tracking !== 'on' ? null : prices.total}
            typical={typical}
            target={props.target}
          />
        ) : null}
        {sheet?.name === 'schedule' ? (
          <>
            <Note>{`${trip.name} · ${dates}`}</Note>
            <Pair
              size={16}
              label="Last checked"
              value={trip.last_refreshed ? formatDateTime(trip.last_refreshed) : 'Not yet'}
            />
            <Rule />
            <Note>
              {TRACKING_STOPPED[tracking] ?? 'We check every morning.'}
            </Note>
            {tracking === 'over' ? null : (
              <Save
                testID="refresh-prices"
                label={busy.refresh ? 'Checking…' : 'Refresh prices'}
                disabled={busy.refresh}
                onPress={props.onRefresh}
              />
            )}
          </>
        ) : null}
        {sheet?.name === 'rename' ? (
          <RenameSheet name={trip.name} saving={actions.rename.isPending} onSave={(name) => actions.rename.mutate(name)} />
        ) : null}
        {sheet?.name === 'delete' ? (
          <>
            <Note>{`This permanently deletes ${trip.name} and all its price history.`}</Note>
            <Save
              danger
              testID="delete-trip"
              label="Delete trip"
              disabled={actions.remove.isPending}
              onPress={() => actions.remove.mutate()}
            />
            <MenuItem label="Cancel" onPress={closeSheet} />
          </>
        ) : null}
      </Sheet>

      <PurchaseSheet
        trip={trip}
        request={props.purchase}
        forSale={props.forSale}
        deadlines={props.deadlines}
        onReload={props.onReload}
        onSay={setSaid}
        onClose={closePurchase}
      />
    </View>
  );
}

function When({ icon: Icon, children }: { icon: LucideIcon; children: string }): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { by } = useBoardLayout();
  return (
    <View style={[styles.inline, { gap: 7 }]}>
      <Icon size={17} color={c.muted} />
      <T size={by(15, 17, 17, 17)} c="muted" style={styles.shrink}>
        {children}
      </T>
    </View>
  );
}

function Notice({
  children,
  action,
}: {
  children: React.ReactNode;
  action?: { label: string; disabled: boolean; onPress: () => void };
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <View accessibilityLiveRegion="polite" style={[styles.notice, { backgroundColor: c.signTint }]}>
      {typeof children === 'string' ? (
        <T size={15} line={1.4} style={styles.shrink}>
          {children}
        </T>
      ) : (
        children
      )}
      {action ? (
        <Pressable
          testID="notice-action"
          accessibilityRole="button"
          accessibilityState={{ disabled: action.disabled }}
          disabled={action.disabled}
          onPress={action.onPress}
          style={styles.noticeButton}
        >
          <T size={15} weight={700} style={styles.underline}>
            {action.label}
          </T>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  flex: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  inline: { flexDirection: 'row', alignItems: 'center' },
  underline: { textDecorationLine: 'underline' },
  shell: { width: '100%', maxWidth: PAGE_MAX_WIDTH, alignSelf: 'center' },
  title: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  titleText: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  when: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 4, marginTop: 2 },
  schedule: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 10,
    flexShrink: 1,
  },
  more: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 22 },
  columns: { flexDirection: 'row', alignItems: 'flex-start' },
  notices: { gap: 8, marginBottom: 16 },
  toPinpoints: { alignItems: 'flex-start', marginTop: 8 },
  notice: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  noticeButton: { minHeight: 44, justifyContent: 'center' },
  saidRow: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center', paddingHorizontal: 16 },
  said: { maxWidth: 520, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 11 },
  foot: { alignItems: 'center', borderTopWidth: 1 },
});
