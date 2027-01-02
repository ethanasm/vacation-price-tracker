import React from 'react';
import { AccessibilityInfo, Platform, Pressable, StyleSheet, TextInput, View, type TextInputProps } from 'react-native';
import { ChevronDown } from '@/lib/icons';
import { CalendarSheet } from '@/components/aurora/calendar-sheet';
import type { HotelCancellation, TripDetail } from '@/lib/api/client';
import {
  channelWords,
  type CutoffDraft,
  type CutoffField,
  cutoffDays,
  formatMoment,
  listingHint,
  NO_CHANNEL,
  ownClock,
  readCutoff,
  zoneLabel,
} from '@/lib/cancellation';
import { findZones, type Half, needsHalf, readTime, shownTime, timeText } from '@/lib/cutoff-time';
import { useTheme } from '@/lib/theme';
import { formatDisplayDate } from '@/lib/trip-form';
import { Pair } from './itinerary';
import { T } from './text';
import { useNow } from './use-now';

const HALVES: readonly Half[] = ['AM', 'PM'];

/** Two fields beside each other, or one over the other once the text is too large for that. */
export function FieldPair({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <View style={styles.pair}>
      {React.Children.map(children, (child) => (
        <View style={styles.side}>{child}</View>
      ))}
    </View>
  );
}

function Labelled({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <View>
      <T size={15} weight={700} style={styles.label}>
        {label}
      </T>
      {children}
    </View>
  );
}

/** The outline every field shares: red when it is what stops the form. */
function useOutline(wrong: boolean) {
  const { tokens } = useTheme();
  const c = tokens.color;
  return {
    box: [styles.box, { borderColor: wrong ? c.stop : c.muted, backgroundColor: c.surface }],
    input: [styles.input, { color: c.ink, fontFamily: tokens.font[600] }],
    muted: c.muted,
  };
}

export function TextField({
  label,
  wrong,
  ...input
}: TextInputProps & { label: string; wrong: boolean }): React.JSX.Element {
  const look = useOutline(wrong);
  return (
    <Labelled label={label}>
      <View style={look.box}>
        <TextInput accessibilityLabel={label} autoComplete="off" autoCorrect={false} {...input} style={look.input} />
      </View>
    </Labelled>
  );
}

export function DayField({
  label,
  value,
  min,
  max,
  month,
  wrong,
  testID,
  onChange,
}: {
  label: string;
  /** YYYY-MM-DD, or "" for none. */
  value: string;
  min: string;
  max: string;
  /** A day in the month to open on without a value. */
  month?: string;
  wrong: boolean;
  testID: string;
  onChange: (day: string) => void;
}): React.JSX.Element {
  const look = useOutline(wrong);
  const [open, setOpen] = React.useState(false);
  return (
    <Labelled label={label}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityValue={{ text: value ? formatDisplayDate(value) : 'Not chosen' }}
        onPress={() => setOpen(true)}
        style={look.box}
      >
        <T size={16} weight={600} c={value ? 'ink' : 'muted'} style={styles.grow}>
          {value ? formatDisplayDate(value) : 'Choose a day'}
        </T>
      </Pressable>
      <CalendarSheet
        open={open}
        label={label}
        start={value}
        minDate={min}
        maxDate={max}
        initialMonthDate={value || month}
        testID={testID}
        onPick={(day) => {
          onChange(day);
          setOpen(false);
        }}
        onClose={() => setOpen(false)}
      />
    </Labelled>
  );
}

