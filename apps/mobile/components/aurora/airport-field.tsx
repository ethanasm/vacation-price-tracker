import React from 'react';
import { AccessibilityInfo, View, Text, TextInput, Platform, Pressable, Keyboard, StyleSheet } from 'react-native';
import { Plane } from '@/lib/icons';
import { useTheme } from '@/lib/theme';
import { searchAirports, findAirportByCode, type LocationResult } from '@/lib/locations';
import { KeepAboveKeyboard } from '../keyboard-scroll';

const MAX_SUGGESTIONS = 5;
const NO_AIRPORT = 'No airport found. Try a city or an airport code.';

/**
 * Airport typeahead field — the mobile twin of web's AirportAutocomplete.
 * Typing two or more characters searches the static airport list by code, city,
 * airport, island, region or country (lib/locations.ts); picking a row fills the field with the
 * 3-letter IATA code. Typing a bare code (e.g. "SEA") still works without
 * touching the dropdown.
 *
 * The suggestion list renders as an absolutely-positioned overlay below the
 * input (not inline) so opening it never reflows the fields underneath —
 * an inline list used to shift the To field mid-tap, sending keystrokes into
 * the still-focused From input. A recognized code shows the airport's full
 * name as a caption under the field; the input itself always holds the raw
 * code (swapping a pretty label through the controlled value would let a
 * fast keystroke feed the label back into form state).
 *
 * `collapsable={false}` on the outer wrap is load-bearing, not decoration. It
 * pins the wrap as a real native view unconditionally, and that view must never
 * come and go: it used to gain `zIndex`/`elevation` only while the list was
 * open, and those are precisely the props that decide whether a View forms a
 * native view at all (`!collapsable`, `zIndex` on a non-static position, and —
 * Android only — `elevation != 0`; see ViewShadowNode::formsStackingContext and
 * HostPlatformViewTraitsInitializer). Flipping them flipped this wrap between
 * flattened (no native view) and unflattened, and unflattening re-parents the
 * whole subtree — including the focused TextInput — into the newly created
 * view. A view detached from the window resigns first responder on iOS and
 * clears focus on Android, so the keyboard closed the instant the dropdown
 * appeared on the 2nd character; and because re-tapping the field re-opened the
 * dropdown (handleFocus), it blurred again immediately, locking the user out of
 * the From/To fields entirely. `collapsable={false}` is the one guard that
 * holds on both platforms — never trade it for a conditional style. Ordering
 * *between* the two airport fields is the parent screen's job (see the static
 * originFieldWrap / destinationFieldWrap z-order in app/trip/new.tsx and
 * app/trip/[id]/edit.tsx).
 *
 * testID contract (Maestro): the input is `testID`; each suggestion row is
 * `${testID}-option-<CODE>`.
 */
