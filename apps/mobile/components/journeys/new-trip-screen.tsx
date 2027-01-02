import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { AirlineField } from '@/components/aurora/airline-field';
import { AirportField } from '@/components/aurora/airport-field';
import { DateField } from '@/components/aurora/date-field';
import { FormField } from '@/components/aurora/form-field';
import { SegmentedControl } from '@/components/aurora/segmented-control';
import { SelectField } from '@/components/aurora/select-field';
import { Action, Hint, TextLink, useSpoken } from '@/components/compare/parts';
import { placeFor } from '@/components/compare/place';
import { CABINS, numbers, Row, StartBox } from '@/components/compare/search-sheet';
import { COMPARISON_KEY, problemText } from '@/components/compare/use-comparison';
import { MODAL_CLOSE_MS } from '@/components/trip-detail/focus';
import { Note, Sheet } from '@/components/trip-detail/sheets';
import { T } from '@/components/trip-detail/text';
import { useBoardLayout } from '@/components/trip-detail/use-board-layout';
import { useFeatures } from '@/components/use-features';
import { withTypedAirline } from '@/lib/airlines';
import type { TripDraft } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { useApiClient } from '@/lib/api/provider';
import { makeIdempotencyKey } from '@/lib/aurora';
import { useAuth } from '@/lib/auth';
import { addDays, HORIZON_DAYS, MAX_NIGHTS, MIN_NIGHTS, readDraft } from '@/lib/compare';
import { FARE_SETTINGS } from '@/lib/fare-settings';
import { BedDouble, ChevronDown, ChevronUp, Plane, Plus, Users } from '@/lib/icons';
import {
  addFlight,
  asksStay,
  editFlight,
  editTrip,
  emptyTrip,
  fareSummary,
  formOf,
  isStarted,
  MAX_FLIGHTS,
  moveDeparture,
  type NewTrip,
  recap,
  removeFlight,
  switchKind,
  TRIP_KINDS,
  tripName,
  tripPayload,
  tripProblem,
  windowSearch,
} from '@/lib/new-trip';
import { logClientEvent } from '@/lib/telemetry';
import { useTheme } from '@/lib/theme';
import { PINPOINTS_URL } from '@/lib/pinpoints';
import { todayIso } from '@/lib/trip-form';
import { type Arrival, inTheWay } from '@/lib/trip-form-store';
import { formStore, wayBackStore } from './form-store';
import { DarkCard, Kicker, Line, Lines, Notice, Page, PageTitle, Toggle, useSideBySide } from './parts';
import { PinpointsEnded } from './pinpoints-trip';
import { say } from './toast';

const PARTY = numbers(1, 9);
const NIGHTS = numbers(MIN_NIGHTS, MAX_NIGHTS);
const ANY_STARS = 'any';
const STARS = [
  { value: ANY_STARS, label: 'Any stars' },
  { value: '3', label: '3★ or higher' },
  { value: '4', label: '4★ or higher' },
  { value: '5', label: '5★' },
];
const STOPS = [
  { value: 'any', label: 'Any stops' },
  { value: '1-stop', label: 'Up to 1 stop' },
  { value: 'nonstop', label: 'Nonstop' },
];
const DATES = [
  { value: 'exact' as const, label: 'Exact dates', testID: 'dates-exact' },
  { value: 'window' as const, label: 'Flexible window', testID: 'dates-window' },
];

/** How the form was asked for: a new one, the form left on this phone, or the draft being reviewed. */
export type FormMode = 'new' | 'continue' | 'draft';

/** What the screen opened with. */
interface Opened {
  form: NewTrip;
  draft: TripDraft | null;
  /** The review this form was for, when that has ended: checked again, it keeps its picks. */
  ended?: string | null;
  /** It began as a Pinpoints route, whose half hour is running. */
  arrival?: Arrival | null;
}

