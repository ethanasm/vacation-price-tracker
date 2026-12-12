import React from 'react';
import { Text, View, StyleSheet } from 'react-native';
import { BedDouble, Check, Plane, Undo2 } from 'lucide-react-native';
import { useTheme } from '@/lib/theme';
import type { Purchase, PurchaseKind } from '@/lib/api/client';
import { MARK_COPY, purchaseRecordLine } from '@/lib/purchases';
import { Button } from './button';
import { Pictogram } from './pictogram';

/**
 * One bought side kept as a record (wf.css `.rec`): a go check pictogram,
 * `Flights bought Dec 9 · $512 · UA670 / UA702`, and an Undo that tracks the
 * side again. Shown on trip detail and, in place of the side's tracking
 * switch, on the edit screen. The caller owns the request and passes
 * `undoing` while one is in flight.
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
  const line = purchaseRecordLine(purchase);
  return (
    <View testID={`purchase-record-${purchase.kind}`} style={styles.row}>
      <Pictogram icon={Check} tone="go" size="sm" />
      <Text style={[styles.line, { color: tokens.color.ink, fontFamily: tokens.font[700] }]}>{line}</Text>
      <Button
        label="Undo"
        variant="secondary"
        icon={Undo2}
        testID={`purchase-undo-${purchase.kind}`}
        accessibilityLabel={`Undo: ${line}`}
        disabled={undoing}
        onPress={onUndo}
      />
    </View>
  );
}

const ICON = { flight: Plane, hotel: BedDouble } as const;

/** Trip detail's `I bought these flights` / `I booked this hotel` (secondary button). */
export function MarkBoughtButton({
  kind,
  onPress,
  disabled = false,
}: {
  kind: PurchaseKind;
  onPress: () => void;
  disabled?: boolean;
}): React.JSX.Element {
  return (
    <Button
      label={MARK_COPY[kind].button}
      variant="secondary"
      icon={ICON[kind]}
      testID={`mark-bought-${kind}`}
      disabled={disabled}
      onPress={onPress}
    />
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 10 },
  line: { flex: 1, minWidth: 180, fontSize: 15, lineHeight: 21 },
});
