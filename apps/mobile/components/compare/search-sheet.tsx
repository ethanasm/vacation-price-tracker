import React from 'react';
import { Pressable, StyleSheet, Switch, useWindowDimensions, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { AirportField } from '@/components/aurora/airport-field';
import { DateField } from '@/components/aurora/date-field';
import { FormField } from '@/components/aurora/form-field';
import { SegmentedControl } from '@/components/aurora/segmented-control';
import { SelectField } from '@/components/aurora/select-field';
import { T } from '@/components/trip-detail/text';
import type { Comparison, ComparisonSearch, NearbyStart } from '@/lib/api/client';
import { useApiClient } from '@/lib/api/provider';
import {
  addDays,
  allowanceText,
  costText,
  draftOf,
  emptyDraft,
  HORIZON_DAYS,
  type HotelChoice,
  keepsText,
  keptFrom,
  MAX_NIGHTS,
  MIN_NIGHTS,
  moveRoute,
  onlyAirlines,
  partyText,
  prefsText,
  readDraft,
  type SearchDraft,
  switchDates,
  trackedText,
  windowProblem,
} from '@/lib/compare';
import { FARE_SETTINGS } from '@/lib/fare-settings';
import { ChevronDown, ChevronUp } from '@/lib/icons';
import { useTheme } from '@/lib/theme';
import { todayIso } from '@/lib/trip-form';
import { daySpan } from '@/lib/trip-board';
import { Action, Hint, TextLink, useSpoken } from './parts';
import { placeFor } from './place';
import { problemText } from './use-comparison';

const COST_DELAY_MS = 250;

type Wanted = { search: ComparisonSearch } | { problem: string };

/** The box that says what starting would use, and the button that starts it. */
export function StartBox({
  wanted,
  runLabel,
  onStarted,
}: {
  wanted: Wanted;
  runLabel: string;
  onStarted: (comparison: Comparison) => void;
}): React.JSX.Element {
  const api = useApiClient();
  const c = useTheme().tokens.color;
  const key = 'search' in wanted ? JSON.stringify(wanted.search) : null;
  const [settled, setSettled] = React.useState<string | null>(null);
  React.useEffect(() => {
    const timer = setTimeout(() => setSettled(key), COST_DELAY_MS);
    return () => clearTimeout(timer);
  }, [key]);
  const query = useQuery({
    queryKey: ['comparison-cost', settled],
    queryFn: () => api.comparisons.cost(JSON.parse(settled ?? '') as ComparisonSearch),
    enabled: settled !== null,
    retry: false,
    // What is left changes with every comparison, so an old answer is never shown.
    gcTime: 0,
  });
  const current = key !== null && settled === key;
  const cost = current ? (query.data ?? null) : null;
  const failed = current && query.isError && !query.isFetching ? problemText(query.error) : null;
  const [starting, setStarting] = React.useState(false);
  const [refused, setRefused] = React.useState<string | null>(null);
  const problem = 'problem' in wanted ? wanted.problem : null;
  const wrong = problem ?? failed ?? cost?.blocked ?? null;
  const allowance = allowanceText(cost?.comparisons);

  useSpoken(wrong ?? (cost ? [costText(cost), allowance].filter(Boolean).join('. ') : null));
  useSpoken(refused);

  const start = async () => {
    if (!('search' in wanted) || !cost || cost.blocked || starting) return;
    setStarting(true);
    setRefused(null);
    try {
      // What was said to be free is opened, never started: it may have stopped being free meanwhile.
      onStarted(await (cost.repeat ? api.comparisons.get(cost.repeat) : api.comparisons.start(wanted.search)));
    } catch (error) {
      setRefused(problemText(error));
      setStarting(false);
      if (cost.repeat) void query.refetch();
    }
  };
  return (
    <View>
      <View testID="compare-cost" accessibilityLiveRegion="polite" style={[styles.info, { backgroundColor: c.surfaceAlt }]}>
        <T size={16} weight={700} c={wrong ? 'hold' : 'ink'}>
          {wrong ?? (cost ? costText(cost) : 'Checking what this uses…')}
        </T>
        {!problem && wrong ? (
          <TextLink label={failed ? 'Try again' : 'Check again'} testID="retry-cost" onPress={() => void query.refetch()} />
        ) : null}
        {!problem && allowance ? <Hint>{allowance}</Hint> : null}
      </View>
      {refused ? (
        <T size={15} weight={700} c="stop" accessibilityLiveRegion="polite" style={styles.refused}>
          {refused}
        </T>
      ) : null}
      <View style={styles.start}>
        <Action
          testID="start-comparison"
          label={starting ? 'Starting…' : cost?.repeat ? 'View recent results' : runLabel}
          disabled={!cost || wrong !== null || starting}
          onPress={() => void start()}
        />
      </View>
    </View>
  );
}

/** Two fields side by side, under each other where the text is too large for that. */
export function Row({ children }: { children: React.ReactNode }): React.JSX.Element {
  const basis = 130 * Math.max(1, useWindowDimensions().fontScale);
  return (
    <View style={styles.pair}>
      {React.Children.toArray(children).map((child, index) => (
        <View key={index} style={[styles.field, { flexBasis: basis }]}>
          {child}
        </View>
      ))}
    </View>
  );
}

export const numbers = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => ({ value: String(from + index), label: String(from + index) }));
const NIGHTS = numbers(MIN_NIGHTS, MAX_NIGHTS);
const PARTY = numbers(1, 9);
export const CABINS = [
  { value: 'economy', label: 'Economy' },
  { value: 'premium_economy', label: 'Premium economy' },
  { value: 'business', label: 'Business' },
  { value: 'first', label: 'First' },
];
const STOPS = [
  { value: 'any', label: 'Any stops' },
  { value: 'nonstop', label: 'Nonstop only' },
];
const DATES = [
  { value: 'exact' as const, label: 'Exact dates', testID: 'dates-exact' },
  { value: 'window' as const, label: 'Flexible window', testID: 'dates-window' },
];

