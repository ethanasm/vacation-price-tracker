import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/lib/theme';
import type { PurchaseKind } from '@/lib/api/client';
import { MARK_COPY, PURCHASE_MIN_DATE, validatePurchaseForm, type PurchaseForm } from '@/lib/purchases';
import { sanitizeDecimal } from '@/lib/trip-form';
import { Check } from '@/lib/icons';
import { KeyboardScrollView } from '../keyboard-scroll';
import { BottomSheet } from './bottom-sheet';
import { ButtonRow } from './button-row';
import { Button } from './button';
import { GlassSurface } from './glass-surface';
import { FormField } from './form-field';
import { DateField } from './date-field';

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
  const { tokens, widthClass } = useTheme();
  const c = tokens.color;
  // From medium the sheet is a centred dialog (wf.css `.sheetp` at 700+).
  const dialog = widthClass !== 'compact';
  const insets = useSafeAreaInsets();

  // Reseed the fields each time the sheet opens for a new request, and keep
  // the last request on screen while the Modal fades out.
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
    <BottomSheet
      open={request !== null}
      onClose={cancel}
      closeLabel="Close"
      backdropTestID="mark-bought-backdrop"
      centered={dialog}
      avoidKeyboard
    >
      {copy ? (
        <GlassSurface
          testID="mark-bought-sheet"
          style={[
            styles.sheet,
            { borderColor: c.ink },
            dialog
              ? [styles.dialog, { borderRadius: tokens.radius.panel }]
              : {
                  borderTopLeftRadius: tokens.radius.sheet,
                  borderTopRightRadius: tokens.radius.sheet,
                  borderBottomWidth: 0,
                  paddingBottom: Math.max(insets.bottom, 16) + 14,
                },
          ]}
        >
          {dialog ? null : <View style={[styles.handle, { backgroundColor: c.soft }]} />}
          {/* Large text makes the form taller than the screen: it scrolls, and the buttons stay. */}
          <KeyboardScrollView
            // The sheet itself moves above the keyboard.
            automaticallyAdjustKeyboardInsets={false}
            style={styles.scroll}
            contentContainerStyle={styles.form}
          >
            <Text
              accessibilityRole="header"
              style={[styles.title, { color: c.ink, fontFamily: tokens.font[tokens.type.dialogTitle.weight] }]}
            >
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
          </KeyboardScrollView>
          <ButtonRow>
            <Button
              label="Cancel"
              variant="secondary"
              onPress={cancel}
              disabled={submitting}
              testID="mark-bought-cancel"
            />
            <Button
              label={copy.submit}
              icon={Check}
              onPress={submit}
              loading={submitting}
              testID="mark-bought-submit"
              accessibilityLabel={copy.submit}
            />
          </ButtonRow>
        </GlassSurface>
      ) : null}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: { borderWidth: 2, paddingHorizontal: 16, paddingTop: 10, gap: 14, flexShrink: 1 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  form: { gap: 14 },
  dialog: { width: '100%', maxWidth: 520, padding: 20 },
  handle: { alignSelf: 'center', width: 44, height: 5, borderRadius: 3 },
  title: { fontSize: 20 },
});
