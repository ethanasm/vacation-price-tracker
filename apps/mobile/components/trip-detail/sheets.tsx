import React from 'react';
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronRight, X } from '@/lib/icons';
import { BottomSheet } from '@/components/aurora/bottom-sheet';
import { KeyboardScrollView } from '@/components/keyboard-scroll';
import { type AlertPrefs, alertDraft, alertEditProblem, alertFieldLabel, alertPrefs, parseAlertPrice } from '@/lib/alert-line';
import type { TripDetail } from '@/lib/api/client';
import type { BudgetLine } from '@/lib/bought';
import { formatMoney } from '@/lib/purchases';
import { useTheme } from '@/lib/theme';
import { formatPrice, quote } from '@/lib/trip-board';
import { Pair, Rule } from './itinerary';
import { PressRow } from './press-row';
import { T } from './text';

export type SheetName = 'more' | 'alert' | 'schedule' | 'rename' | 'delete';

/** A bottom sheet on a phone, a small dialog on anything wider. */
export function Sheet({
  title,
  open,
  wide = false,
  onClose,
  children,
}: {
  title: string;
  open: boolean;
  /** More room on a large screen, for a form with pairs of fields. */
  wide?: boolean;
  onClose: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const dialog = width >= 700;
  const side = dialog ? 26 : 22;
  return (
    <BottomSheet open={open} onClose={onClose} closeLabel="Close" centered={dialog} avoidKeyboard veil tall={wide}>
      <View
        testID="trip-sheet"
        accessibilityViewIsModal
        style={[
          styles.sheet,
          dialog ? [styles.dialog, { width: Math.min(wide ? 546 : 465, width * 0.94) }] : null,
          { backgroundColor: c.surface },
        ]}
      >
        <View style={[styles.sheetHead, { paddingLeft: side, paddingTop: dialog ? 20 : 13 }]}>
          <T size={25.8} weight={800} line={1.17} tracking={-0.03} accessibilityRole="header" style={styles.shrink} maxFontSizeMultiplier={1.6}>
            {title}
          </T>
          <Pressable
            testID="sheet-close"
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={onClose}
            style={styles.close}
          >
            <X size={21} color={c.ink} />
          </Pressable>
        </View>
        <KeyboardScrollView
          // The sheet itself moves above the keyboard.
          automaticallyAdjustKeyboardInsets={false}
          style={styles.scroll}
          contentContainerStyle={{
            paddingHorizontal: side,
            paddingTop: 4,
            paddingBottom: dialog ? 27 : Math.max(25, insets.bottom),
          }}
        >
          {children}
        </KeyboardScrollView>
      </View>
    </BottomSheet>
  );
}

function Note({ children, testID }: { children: React.ReactNode; testID?: string }): React.JSX.Element {
  return (
    <T size={15.4} line={1.45} c="muted" testID={testID} style={styles.note}>
      {children}
    </T>
  );
}

/** A sheet's main button. */
export function Save({
  label,
  disabled = false,
  danger = false,
  testID,
  onPress,
}: {
  label: string;
  disabled?: boolean;
  danger?: boolean;
  testID?: string;
  onPress: () => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.save,
        { backgroundColor: danger ? c.stop : c.sign, opacity: disabled ? 0.6 : pressed ? 0.8 : 1 },
      ]}
    >
      <T size={16.8} weight={700} c={danger ? 'onStatus' : 'signInk'}>
        {label}
      </T>
    </Pressable>
  );
}

export interface MenuEntry {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
}

export function MenuItem({ label, onPress, disabled = false, danger = false }: MenuEntry): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <PressRow
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.menuItem, { borderTopColor: c.soft, opacity: disabled ? 0.5 : 1 }]}
    >
      <T size={16} weight={600} c={danger ? 'stop' : 'ink'} style={styles.shrink}>
        {label}
      </T>
      <ChevronRight size={18} color={danger ? c.stop : c.ink} />
    </PressRow>
  );
}

export function Quiet({
  label,
  disabled,
  centered = false,
  onPress,
}: {
  label: string;
  disabled: boolean;
  centered?: boolean;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.quiet, centered ? styles.centered : null, { opacity: disabled ? 0.5 : 1 }]}
    >
      <T size={15} weight={700} c="blue">
        {label}
      </T>
    </Pressable>
  );
}

/**
 * The alert's price. What is typed is the editor's own: prices that land while it is
 * open change only the line above the field.
 */