/** The Best Week Finder's search. It says what starting would use before anything is spent. */
export function SearchForm({
  before: shown,
  onStarted,
}: {
  /** The search on the page, to start from. */
  before: ComparisonSearch | null;
  onStarted: (comparison: Comparison) => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const today = todayIso();
  // The page moves on to the new search while this form fades away.
  const [before] = React.useState(shown);
  const [draft, setDraft] = React.useState<SearchDraft>(() => (before ? draftOf(before, today) : emptyDraft(today)));
  const [more, setMore] = React.useState(false);
  const set = (change: Partial<SearchDraft>) => setDraft((now) => ({ ...now, ...change }));
  const move = (change: { origin?: string; destination?: string }) => setDraft((now) => moveRoute(now, change, placeFor));
  const kept = keptFrom(before, draft);
  const last = addDays(today, HORIZON_DAYS);
  const cabin = CABINS.find(({ value }) => value === draft.cabin)?.label ?? draft.cabin;
  const prefs = prefsText(cabin, draft.airlines);
  const More = more ? ChevronUp : ChevronDown;

  return (
    <View>
      {/* Each list of airports opens over what is under it. */}
      <View style={styles.from}>
        <AirportField
          label="From"
          value={draft.origin}
          onChangeText={(origin) => move({ origin })}
          placeholder="City or airport"
          testID="compare-origin"
        />
      </View>
      <View style={styles.to}>
        <AirportField
          label="To"
          value={draft.destination}
          onChangeText={(destination) => move({ destination })}
          placeholder="City or airport"
          testID="compare-destination"
        />
      </View>
      <View style={styles.switch}>
        <SegmentedControl
          options={DATES}
          value={draft.exact ? 'exact' : 'window'}
          onChange={(value) => setDraft((now) => switchDates(now, value === 'exact'))}
          accessibilityLabel="Dates"
        />
      </View>
      <Row>
        <DateField
          label={draft.exact ? 'Depart' : 'First departure'}
          value={draft.first}
          onChange={(first) => set({ first })}
          minDate={today}
          maxDate={last}
          testID="compare-first"
        />
        <DateField
          label={draft.exact ? 'Return' : 'Last departure'}
          value={draft.last}
          onChange={(day) => set({ last: day })}
          minDate={draft.first || today}
          maxDate={last}
          testID="compare-last"
        />
      </Row>
      <Row>
        {draft.exact ? null : (
          <SelectField
            label="Nights away"
            value={draft.nights}
            options={NIGHTS}
            onChange={(nights) => set({ nights })}
            testID="compare-nights"
          />
        )}
        <SelectField
          label="Adults"
          value={draft.adults}
          options={PARTY}
          onChange={(adults) => set({ adults })}
          testID="compare-adults"
        />
      </Row>
      <SelectField
        label="Hotel"
        value={draft.hotel}
        options={[
          ...(kept.hotel ? [{ value: 'named' as const, label: kept.hotel }] : []),
          { value: 'sample' as const, label: 'Sample up to 3 hotels' },
          { value: 'off' as const, label: 'Flights only' },
        ]}
        onChange={(hotel: HotelChoice) => set({ hotel })}
        testID="compare-hotel"
      />
      {draft.hotel === 'off' ? null : (
        <Row>
          {draft.hotel === 'sample' ? (
            <FormField
              label="Hotel city"
              value={draft.city}
              onChangeText={(city) => set({ city })}
              autoCapitalize="words"
              maxLength={100}
              testID="compare-city"
            />
          ) : null}
          <SelectField
            label="Rooms"
            value={draft.rooms}
            options={PARTY}
            onChange={(rooms) => set({ rooms })}
            testID="compare-rooms"
          />
        </Row>
      )}
      {draft.hotel === 'sample' && kept.stars !== null ? (
        <SelectField
          label="Hotel stars"
          value={draft.stars === null ? 'any' : 'kept'}
          options={[
            { value: 'kept', label: `${kept.stars}★ or higher` },
            { value: 'any', label: 'Any stars' },
          ]}
          onChange={(stars) => set({ stars: stars === 'kept' ? kept.stars : null })}
          testID="compare-stars"
        />
      ) : null}
      <Pressable
        testID="compare-preferences"
        accessibilityRole="button"
        accessibilityLabel={`Flight preferences, ${prefs}`}
        accessibilityState={{ expanded: more }}
        onPress={() => setMore(!more)}
        style={styles.more}
      >
        <T size={16} weight={700} c="blue" style={styles.shrink}>
          {`Flight preferences · ${prefs}`}
        </T>
        <More size={17} color={c.blue} />
      </Pressable>
      {more ? (
        <View style={styles.prefs}>
          {kept.airlines.length > 0 ? (
            <SelectField
              label="Airlines"
              value={draft.airlines.length > 0 ? 'kept' : 'any'}
              options={[
                { value: 'kept', label: onlyAirlines(kept.airlines) },
                { value: 'any', label: 'Any airline' },
              ]}
              onChange={(airlines) => set({ airlines: airlines === 'kept' ? kept.airlines : [] })}
              testID="compare-airlines"
            />
          ) : null}
          <Row>
            <SelectField label="Cabin" value={draft.cabin} options={CABINS} onChange={(value) => set({ cabin: value })} testID="compare-cabin" />
            <SelectField label="Stops" value={draft.stops} options={STOPS} onChange={(stops) => set({ stops })} testID="compare-stops" />
          </Row>
          <Fare title={FARE_SETTINGS.basic.title} on={draft.basicFares} onChange={(basicFares) => set({ basicFares })} />
          <Fare title={FARE_SETTINGS.agencies.title} on={draft.agencyFares} onChange={(agencyFares) => set({ agencyFares })} />
        </View>
      ) : null}
      <StartBox
        wanted={readDraft(draft, before, today)}
        runLabel={draft.exact ? 'Check these dates' : 'Compare dates'}
        onStarted={onStarted}
      />
    </View>
  );
}

function Fare({ title, on, onChange }: { title: string; on: boolean; onChange: (on: boolean) => void }): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <View style={styles.fare}>
      <T size={16} weight={600} style={styles.shrink}>
        {title}
      </T>
      <Switch
        accessibilityLabel={title}
        value={on}
        onValueChange={onChange}
        trackColor={{ false: c.soft, true: c.primary }}
        thumbColor={on ? c.onPrimary : c.ink}
        ios_backgroundColor={c.soft}
      />
    </View>
  );
}

