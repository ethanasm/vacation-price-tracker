import React from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/lib/theme';
import type { PurchaseKind } from '@/lib/api/client';
import { MARK_COPY, PURCHASE_MIN_DATE, validatePurchaseForm, type PurchaseForm } from '@/lib/purchases';
import { sanitizeDecimal } from '@/lib/trip-form';
import { GradientButton } from './gradient-button';
import { FormField } from './form-field';
import { DateField } from './date-field';
import { SHEET_ORIENTATIONS } from './sheet-orientations';

export interface MarkBoughtRequest {
  kind: PurchaseKind;
  /** From `markPrefill`: the pick's label and price, and today. */
  initial: PurchaseForm;
}

/**
 * Bottom sheet that marks the trip's flights or hotel as bought: the mobile
 * twin of web's MarkBoughtDialog. The name, price and date start from the
 * current pick and are editable; the price is for the whole party. Purely
 * presentational: the screen owns the request (`onSubmit`) and closes the
 * sheet by clearing `request`.
 */
export function MarkBoughtSheet({
  request,
  today,
  submitting,
  onSubmit,
  onCancel,
}: {
  request: MarkBoughtRequest | null;
  /** YYYY-MM-DD, the latest date the picker offers. */
  today: string;
  submitting: boolean;
  onSubmit: (form: PurchaseForm) => void;
  onCancel: () => void;
}): React.JSX.Element {
  const { tokens } = useTheme();
  const c = tokens.color;
  const insets = useSafeAreaInsets();

  // Reseed the fields each time the sheet opens for a new request, and keep
  // the last request on screen while the Modal slides out.
  const [seen, setSeen] = React.useState<MarkBoughtRequest | null>(request);
  const [form, setForm] = React.useState<PurchaseForm>(request?.initial ?? { label: '', price: '', date: today });
  // Errors show only for a field the user has touched, or for every field
  // once submit was tried; they track the current values from then on.
  const [touched, setTouched] = React.useState<Partial<Record<keyof PurchaseForm, boolean>>>({});
  const [tried, setTried] = React.useState(false);
  if (request && request !== seen) {
    setSeen(request);
    setForm(request.initial);
    setTouched({});
    setTried(false);
  }
  const allErrors = validatePurchaseForm(form, today);
  const errorFor = (field: keyof PurchaseForm) => (tried || touched[field] ? allErrors[field] : undefined);
  const shown = request ?? seen;
  const copy = shown ? MARK_COPY[shown.kind] : null;

  function update(field: keyof PurchaseForm, value: string): void {
    setForm((f) => ({ ...f, [field]: value }));
    setTouched((t) => (t[field] ? t : { ...t, [field]: true }));
  }

  function submit(): void {
    setTried(true);
    if (Object.values(allErrors).some(Boolean)) return;
    onSubmit(form);
  }

  // While the mark is in flight the sheet can't be dismissed: the result
  // decides whether it closes.
  const cancel = () => {
    if (!submitting) onCancel();
  };

  return (
    <Modal visible={request !== null} transparent animationType="slide" supportedOrientations={SHEET_ORIENTATIONS} onRequestClose={cancel}>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={[styles.backdrop, { backgroundColor: 'rgba(26, 26, 46, 0.45)' }]}
          onPress={cancel}
          testID="mark-bought-backdrop"
        />
        {copy ? (
          <View
            testID="mark-bought-sheet"
            style={[
              styles.sheet,
              tokens.shadow.cardOnCanvas,
              { backgroundColor: c.card, paddingBottom: Math.max(insets.bottom, 16) },
            ]}
          >
            <View style={[styles.handle, { backgroundColor: c.starEmpty }]} />
            <Text accessibilityRole="header" style={[styles.title, { color: c.textStrong, fontFamily: tokens.font[700] }]}>
              {copy.title}
            </Text>
            <FormField
              label={copy.field}
              value={form.label}
              onChangeText={(v) => update('label', v)}
              testID="mark-bought-label-input"
              autoCapitalize="words"
              maxLength={200}
              error={errorFor('label')}
            />
            <FormField
              label="Paid"
              value={form.price}
              onChangeText={(v) => update('price', sanitizeDecimal(v))}
              testID="mark-bought-price-input"
              keyboardType="decimal-pad"
              maxLength={9}
              error={errorFor('price')}
            />
            <DateField
              label="Date"
              value={form.date}
              onChange={(iso) => update('date', iso)}
              minDate={PURCHASE_MIN_DATE}
              maxDate={today}
              testID="mark-bought-date-input"
              error={errorFor('date')}
            />
            <View style={styles.footer}>
              <View style={styles.footerBtn}>
                <GradientButton
                  label="Cancel"
                  variant="secondary"
                  onPress={cancel}
                  disabled={submitting}
                  testID="mark-bought-cancel"
                />
              </View>
              <View style={styles.footerBtn}>
                <GradientButton
                  label={copy.submit}
                  onPress={submit}
                  loading={submitting}
                  testID="mark-bought-submit"
                  accessibilityLabel={copy.submit}
                />
              </View>
            </View>
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 20, paddingTop: 8 },
  handle: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, marginBottom: 12 },
  title: { fontSize: 17, marginBottom: 14 },
  footer: { flexDirection: 'row', gap: 12, marginTop: 4 },
  footerBtn: { flex: 1 },
});