type Start =
  | { kind: 'loading' }
  | { kind: 'failed'; why: string }
  | { kind: 'over'; arrival: Arrival }
  /** There is a trip left unfinished: continue it, or start another. */
  | { kind: 'ask'; draft: TripDraft | null; form: NewTrip | null }
  | ({ kind: 'open' } & Opened);

const over = (error: unknown) => error instanceof ApiError && [404, 410].includes(error.status);
const why = (error: unknown) => (error instanceof Error ? error.message : 'Unknown error');

/**
 * The form of a trip. It is kept on this phone as it is filled in, so leaving, closing the app
 * or a failed check loses nothing. Web twin: apps/web/src/components/journeys/new-trip-page.tsx.
 */
export function NewTripScreen({ mode }: { mode: FormMode }): React.JSX.Element {
  const api = useApiClient();
  const { user } = useAuth();
  const [start, setStart] = React.useState<Start>({ kind: 'loading' });
  const [attempt, setAttempt] = React.useState(0);
  const userId = user?.id;

  React.useEffect(() => {
    if (!userId) return;
    let stopped = false;
    const settle = (next: Start) => !stopped && setStart(next);
    void (async () => {
      const today = todayIso();
      let kept = await formStore.savedForm(userId, today);
      if (kept?.arrival && Date.now() >= kept.arrival.until) {
        await formStore.saveForm(userId, null);
        if (mode === 'continue') {
          settle({ kind: 'over', arrival: kept.arrival });
          return;
        }
        kept = null;
      }
      try {
        const draft = await api.drafts.current();
        if (mode === 'new' && (inTheWay(kept) || draft)) {
          settle({ kind: 'ask', draft, form: inTheWay(kept) ? kept.form : null });
          return;
        }
        const edits = kept !== null && kept.draftId === (draft?.trip_id ?? null);
        if (!draft || (kept && !edits && mode === 'continue')) {
          settle({ kind: 'open', form: kept?.form ?? emptyTrip(today), draft: null, ended: kept?.draftId, arrival: kept?.arrival });
          return;
        }
        const { trip } = await api.getTrip(draft.trip_id);
        settle({ kind: 'open', form: kept && edits ? kept.form : formOf(trip, today, placeFor, draft.name), draft });
      } catch (error) {
        // A form kept here doesn't need the server to be filled in.
        if (kept && mode === 'continue' && !kept.draftId)
          settle({ kind: 'open', form: kept.form, draft: null, arrival: kept.arrival });
        else settle({ kind: 'failed', why: problemText(error) });
      }
    })();
    return () => {
      stopped = true;
    };
  }, [api, userId, mode, attempt]);

  const again = () => {
    setStart({ kind: 'loading' });
    setAttempt(attempt + 1);
  };

  if (start.kind === 'open' && userId) return <Builder userId={userId} opened={start} />;
  if (start.kind === 'over') return <Over arrival={start.arrival} />;
  return (
    <Page testID="new-trip">
      <PageTitle>New trip</PageTitle>
      <View style={styles.under}>
        {start.kind === 'failed' ? (
          <Notice action={{ label: 'Try again', testID: 'retry-load', onPress: again }}>
            {start.why}
          </Notice>
        ) : (
          <Hint size={15}>Loading your trip…</Hint>
        )}
      </View>
      {start.kind === 'ask' && userId ? (
        <ContinueAsk
          draft={start.draft}
          form={start.form}
          onNew={() => setStart({ kind: 'open', form: emptyTrip(todayIso()), draft: null })}
        />
      ) : null}
    </Page>
  );
}

/** The half hour of a Pinpoints route is over, or its trip was confirmed already. */
function Over({ arrival }: { arrival: Arrival }): React.JSX.Element {
  const router = useRouter();
  return (
    <Page testID="new-trip">
      <PinpointsEnded ended={{ ended: true, back: arrival.back || PINPOINTS_URL }} signedIn onward={() => router.dismissTo('/')} />
    </Page>
  );
}

/** The server says that a Pinpoints route can't be used any more. */
const isSpent = (error: unknown) =>
  error instanceof ApiError && (error.status === 410 || Boolean(error.type?.endsWith('draft-confirmation-used')));