/** "Compare nearby dates" on a trip: what stays, which days to look at, and what it uses. */
export function NearbyForm({
  start,
  last,
  onStarted,
}: {
  start: NearbyStart;
  /** The days looked at last time, to start from. */
  last: ComparisonSearch | null;
  onStarted: (comparison: Comparison) => void;
}): React.JSX.Element {
  const today = todayIso();
  const { search, tracked } = start;
  const [days, setDays] = React.useState({
    first: (last ?? search).first_day,
    last: (last ?? search).last_day,
  });
  const problem = windowProblem(days.first, days.last, search.nights, today);
  const wanted: Wanted = problem
    ? { problem }
    : { search: { ...search, first_day: days.first, last_day: days.last } };
  const facts = [daySpan(start.depart, start.back), trackedText(tracked, new Date()), partyText(search.adults)];
  const until = addDays(today, HORIZON_DAYS);
  return (
    <View>
      <T size={18.2} weight={700}>
        {`${placeFor(search.origin) ?? search.origin} → ${placeFor(search.destination) ?? search.destination}`}
      </T>
      <Hint>{facts.filter(Boolean).join(' · ')}</Hint>
      <T size={15.4} line={1.45} style={styles.keeps}>
        {keepsText(search)}
      </T>
      <Row>
        <DateField
          label="First departure"
          value={days.first}
          onChange={(first) => setDays({ ...days, first })}
          minDate={today}
          maxDate={until}
          testID="nearby-first"
        />
        <DateField
          label="Last departure"
          value={days.last}
          onChange={(day) => setDays({ ...days, last: day })}
          minDate={days.first > today ? days.first : today}
          maxDate={until}
          testID="nearby-last"
        />
      </Row>
      <StartBox wanted={wanted} runLabel="Compare dates" onStarted={onStarted} />
    </View>
  );
}

const styles = StyleSheet.create({
  info: { padding: 14, borderRadius: 10 },
  refused: { marginTop: 12 },
  start: { marginTop: 12 },
  from: { zIndex: 2 },
  to: { zIndex: 1 },
  switch: { marginBottom: 14 },
  pair: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 9 },
  field: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  more: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, marginBottom: 8 },
  prefs: { marginBottom: 12 },
  fare: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 48 },
  shrink: { flexShrink: 1 },
  keeps: { marginTop: 10, marginBottom: 16 },
});
