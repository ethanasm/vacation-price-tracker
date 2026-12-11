import React from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { Building2, CircleCheck, Plane } from 'lucide-react-native';
import { useTheme } from '@/lib/theme';
import type { Purchase, PurchaseKind } from '@/lib/api/client';
import { MARK_COPY, purchaseRecordLine } from '@/lib/purchases';

/**
 * One bought side kept as a record: `Flights bought Dec 9 · $512 · UA670 /
 * UA702` with an Undo that tracks the side again. Shown on trip detail and, in
 * place of the side's tracking switch, on the edit screen. The caller owns the
 * request and passes `undoing` while one is in flight.
 */
export function PurchaseRecord({
  purchase,
  onUndo,
  undoing,
}: {
  purchase: Purchase;
  onUndo: () => void;
  undoing: boolean;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  return (
    <View testID={`purchase-record-${purchase.kind}`} style={styles.row}>
      <CircleCheck size={15} color={c.success} strokeWidth={2} />
      <Text style={[styles.line, { color: c.textStrong, fontFamily: tokens.font[600] }]}>
        {purchaseRecordLine(purchase)}
      </Text>
      <Pressable
        testID={`purchase-undo-${purchase.kind}`}
        accessibilityRole="button"
        accessibilityLabel={`Undo ${purchase.kind === 'flight' ? 'flights bought' : 'hotel booked'}`}
        accessibilityState={{ disabled: undoing }}
        disabled={undoing}
        onPress={onUndo}
        hitSlop={6}
        style={[
          styles.undo,
          { borderColor: c.hairlineAlt, borderRadius: tokens.radius.pill },
          undoing ? styles.disabled : null,
        ]}
      >
        <Text style={[styles.undoLabel, { color: c.primary, fontFamily: tokens.font[600] }]}>Undo</Text>
      </Pressable>
    </View>
  );
}

const ICON = { flight: Plane, hotel: Building2 } as const;

/** Trip detail's `I bought these flights` / `I booked this hotel`. */
export function MarkBoughtButton({
  kind,
  onPress,
  disabled = false,
}: {
  kind: PurchaseKind;
  onPress: () => void;
  disabled?: boolean;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const Icon = ICON[kind];
  return (
    <Pressable
      testID={`mark-bought-${kind}`}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.mark,
        { borderColor: c.hairlineAlt, borderRadius: tokens.radius.pill },
        disabled ? styles.disabled : null,
      ]}
    >
      <Icon size={13} color={c.primary} strokeWidth={2} />
      <Text style={[styles.markLabel, { color: c.primary, fontFamily: tokens.font[600] }]}>
        {MARK_COPY[kind].button}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  line: { flex: 1, fontSize: 13 },
  undo: { borderWidth: 1, paddingHorizontal: 10, paddingVertical: 4 },
  undoLabel: { fontSize: 12 },
  mark: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 6 },
  markLabel: { fontSize: 13 },
  disabled: { opacity: 0.5 },
});