export function AlertSheet({
  trip,
  now,
  covers,
  onSave,
  onClose,
}: {
  trip: TripDetail;
  /** The watched price today, in words. */
  now: string;
  covers: string;
  onSave: (prefs: AlertPrefs) => Promise<boolean>;
  onClose: () => void;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const [draft, setDraft] = React.useState(() => alertDraft(trip));
  const [problem, setProblem] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const here = React.useRef(true);
  React.useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const save = async (prefs: AlertPrefs) => {
    setSaving(true);
    const saved = await onSave(prefs);
    if (!here.current) return;
    setSaving(false);
    if (saved) onClose();
  };
  const submit = () => {
    const price = parseAlertPrice(draft.price);
    if (price !== null) {
      void save(alertPrefs(draft, { kind: 'below', price }));
      return;
    }
    const wrong = alertEditProblem(draft.price);
    setProblem(wrong);
    if (wrong && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(wrong);
  };
  const label = draft.type === 'trip_total' ? 'Alert me at or below' : alertFieldLabel(draft.type);
  return (
    <View testID="alert-editor">
      <Note>{`${trip.name} · ${now}`}</Note>
      <T size={16}>{label}</T>
      <View style={[styles.field, { borderColor: problem ? c.stop : focused ? c.blue : c.muted, borderWidth: focused ? 2 : 1 }]}>
        <T size={32} weight={800} maxFontSizeMultiplier={1.5}>
          $
        </T>
        <TextInput
          testID="alert-price"
          accessibilityLabel={problem ? `${label}. ${problem}` : label}
          // Opened by the reader's own press on the alert.
          autoFocus
          keyboardType="decimal-pad"
          autoComplete="off"
          maxFontSizeMultiplier={1.5}
          value={draft.price}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChangeText={(price) => {
            setDraft({ ...draft, price });
            setProblem(null);
          }}
          onSubmitEditing={submit}
          style={[styles.input, { color: c.ink, fontFamily: tokens.font[800], fontSize: 32 }]}
        />
      </View>
      {problem ? (
        <T size={15.4} weight={700} c="stop" accessibilityLiveRegion="polite" style={styles.note}>
          {problem}
        </T>
      ) : null}
      <Note>{covers}</Note>
      {trip.alert_adjustment?.reason ? <Note>{trip.alert_adjustment.reason}</Note> : null}
      {trip.alert_blocked ? <Note testID="alert-blocked">{trip.alert_blocked}</Note> : null}
      <Save label="Save alert" testID="alert-save" disabled={saving} onPress={submit} />
      <View style={styles.choices}>
        <Quiet
          label="Alert on any drop instead"
          disabled={saving}
          onPress={() => void save(alertPrefs(draft, { kind: 'any' }))}
        />
        {trip.alert ? (
          <Quiet label="Turn off" disabled={saving} onPress={() => void save(alertPrefs(draft, { kind: 'off' }))} />
        ) : null}
      </View>
    </View>
  );
}

export interface BillLine {
  label: string;
  amount: number | null;
}

/** What the tracked price adds up from, and apart from it, the costs the traveler added. */
export function BillSheet({
  about,
  lines,
  paid,
  paidNote,
  total,
  cents = false,
  follows,
  extras,
  estimate,
}: {
  about: string;
  lines: BillLine[];
  paid: BudgetLine[];
  /** What paying changed. */
  paidNote: string;
  total: number | null;
  /** Show the prices to the cent: one nearly equals the alert. */
  cents?: boolean;
  follows: string;
  extras: BillLine[];
  estimate: number | null;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  return (
    <View>
      <Note>{about}</Note>
      <View style={styles.lines}>
        {lines.map(({ label, amount }) => (
          <Pair key={label} size={16.8} label={label} value={amount === null ? 'No price' : quote(amount, cents)} />
        ))}
      </View>
      {lines.length > 0 ? (
        <>
          <Rule />
          <Pair sum size={19} testID="bill-total" label="Tracked price" value={total === null ? 'No total' : quote(total, cents)} />
          <T size={14.6} line={1.45} c="muted">
            {follows}
          </T>
        </>
      ) : null}
      {extras.length > 0 || paid.length > 0 ? (
        <View style={[styles.extras, { backgroundColor: c.surfaceAlt }]}>
          {paid.map(({ label, amount }) => (
            <Pair key={label} size={16.8} label={label} value={amount} />
          ))}
          {paid.length > 0 ? (
            <T size={14.6} line={1.45} c="muted">
              {paidNote}
            </T>
          ) : null}
          {extras.map(({ label, amount }) => (
            <Pair key={label} size={16.8} label={label} value={formatPrice(amount)} />
          ))}
          {estimate !== null ? (
            <>
              <Rule />
              <Pair size={16.8} label="Estimated total" value={formatMoney(estimate)} />
            </>
          ) : null}
          {extras.length > 0 ? (
            <T size={14.6} line={1.45} c="muted">
              Costs you added don’t change the tracked price or your alert.
            </T>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function RenameSheet({
  name,
  saving,
  onSave,
}: {
  name: string;
  saving: boolean;
  onSave: (name: string) => void;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const [text, setText] = React.useState(name);
  const ready = !saving && text.trim() !== '';
  const submit = () => ready && onSave(text.trim());
  return (
    <View>
      <T size={16}>Trip name</T>
      <TextInput
        testID="rename-input"
        accessibilityLabel="Trip name"
        value={text}
        maxLength={100}
        onChangeText={setText}
        onSubmitEditing={submit}
        returnKeyType="done"
        style={[styles.text, { borderColor: c.muted, color: c.ink, fontFamily: tokens.font[500] }]}
      />
      <Save label="Save name" testID="rename-save" disabled={!ready} onPress={submit} />
    </View>
  );
}

export { Note };

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  sheet: { flexShrink: 1, overflow: 'hidden', borderTopLeftRadius: 19, borderTopRightRadius: 19 },
  dialog: { borderBottomLeftRadius: 19, borderBottomRightRadius: 19 },
  sheetHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 14,
    paddingRight: 10,
    paddingBottom: 8,
  },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  note: { marginBottom: 16 },
  save: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 9,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 56,
    paddingHorizontal: 2,
    borderTopWidth: 1,
  },
  quiet: { minHeight: 44, justifyContent: 'center' },
  centered: { alignItems: 'center' },
  choices: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 18, marginTop: 8 },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 6,
    marginBottom: 10,
    minHeight: 64,
    paddingHorizontal: 15,
    borderRadius: 10,
  },
  input: { flex: 1, minWidth: 0, minHeight: 48, padding: 0 },
  text: { minHeight: 48, marginTop: 8, marginBottom: 20, paddingHorizontal: 12, borderWidth: 1, borderRadius: 8, fontSize: 18 },
  lines: { gap: 10 },
  extras: { marginTop: 24, paddingHorizontal: 16, paddingVertical: 14, borderRadius: 11, gap: 8 },
});