export function AirportField({
  label,
  value,
  onChangeText,
  placeholder,
  right,
  testID,
  accessibilityLabel,
  error,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  /** Optional adornment beside the input (e.g. the ⇄ swap button). */
  right?: React.ReactNode;
  testID?: string;
  accessibilityLabel?: string;
  /** Inline validation message; tints the field and renders below it. */
  error?: string | null;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const [results, setResults] = React.useState<LocationResult[]>([]);
  const [open, setOpen] = React.useState(false);
  // Whether what's in the field was typed as a search, rather than picked or filled in.
  const searched = React.useRef(false);
  const blurTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => () => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
  }, []);

  function handleChange(text: string): void {
    onChangeText(text);
    if (text.trim().length < 2) {
      setResults([]);
      setOpen(false);
      return;
    }
    const found = searchAirports(text.trim()).slice(0, MAX_SUGGESTIONS);
    searched.current = true;
    setResults(found);
    setOpen(true);
    // Android speaks the message itself (its live region); VoiceOver has to be told.
    if (found.length === 0 && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(NO_AIRPORT);
  }

  function select(location: LocationResult): void {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    searched.current = false;
    onChangeText(location.code);
    setResults([]);
    setOpen(false);
    Keyboard.dismiss();
  }

  function handleFocus(): void {
    // A picked airport has nothing left to choose; a search that failed says so again.
    setOpen(searched.current && value.trim().length >= 2);
  }

  function handleBlur(): void {
    // Delay so a suggestion tap (onPressIn) lands before the list unmounts.
    blurTimer.current = setTimeout(() => setOpen(false), 150);
  }

  // Confirmation caption for a recognized code, rendered under the field.
  const selectedAirport = !open ? findAirportByCode(value) : null;

  const c = tokens.color;

  return (
    // Never flattened: see the note above — a wrap that materializes only while
    // the list is open re-parents the focused TextInput and kills the keyboard.
    <KeepAboveKeyboard collapsable={false} style={styles.wrap}>
      <Text style={[styles.label, { color: c.ink, fontFamily: tokens.font[700] }]}>{label}</Text>
      <View style={styles.anchor}>
        <View style={styles.row}>
          <TextInput
            testID={testID}
            accessibilityLabel={accessibilityLabel ?? label}
            value={value}
            onChangeText={handleChange}
            onFocus={handleFocus}
            onBlur={handleBlur}
            placeholder={placeholder}
            placeholderTextColor={c.muted}
            autoCapitalize="characters"
            autoCorrect={false}
            style={[
              styles.input,
              {
                backgroundColor: c.surface,
                borderColor: error ? c.stop : c.ink,
                borderRadius: tokens.radius.control,
                color: c.ink,
                fontFamily: tokens.font[500],
              },
            ]}
          />
          {right ? <View style={styles.right}>{right}</View> : null}
        </View>
        {open && results.length === 0 ? (
          <View
            testID={testID ? `${testID}-no-results` : undefined}
            style={[
              styles.dropdown,
              { backgroundColor: c.surface, borderColor: c.ink, borderRadius: tokens.radius.control },
            ]}
          >
            <Text
              accessibilityLiveRegion="polite"
              style={[styles.empty, { color: c.muted, fontFamily: tokens.font[500] }]}
            >
              {NO_AIRPORT}
            </Text>
          </View>
        ) : null}
        {open && results.length > 0 ? (
          <View
            testID={testID ? `${testID}-suggestions` : undefined}
            style={[
              styles.dropdown,
              { backgroundColor: c.surface, borderColor: c.ink, borderRadius: tokens.radius.control },
            ]}
          >
            {results.map((location, index) => (
              <Pressable
                key={location.code}
                accessibilityRole="button"
                accessibilityLabel={`${location.code}, ${location.name}`}
                testID={testID ? `${testID}-option-${location.code}` : undefined}
                // onPressIn lands before the input's blur timer on native;
                // onPress is the fallback where the press system resolves the
                // gesture as a click (react-native-web). select() is idempotent.
                onPressIn={() => select(location)}
                onPress={() => select(location)}
                style={({ pressed }) => [
                  styles.option,
                  index > 0 ? { borderTopWidth: 2, borderTopColor: c.bg } : null,
                  { backgroundColor: pressed ? c.soft : 'transparent' },
                ]}
              >
                <View style={[styles.optionIcon, { backgroundColor: c.soft, borderRadius: tokens.radius.tag }]}>
                  <Plane color={c.ink} size={14} strokeWidth={2.5} />
                </View>
                <View style={styles.optionText}>
                  <Text numberOfLines={2} style={{ color: c.ink, fontFamily: tokens.font[600], fontSize: 14.5 }}>
                    <Text style={{ fontFamily: tokens.font[800] }}>{location.code}</Text>
                    {`  ${location.name}`}
                  </Text>
                  <Text numberOfLines={1} style={{ color: c.muted, fontFamily: tokens.font[500], fontSize: 13, marginTop: 1 }}>
                    {location.city ? `${location.city}, ${location.country}` : location.country}
                  </Text>
                </View>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
      {/* The open dropdown overlays this space — suppress the caption/error
          until it closes so they never paint through the list. */}
      {!open && selectedAirport ? (
        <Text
          numberOfLines={1}
          testID={testID ? `${testID}-selected-name` : undefined}
          style={[styles.caption, { color: c.muted, fontFamily: tokens.font[500] }]}
        >
          {selectedAirport.name}
        </Text>
      ) : null}
      {!open && error ? (
        <Text
          testID={testID ? `${testID}-error` : undefined}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={[styles.error, { color: c.stop, fontFamily: tokens.font[700] }]}
        >
          {error}
        </Text>
      ) : null}
    </KeepAboveKeyboard>
  );
}

const styles = StyleSheet.create({
  // Deliberately carries no zIndex/elevation: the wrap is pinned as a native
  // view by collapsable={false}, and stacking is the parent screen's job. Adding
  // stacking props here is fine only if they are unconditional — see the note
  // on the component.
  wrap: { marginBottom: 14 },
  // Same label and field as FormField (wf.css `.fld .l` / `.inp`).
  label: { fontSize: 14, marginBottom: 6 },
  anchor: { position: 'relative' },
  row: { flexDirection: 'row', alignItems: 'center' },
  input: { flex: 1, minHeight: 48, borderWidth: 2, paddingVertical: 10, paddingHorizontal: 12, fontSize: 15 },
  right: { marginLeft: 8 },
  // In normal flow, NOT an absolute overlay. An absolutely positioned
  // dropdown (top: '100%') sits entirely outside the anchor's layout bounds:
  // Android still paints it (no clipping), but a view whose rect falls
  // outside every ancestor's bounds has an empty global-visible-rect, so the
  // accessibility tree prunes the whole subtree — Maestro/UIAutomator can't
  // see or tap the options, and TalkBack loses the list. The nightly e2e
  // failed on exactly this: the step screenshot showed the list fully
  // rendered while the UI hierarchy contained no trace of it. In-flow, the
  // anchor grows to contain the list and everything below shifts down while
  // it's open — visible to a11y, tappable, and identical on web.
  dropdown: {
    marginTop: 6,
    borderWidth: 2,
    overflow: 'hidden',
    // Flat (no shadow, no elevation). zIndex is gone with the overlay — the
    // list no longer paints over siblings, it displaces them.
  },
  empty: { fontSize: 14, paddingVertical: 14, paddingHorizontal: 12 },
  option: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, paddingHorizontal: 12 },
  optionIcon: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  optionText: { flex: 1 },
  caption: { fontSize: 13, marginTop: 6 },
  error: { fontSize: 13.5, marginTop: 6 },
});