function TimeField({
  value,
  wrong,
  onChange,
}: {
  /** HH:MM, or "" until it is a whole time. */
  value: string;
  wrong: boolean;
  onChange: (time: string) => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const look = useOutline(wrong);
  const [typed, setTyped] = React.useState(() => shownTime(value));
  const change = (next: typeof typed) => {
    setTyped(next);
    onChange(readTime(next.text, next.half));
  };
  const choice = needsHalf(typed.text) || typed.text.length < 3;
  return (
    <Labelled label="Cutoff time">
      <View style={[look.box, styles.time]}>
        <TextInput
          testID="cutoff-time"
          accessibilityLabel="Cutoff time, hour and minute"
          keyboardType="number-pad"
          placeholder="6:00"
          placeholderTextColor={look.muted}
          value={typed.text}
          onChangeText={(text) => change({ ...typed, text: timeText(text) })}
          style={look.input}
        />
        {choice
          ? HALVES.map((half) => {
              const on = typed.half === half;
              return (
                <Pressable
                  key={half}
                  testID={`cutoff-${half.toLowerCase()}`}
                  accessibilityRole="radio"
                  accessibilityLabel={half}
                  accessibilityState={{ checked: on }}
                  onPress={() => change({ ...typed, half })}
                  style={[styles.half, on ? { backgroundColor: c.sign } : null]}
                >
                  <T size={14.5} weight={700} c={on ? 'signInk' : 'muted'} maxFontSizeMultiplier={1.4}>
                    {half}
                  </T>
                </Pressable>
              );
            })
          : null}
      </View>
    </Labelled>
  );
}

/** The chosen zone; pressed, it turns into a search with what it finds under it. */
function ZoneField({
  value,
  wrong,
  onChange,
}: {
  value: string;
  wrong: boolean;
  onChange: (zone: string) => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const look = useOutline(wrong);
  const [query, setQuery] = React.useState<string | null>(null);
  const label = 'Property time zone';
  if (query === null)
    return (
      <Labelled label={label}>
        <Pressable
          testID="cutoff-zone"
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityValue={{ text: value ? zoneLabel(value) : 'Not chosen' }}
          onPress={() => setQuery('')}
          style={look.box}
        >
          <T size={16} weight={600} c={value ? 'ink' : 'muted'} style={styles.grow}>
            {value ? zoneLabel(value) : 'Choose hotel time zone'}
          </T>
          <ChevronDown size={18} color={c.ink} />
        </Pressable>
      </Labelled>
    );
  const found = findZones(query);
  return (
    <Labelled label={label}>
      <View style={look.box}>
        <TextInput
          testID="cutoff-zone-search"
          accessibilityLabel={`${label}, search`}
          // Opened by the reader's own press on the field.
          autoFocus
          autoCorrect={false}
          autoComplete="off"
          placeholder="Search for a city"
          placeholderTextColor={look.muted}
          value={query}
          onChangeText={setQuery}
          style={look.input}
        />
      </View>
      <View style={[styles.zones, { borderColor: c.soft }]}>
        {found.length === 0 ? (
          <T size={15} c="muted" accessibilityLiveRegion="polite" style={styles.none}>
            No match. Choose a large city with the same time.
          </T>
        ) : null}
        {found.map((zone) => (
          <Pressable
            key={zone}
            testID={`zone-${zone}`}
            accessibilityRole="button"
            accessibilityState={{ selected: zone === value }}
            onPress={() => {
              onChange(zone);
              setQuery(null);
            }}
            style={({ pressed }) => [styles.zone, { borderTopColor: c.soft, opacity: pressed ? 0.6 : 1 }]}
          >
            <T size={16} weight={zone === value ? 800 : 500}>
              {zoneLabel(zone)}
            </T>
          </Pressable>
        ))}
      </View>
    </Labelled>
  );
}

export function Toggle({
  label,
  hint,
  checked,
  testID,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  testID: string;
  onChange: (on: boolean) => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityLabel={hint ? `${label}. ${hint}` : label}
      accessibilityState={{ checked }}
      onPress={() => onChange(!checked)}
      style={styles.toggle}
    >
      <View style={styles.grow}>
        <T size={16} weight={700}>
          {label}
        </T>
        {hint ? (
          <T size={14.4} line={1.4} c="muted">
            {hint}
          </T>
        ) : null}
      </View>
      <View style={[styles.track, { backgroundColor: checked ? c.sign : c.muted }]}>
        <View style={[styles.knob, { backgroundColor: checked ? c.signInk : c.surface, left: checked ? 23 : 3 }]} />
      </View>
    </Pressable>
  );
}

/** Until when the hotel can be cancelled, as its receipt says, and what the reminders would be. */
export function CutoffFields({
  draft,
  saved,
  listed,
  month,
  channels,
  wrong,
  onChange,
}: {
  draft: CutoffDraft;
  saved: HotelCancellation | null;
  listed: string | null;
  /** The stay's first day: the calendar opens there. */
  month: string;
  channels: TripDetail['reminder_channels'];
  wrong: string | null;
  onChange: (draft: CutoffDraft) => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const now = useNow();
  const reading = readCutoff(draft, now, saved);
  const days = cutoffDays(now);
  const reach = channelWords(channels);
  const set = (change: Partial<CutoffDraft>) => onChange({ ...draft, ...change });
  const is = (field: CutoffField) => wrong === field;
  const moments =
    reading.state === 'twice' || (reading.state === 'ready' && reading.moments.length > 1) ? reading.moments : null;

  const ready = reading.state === 'ready' ? `${formatMoment(reading.at, now, draft.timeZone)} · Hotel time` : null;
  // Android reads the preview through its live region; iOS has to be told.
  const news = reading.state === 'refused' ? reading.message : ready;
  const said = React.useRef(news);
  React.useEffect(() => {
    if (news === said.current) return;
    said.current = news;
    if (news && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(news);
  }, [news]);

  return (
    <>
      <T size={14.4} line={1.4} c="muted">
        {listingHint(listed)}
      </T>
      <FieldPair>
        <DayField
          label="Cutoff date"
          testID="cutoff-date"
          value={draft.date}
          min={days.min}
          max={days.max}
          month={month}
          wrong={is('date')}
          onChange={(date) => set({ date, repeated: '' })}
        />
        <TimeField value={draft.time} wrong={is('time')} onChange={(time) => set({ time, repeated: '' })} />
      </FieldPair>
      <ZoneField value={draft.timeZone} wrong={is('timeZone')} onChange={(timeZone) => set({ timeZone, repeated: '' })} />
      {moments ? (
        <Labelled label="This time occurs twice. Which one?">
          <View accessibilityRole="radiogroup" style={styles.twice}>
            {(['first', 'second'] as const).map((which, index) => {
              const on = draft.repeated === which;
              return (
                <Pressable
                  key={which}
                  testID={`repeated-${which}`}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  onPress={() => set({ repeated: which })}
                  style={[
                    styles.box,
                    {
                      borderColor: is('repeated') ? c.stop : c.muted,
                      backgroundColor: on ? c.sign : c.surface,
                    },
                  ]}
                >
                  <T size={16} weight={600} c={on ? 'signInk' : 'ink'} style={styles.grow}>
                    {`${index === 0 ? 'First' : 'Second'} · ${formatMoment(moments[index], now, draft.timeZone)}`}
                  </T>
                </Pressable>
              );
            })}
          </View>
        </Labelled>
      ) : null}
      <Toggle
        label="Remind me 72h and 24h before"
        hint={reach ? `${reach} · ${ownClock()}` : NO_CHANNEL}
        testID="cutoff-remind"
        checked={draft.remind}
        onChange={(remind) => set({ remind })}
      />
      <View accessibilityLiveRegion="polite" testID="reminder-preview">
        {reading.state === 'incomplete' && draft.remind ? (
          <T size={14.4} line={1.4} c="muted">
            Enter all three receipt details to see reminder times.
          </T>
        ) : null}
        {reading.state === 'refused' ? (
          <T size={15} weight={700} c="hold">
            {reading.message}
          </T>
        ) : null}
        {reading.state === 'ready' ? (
          <View style={[styles.preview, { backgroundColor: c.surfaceAlt }]}>
            <T size={15} weight={800}>
              {ready}
            </T>
            {reading.reminders.map(({ hoursBefore, dueAt }) => (
              <Pair key={hoursBefore} size={15} label={`${hoursBefore}h before`} value={formatMoment(dueAt, now)} />
            ))}
            {reading.note ? (
              <T size={14.4} line={1.4} c="muted">
                {reading.note}
              </T>
            ) : null}
          </View>
        ) : null}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  // Wraps to one column where two fields of 148 no longer fit.
  pair: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 10 },
  side: { flexGrow: 1, flexShrink: 1, flexBasis: 148, minWidth: 0 },
  label: { marginBottom: 3 },
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 48,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderRadius: 9,
  },
  input: { flex: 1, minWidth: 0, minHeight: 46, padding: 0, fontSize: 16 },
  time: { paddingRight: 1, gap: 0 },
  half: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  zones: { marginTop: 4, borderWidth: 1, borderRadius: 9, overflow: 'hidden' },
  zone: { minHeight: 46, justifyContent: 'center', paddingHorizontal: 12, borderTopWidth: 1, marginTop: -1 },
  none: { padding: 12 },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  track: { width: 48, height: 28, borderRadius: 14 },
  knob: { position: 'absolute', top: 3, width: 22, height: 22, borderRadius: 11 },
  twice: { gap: 6 },
  preview: { gap: 4, paddingVertical: 11, paddingHorizontal: 14, borderRadius: 10 },
});