/** "Continue your draft?" One trip is filled in or reviewed at a time. */
function ContinueAsk({
  draft,
  form,
  onNew,
}: {
  draft: TripDraft | null;
  form: NewTrip | null;
  onNew: () => void;
}): React.JSX.Element {
  const api = useApiClient();
  const router = useRouter();
  const [open, setOpen] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [wrong, setWrong] = React.useState<string | null>(null);
  useSpoken(wrong);
  const name = form ? tripName(form, placeFor) : draft?.name;
  // iOS drops a screen shown while the sheet is still fading.
  const then = (run: () => void) => {
    setOpen(false);
    setTimeout(run, MODAL_CLOSE_MS);
  };
  const fresh = async () => {
    setBusy(true);
    setWrong(null);
    try {
      if (draft) await api.drafts.discard(draft.trip_id);
    } catch (error) {
      // Gone already, or tracked elsewhere: either way there is nothing left to discard.
      if (!over(error)) {
        setWrong(problemText(error));
        setBusy(false);
        return;
      }
    }
    await formStore.forget();
    then(onNew);
  };
  return (
    <Sheet title="Continue your draft?" open={open} onClose={() => then(() => router.dismissTo('/'))}>
      <Note>You have a trip that isn’t tracked yet. Starting a new one discards it.</Note>
      {wrong ? <Wrong>{wrong}</Wrong> : null}
      <View style={styles.buttons}>
        <Action
          testID="continue-draft"
          label={`Continue ${name || 'your draft'}`}
          onPress={() => then(() => router.replace(form ? '/trip/new?continue=1' : '/trip/review'))}
        />
        <Action quiet testID="start-over" label="Start a new trip" disabled={busy} onPress={() => void fresh()} />
      </View>
    </Sheet>
  );
}

function Wrong({ children }: { children: string }): React.JSX.Element {
  return (
    <T size={15} weight={700} c="stop" accessibilityLiveRegion="polite" style={styles.wrong}>
      {children}
    </T>
  );
}

type Asked = { name: 'leave' } | { name: 'failed'; why: string };

