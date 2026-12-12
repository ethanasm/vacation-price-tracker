import React from 'react';
import { View, Text, Pressable, Modal, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, ChevronDown } from 'lucide-react-native';
import { useTheme } from '@/lib/theme';
import { SHEET_ORIENTATIONS } from './sheet-orientations';

export interface SelectOption<V extends string> {
  value: V;
  label: string;
}

/**
 * Labelled single-select — the mobile twin of web's shadcn Select. The field
 * (Wayfinding field style, as FormField) shows the current option's label and
 * opens a bottom-sheet option list (scrim backdrop, sheet radius, 2px ink
 * border; the current option sits on `soft` with a check); the
 * value can only ever be one of `options`, so no free-text parsing/clamping
 * is needed downstream.
 *
 * testID contract (Maestro): the field is `testID`; each option row is
 * `${testID}-option-<value>`.
 */
export function SelectField<V extends string>({
  label,
  value,
  options,
  onChange,
  testID,
  accessibilityLabel,
}: {
  label: string;
  value: V;
  options: SelectOption<V>[];
  onChange: (v: V) => void;
  testID?: string;
  accessibilityLabel?: string;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const insets = useSafeAreaInsets();
  const [open, setOpen] = React.useState(false);

  const selected = options.find((o) => o.value === value);

  return (
    <View style={styles.wrap}>
      <Text style={[styles.label, { color: c.ink, fontFamily: tokens.font[700] }]}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityValue={selected ? { text: selected.label } : undefined}
        testID={testID}
        onPress={() => setOpen(true)}
        style={[
          styles.field,
          { backgroundColor: c.surface, borderColor: c.ink, borderRadius: tokens.radius.control },
        ]}
      >
        <Text style={{ color: c.ink, fontFamily: tokens.font[500], fontSize: 15 }}>
          {selected?.label ?? ''}
        </Text>
        <ChevronDown color={c.muted} size={18} strokeWidth={2.5} />
      </Pressable>

      <Modal visible={open} transparent animationType="slide" supportedOrientations={SHEET_ORIENTATIONS} onRequestClose={() => setOpen(false)}>
        <View style={styles.fill}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Close ${label} options`}
            style={[styles.backdrop, { backgroundColor: c.scrim }]}
            onPress={() => setOpen(false)}
            testID={testID ? `${testID}-backdrop` : undefined}
          />
          <View
            testID={testID ? `${testID}-options` : undefined}
            style={[
              styles.sheet,
              {
                backgroundColor: c.surface,
                borderColor: c.ink,
                borderTopLeftRadius: tokens.radius.sheet,
                borderTopRightRadius: tokens.radius.sheet,
                paddingBottom: Math.max(insets.bottom, 12),
              },
            ]}
          >
            <View style={[styles.handle, { backgroundColor: c.soft }]} />
            <Text style={[styles.sheetTitle, { color: c.ink, fontFamily: tokens.font[tokens.type.dialogTitle.weight] }]}>
              {label}
            </Text>
            {options.map((option) => {
              const active = option.value === value;
              return (
                <Pressable
                  key={option.value}
                  accessibilityRole="button"
                  accessibilityLabel={option.label}
                  accessibilityState={{ selected: active }}
                  testID={testID ? `${testID}-option-${option.value}` : undefined}
                  onPress={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                  style={({ pressed }) => [
                    styles.option,
                    { borderRadius: tokens.radius.chip, backgroundColor: active || pressed ? c.soft : 'transparent' },
                  ]}
                >
                  <Text style={{ flex: 1, color: c.ink, fontFamily: tokens.font[700], fontSize: 15 }}>
                    {option.label}
                  </Text>
                  {active ? <Check color={c.ink} size={18} strokeWidth={2.5} /> : null}
                </Pressable>
              );
            })}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: 14 },
  label: { fontSize: 14, marginBottom: 6 },
  field: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 2,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  fill: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  // Overlay sheet (wf.css `.sheetp`): 2px ink border, no bottom edge.
  sheet: { borderWidth: 2, borderBottomWidth: 0, paddingHorizontal: 16, paddingTop: 10 },
  handle: { alignSelf: 'center', width: 44, height: 5, borderRadius: 3, marginBottom: 12 },
  sheetTitle: { fontSize: 20, marginBottom: 10 },
  option: { minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12 },
});