function Builder({ userId, opened }: { userId: string; opened: Opened }): React.JSX.Element {
  const api = useApiClient();
  const router = useRouter();
  const queryClient = useQueryClient();
  const c = useTheme().tokens.color;
  const { compareWeeks, multiCityTrips } = useFeatures();
  const { shape } = useBoardLayout();
  const beside = useSideBySide();
  const phone = shape === 'phone';
  const today = todayIso();
  const latest = addDays(today, HORIZON_DAYS);
  const [form, setForm] = React.useState(opened.form);
  const { draft, ended = null, arrival = null } = opened;
  const [spent, setSpent] = React.useState(false);
  /** One press of See prices, its retries included. Another form is another one. */
  const confirmation = React.useRef<{ of: NewTrip; key: string } | null>(null);
  const [airline, setAirline] = React.useState('');
  const [more, setMore] = React.useState(false);
  const [shown, setShown] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  // What it says outlives its closing, so the words stay while it fades.
  const [sheet, setSheet] = React.useState<{ asked: Asked; open: boolean } | null>(null);
  useSpoken(shown);

  const keep = (next: NewTrip) => {
    setForm(next);
    setShown(null);
    void formStore.saveForm(userId, arrival || isStarted(next) ? { form: next, draftId: draft?.trip_id ?? ended, arrival } : null);
  };
  const set = (change: Partial<NewTrip>) => keep(editTrip(form, change, placeFor));
  const window = form.kind === 'round_trip' && form.flexible && compareWeeks;
  // With the finder switched off, a window kept from before is exact dates again.
  const trip: NewTrip = {
    ...form,
    flexible: window,
    // An airline typed but not yet added counts, as on the older form.
    airlines: withTypedAirline(form.airlines, airline),
  };
  const problem = tripProblem(trip, today);
  const card = recap(trip, problem, placeFor);
  const multi = form.kind === 'multi_city';
  const hotelOnly = form.kind === 'hotel';
  const hotel = hotelOnly || form.hotel;
  const kinds = TRIP_KINDS.filter(([kind]) => kind !== 'multi_city' || multiCityTrips || multi).map(
    ([value, label]) => ({ value, label, testID: `kind-${value}` }),
  );

  const close = (run?: () => void) => {
    setSheet((was) => was && { ...was, open: false });
    if (run) setTimeout(run, MODAL_CLOSE_MS);
  };
  /** What this form becomes leads back to Pinpoints, if it began there. */
  const leadBack = (id: string) =>
    arrival ? wayBackStore.keep(id, arrival.back || PINPOINTS_URL) : wayBackStore.pass(draft?.trip_id ?? ended, id);
  const submit = async () => {
    if (sending || window) return;
    if (problem) {
      setShown(problem);
      return;
    }
    setSending(true);
    try {
      const payload = tripPayload(trip, placeFor);
      let saved = false;
      if (draft) {
        try {
          await api.drafts.update(draft.trip_id, payload);
          saved = true;
        } catch (error) {
          // It ended while it was being edited. What is on screen is enough to start again.
          if (!over(error)) throw error;
        }
      }
      if (!saved) {
        if (confirmation.current?.of !== form)
          confirmation.current = { of: form, key: makeIdempotencyKey() };
        const made = await api.drafts.create(
          arrival
            ? { ...payload, source: arrival.source, expires_at: new Date(arrival.until).toISOString() }
            : { ...payload, source: 'vpt', continues: draft?.trip_id ?? ended },
          confirmation.current.key,
        );
        await leadBack(made.trip_id);
      }
      await formStore.saveForm(userId, null);
      router.dismissTo('/trip/review');
    } catch (error) {
      setSending(false);
      if (arrival && isSpent(error)) {
        await formStore.saveForm(userId, null);
        setSpent(true);
        return;
      }
      if (error instanceof ApiError && error.status < 500) confirmation.current = null;
      setSheet({ asked: { name: 'failed', why: problemText(error) }, open: true });
      logClientEvent('draft.save.failed', {
        message: why(error),
        level: 'warn',
        context: { status: error instanceof ApiError ? error.status : undefined },
      });
    }
  };
  const discard = async () => {
    await formStore.saveForm(userId, null);
    if (draft)
      await api.drafts.discard(draft.trip_id).catch((error: unknown) => {
        if (!over(error)) say(problemText(error));
      });
    router.dismissTo('/');
  };

  const day = (label: string, value: string, onChange: (value: string) => void, testID: string, min = today) => (
    <DateField label={label} value={value} onChange={onChange} minDate={min} maxDate={latest} testID={testID} />
  );
  const party = (label: string, key: 'adults' | 'rooms') => (
    <SelectField
      label={label}
      value={form[key]}
      options={PARTY}
      onChange={(value) => set({ [key]: value })}
      testID={`trip-${key}`}
    />
  );
  const airport = (label: string, value: string, onChange: (code: string) => void, testID: string) => (
    <AirportField
      label={label}
      value={value}
      onChangeText={(text) => onChange(text.trim().length === 3 ? text.trim().toUpperCase() : text)}
      placeholder="City or airport"
      testID={testID}
    />
  );
  /** Each list of airports opens over what is under it. */
  const pair = (from: React.ReactNode, to: React.ReactNode) =>
    phone ? (
      <>
        <View style={styles.first}>{from}</View>
        <View style={styles.second}>{to}</View>
      </>
    ) : (
      <View style={[styles.first, styles.across]}>
        <View style={styles.half}>{from}</View>
        <View style={styles.half}>{to}</View>
      </View>
    );

  const route = multi ? (
    <>
      {form.flights.map((flight, index) => (
        <View
          // Flights have no identity but their place.
          key={index}
          style={[styles.leg, { borderBottomColor: c.soft, zIndex: MAX_FLIGHTS - index }]}
        >
          <View style={styles.legHead}>
            <T size={16.8} weight={800} accessibilityRole="header">
              {`Flight ${index + 1}`}
            </T>
            {form.flights.length > 2 ? (
              <TextLink
                label="Remove"
                spoken={`Remove flight ${index + 1}`}
                testID={`remove-flight-${index + 1}`}
                size={16}
                onPress={() => keep(removeFlight(form, index, placeFor))}
              />
            ) : null}
          </View>
          {pair(
            airport(
              'From',
              flight.origin,
              (origin) => keep(editFlight(form, index, { origin }, placeFor)),
              `flight-${index + 1}-from`,
            ),
            airport(
              'To',
              flight.destination,
              (destination) => keep(editFlight(form, index, { destination }, placeFor)),
              `flight-${index + 1}-to`,
            ),
          )}
          {day(
            'Departure',
            flight.date,
            (date) => keep(editFlight(form, index, { date }, placeFor)),
            `flight-${index + 1}-date`,
            form.flights[index - 1]?.date || today,
          )}
        </View>
      ))}
      {form.flights.length < MAX_FLIGHTS ? (
        <TextLink
          label="Add another flight"
          testID="add-flight"
          size={16}
          before={Plus}
          onPress={() => keep(addFlight(form))}
        />
      ) : null}
    </>
  ) : (
    <>
      {hotelOnly ? (
        <View style={styles.first}>
          {airport('Stay in', form.destination, (destination) => set({ destination }), 'trip-destination')}
        </View>
      ) : (
        pair(
          airport('From', form.origin, (origin) => set({ origin }), 'trip-origin'),
          airport('To', form.destination, (destination) => set({ destination }), 'trip-destination'),
        )
      )}
      {form.kind === 'round_trip' && compareWeeks ? (
        <View style={styles.switch}>
          <SegmentedControl
            options={DATES}
            value={window ? 'window' : 'exact'}
            onChange={(dates) => set({ flexible: dates === 'window' })}
            accessibilityLabel="Dates"
          />
        </View>
      ) : null}
      {window ? (
        <Row>
          {day('First departure', form.first, (first) => set({ first }), 'trip-first')}
          {day('Last departure', form.last, (last) => set({ last }), 'trip-last', form.first || today)}
        </Row>
      ) : (
        <Row>
          {day(
            hotelOnly ? 'Check-in' : 'Depart',
            form.depart,
            (depart) => keep(moveDeparture(form, depart, placeFor)),
            'trip-depart',
          )}
          {form.kind === 'one_way'
            ? null
            : day(hotelOnly ? 'Check-out' : 'Return', form.back, (back) => set({ back }), 'trip-return', form.depart || today)}
        </Row>
      )}
    </>
  );

  const stars =
    form.stars !== null && form.stars < 3
      ? [...STARS, { value: String(form.stars), label: `${form.stars}★ or higher` }]
      : STARS;
  const More = more ? ChevronUp : ChevronDown;
  const see = (
    <Action testID="see-prices" label={sending ? 'Checking…' : 'See prices'} disabled={sending} onPress={() => void submit()} />
  );

  const fields = (
    <>
      <View style={styles.switch}>
        <SegmentedControl
          options={kinds}
          value={form.kind}
          onChange={(kind) => keep(switchKind(form, kind, placeFor))}
          accessibilityLabel="Kind of trip"
        />
      </View>
      {compareWeeks && form.flexible && (multi || form.kind === 'one_way') ? (
        <View style={styles.switch}>
          <Hint>Flexible dates are available for round trips. Your window is saved.</Hint>
        </View>
      ) : null}
      {route}
      <Row>
        {party('Adults', 'adults')}
        {window ? (
          <SelectField
            label="Nights away"
            value={form.nights}
            options={NIGHTS}
            onChange={(nights) => set({ nights })}
            testID="trip-nights"
          />
        ) : hotel ? (
          party('Rooms', 'rooms')
        ) : null}
      </Row>
      {hotelOnly ? null : (
        <Toggle
          label="Include a hotel"
          hint={multi ? 'One stay at your first destination' : 'Price the whole stay with taxes'}
          value={form.hotel}
          onChange={(on) => set({ hotel: on })}
          testID="include-hotel"
        />
      )}
      {hotel ? (
        <View style={styles.stay}>
          <Row>
            <FormField
              label="Hotel city"
              value={form.city}
              onChangeText={(city) => set({ city })}
              autoCapitalize="words"
              maxLength={200}
              testID="trip-city"
            />
            <SelectField
              label="Hotel stars"
              value={form.stars === null ? ANY_STARS : String(form.stars)}
              options={stars}
              onChange={(value) => set({ stars: value === ANY_STARS ? null : Number(value) })}
              testID="trip-stars"
            />
          </Row>
          {window ? party('Rooms', 'rooms') : null}
          {asksStay(trip) ? (
            <>
              <Row>
                {day('Check-in', form.checkIn, (checkIn) => set({ checkIn }), 'trip-check-in')}
                {day('Check-out', form.checkOut, (checkOut) => set({ checkOut }), 'trip-check-out', form.checkIn || today)}
              </Row>
              <View style={styles.switch}>
                <Hint>Landing the next day? Check in then, so you don’t pay for an extra night.</Hint>
              </View>
            </>
          ) : null}
        </View>
      ) : null}
      {hotelOnly ? null : (
        <View style={[styles.prefs, { borderColor: c.soft }]}>
          <Pressable
            testID="flight-preferences"
            accessibilityRole="button"
            accessibilityLabel={`Flight preferences, ${fareSummary(trip)}`}
            accessibilityState={{ expanded: more }}
            onPress={() => setMore(!more)}
            style={styles.more}
          >
            <View style={styles.grow}>
              <T size={16.3} weight={700}>
                Flight preferences
              </T>
              <Hint>{fareSummary(trip)}</Hint>
            </View>
            <More size={19} color={c.ink} />
          </Pressable>
          {more ? (
            <View>
              <Row>
                <SelectField
                  label="Cabin"
                  value={form.cabin}
                  options={CABINS}
                  onChange={(cabin) => set({ cabin })}
                  testID="trip-cabin"
                />
                <SelectField
                  label="Stops"
                  value={form.stops}
                  options={STOPS}
                  onChange={(stops) => set({ stops })}
                  testID="trip-stops"
                />
              </Row>
              <AirlineField
                value={form.airlines}
                text={airline}
                onChange={(airlines, text) => {
                  setAirline(text);
                  set({ airlines });
                }}
                testID="trip-airlines"
              />
              <Toggle
                label={FARE_SETTINGS.basic.title}
                hint="Seat selection may cost extra"
                value={form.basicFares}
                onChange={(basicFares) => set({ basicFares })}
              />
              <Toggle
                label={FARE_SETTINGS.agencies.title}
                hint="Seller terms can vary"
                value={form.agencyFares}
                onChange={(agencyFares) => set({ agencyFares })}
              />
            </View>
          ) : null}
        </View>
      )}
      {shown && !phone ? <Wrong>{shown}</Wrong> : null}
    </>
  );

  const aside = (
    <>
      <DarkCard testID="trip-recap">
        <Kicker>{window ? 'Best Week Finder' : 'Your itinerary'}</Kicker>
        <T size={phone ? 25 : 30} weight={800} line={1.15} tracking={-0.03} c="boardInk" style={styles.recapTitle}>
          {card.title}
        </T>
        <T size={15.2} line={1.45} c="boardMuted">
          {card.when}
        </T>
        <Lines>
          <Line icon={Users} label="Travelers" value={card.party} />
          {card.flights ? <Line icon={Plane} label="Flights" value={card.flights} /> : null}
          {card.stay ? <Line icon={BedDouble} label="Hotel" value={card.stay} /> : null}
        </Lines>
        {card.checkIn ? (
          <T size={15.2} line={1.45} c="boardMuted">
            {card.checkIn}
          </T>
        ) : null}
        {window || phone ? null : <View style={styles.see}>{see}</View>}
      </DarkCard>
      {window ? null : (
        <View style={styles.note}>
          <Hint>Review prices before tracking. No booking is made.</Hint>
        </View>
      )}
    </>
  );
  const finder = window ? (
    <View style={styles.finder}>
      <StartBox
        wanted={problem ? { problem } : readDraft(windowSearch(trip), null, today)}
        runLabel="Compare dates"
        onStarted={(comparison) => {
          void leadBack(comparison.id);
          void formStore.saveForm(userId, null);
          queryClient.setQueryData([...COMPARISON_KEY, 'newest'], comparison);
          router.replace('/trip/compare');
        }}
      />
      <View style={styles.note}>
        <Hint>Only verified dates can be tracked.</Hint>
      </View>
    </View>
  ) : null;

  const asked = sheet?.asked;
  if (spent && arrival) return <Over arrival={arrival} />;
  return (
    <Page
      testID="new-trip"
      foot={
        phone && !window ? (
          <>
            {shown ? <Wrong>{shown}</Wrong> : null}
            {see}
          </>
        ) : null
      }
    >
      <PageTitle
        right={
          <TextLink
            label="Cancel"
            testID="leave-form"
            size={16}
            onPress={() =>
              arrival || isStarted(form) ? setSheet({ asked: { name: 'leave' }, open: true }) : router.dismissTo('/')
            }
          />
        }
      >
        {draft ? 'Edit trip' : 'New trip'}
      </PageTitle>
      <View style={[styles.under, beside ? styles.columns : null]}>
        <View style={beside ? styles.main : null}>
          {fields}
          {beside ? finder : null}
        </View>
        <View style={beside ? styles.side : styles.below}>{aside}</View>
        {beside ? null : finder}
      </View>

      <Sheet
        title={asked?.name === 'failed' ? 'Prices unavailable' : 'Leave this trip?'}
        open={sheet?.open === true}
        onClose={() => close()}
      >
        {asked?.name === 'leave' ? (
          <>
            <Note>Your draft stays on this phone until you discard it.</Note>
            <View style={styles.buttons}>
              <Action
                testID="save-and-leave"
                label="Save draft and leave"
                onPress={() => close(() => router.dismissTo('/'))}
              />
              <Action quiet testID="discard-draft" label="Discard draft" onPress={() => close(() => void discard())} />
              <Action quiet testID="keep-editing" label="Keep editing" onPress={() => close()} />
            </View>
          </>
        ) : null}
        {asked?.name === 'failed' ? (
          <>
            <Wrong>{asked.why}</Wrong>
            <Note>Your trip is saved as a draft.</Note>
            <View style={styles.buttons}>
              <Action testID="retry-prices" label="Try again" onPress={() => close(() => void submit())} />
              <Action quiet label="Edit trip" onPress={() => close()} />
            </View>
          </>
        ) : null}
      </Sheet>
    </Page>
  );
}

const styles = StyleSheet.create({
  under: { marginTop: 14 },
  buttons: { gap: 10 },
  wrong: { marginBottom: 12 },
  first: { zIndex: 2 },
  second: { zIndex: 1 },
  across: { flexDirection: 'row', gap: 9 },
  half: { flex: 1, minWidth: 0 },
  grow: { flex: 1 },
  switch: { marginBottom: 14 },
  leg: { marginBottom: 14, borderBottomWidth: 1 },
  legHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  stay: { paddingTop: 4 },
  prefs: { marginTop: 8, marginBottom: 12, borderTopWidth: 1, borderBottomWidth: 1 },
  more: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingVertical: 8 },
  recapTitle: { marginTop: 8, marginBottom: 4 },
  see: { marginTop: 14 },
  note: { marginTop: 10 },
  finder: { marginTop: 16 },
  columns: { flexDirection: 'row', alignItems: 'flex-start', columnGap: 56 },
  main: { flex: 1.55, minWidth: 0 },
  side: { flex: 1, minWidth: 0 },
  below: { marginTop: 14 },
});
