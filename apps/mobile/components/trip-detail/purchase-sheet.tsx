import React from 'react';
import { AccessibilityInfo, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Bed, Plane } from '@/lib/icons';
import type { Purchase, PurchaseKind, TripDetail } from '@/lib/api/client';
import { ApiError, isProblem } from '@/lib/api/errors';
import { useApiClient } from '@/lib/api/provider';
import { sideFacts, soldName } from '@/lib/bought';
import { type CutoffDraft, cutoffBody, cutoffDraft, cutoffProblem, readCutoff } from '@/lib/cancellation';
import {
  BOUGHT_COPY,
  buildPurchaseBody,
  closesMarkSheet,
  isUndoGone,
  markPrefill,
  marksLine,
  PURCHASE_MIN_DATE,
  purchaseFor,
  type PurchaseForm,
  undoLine,
  validatePurchaseForm,
} from '@/lib/purchases';
import { useTheme } from '@/lib/theme';
import { trackingOf } from '@/lib/trip-board';
import { sanitizeDecimal, todayIso } from '@/lib/trip-form';
import { CutoffFields, DayField, FieldPair, TextField, Toggle } from './purchase-fields';
import { Quiet, Save, Sheet } from './sheets';
import { T } from './text';
import { useNow } from './use-now';

const KINDS: readonly PurchaseKind[] = ['flight', 'hotel'];
const ICONS = { flight: Plane, hotel: Bed };

/** The button a side is marked and undone with has one name, so focus has somewhere to return to either way. */
export const purchaseButtonId = (kind: PurchaseKind) => `purchase-${kind}`;
export const DEADLINE_BUTTON_ID = 'cancellation-deadline';

const MARK_FAILED = "Couldn't mark it as bought. Try again.";
const UNDO_FAILED = "Couldn't undo it. Try again.";
const DEADLINE_FAILED = "Couldn't save the deadline. Try again.";
const REMOVE_FAILED = "Couldn't remove the deadline. Try again.";

/** What the trip page knows about a side that is still tracked. */
export interface SideForSale {
  /** The picked flights or hotel, or null when nothing is picked. */
  name: string | null;
  price: number | string | null;
  offerKey: string | null;
}

export type PurchaseRequest =
  | {
      step: 'mark';
      kind: PurchaseKind;
      /** What the opened sellers asked, over the tracked price. */
      paid?: number;
      /** The last free day on the opened hotel's listing. A hint beside the form. */
      listed?: string | null;
    }
  | { step: 'deadline' }
  | { step: 'remove' }
  | { step: 'undo'; kind: PurchaseKind };

type Step = PurchaseRequest['step'];

const TITLES: Record<Step, string> = {
  mark: 'Mark as bought',
  deadline: 'Cancellation deadline',
  remove: 'Remove deadline?',
  undo: 'Undo purchase?',
};

/** The name of the button that focus goes back to. */
export function purchaseOpener(request: PurchaseRequest): string {
  return request.step === 'deadline' || request.step === 'remove' ? DEADLINE_BUTTON_ID : purchaseButtonId(request.kind);
}

interface Problem {
  field: string | null;
  message: string;
}

/** The server's own words for a refusal, or ours. */
function refusal(err: unknown, otherwise: string): string {
  return (err instanceof ApiError && err.detail) || otherwise;
}

interface PurchaseSheetProps {
  trip: TripDetail;
  /** The sides still tracked. */
  forSale: Partial<Record<PurchaseKind, SideForSale>>;
  /** Whether a new deadline can be saved. One already saved can always be changed. */
  deadlines: boolean;
  /** Read the trip again. Null when that failed. */
  onReload: () => Promise<TripDetail | null>;
  /** Something to say on the page once this has closed. */
  onSay: (message: string) => void;
  /** Closed, with the kind whose button focus goes back to. */
  onClose: () => void;
}

/**
 * Everything about a purchase, in one sheet that changes its content: marking a side as
 * bought, a booked hotel's cancellation deadline, and undoing either. It saves by itself
 * and reads the trip again before it closes, so focus returns to what the page shows then.
 */
export function PurchaseSheet({
  request,
  ...props
}: PurchaseSheetProps & { request: PurchaseRequest | null }): React.JSX.Element {
  // The last request stays while the sheet fades out. Each new one starts over.
  const [shown, setShown] = React.useState({ request, count: 0 });
  const [step, setStep] = React.useState<Step>(request?.step ?? 'mark');
  if (request && request !== shown.request) {
    setShown({ request, count: shown.count + 1 });
    setStep(request.step);
  }
  return (
    <Sheet title={TITLES[step]} open={request !== null} wide onClose={props.onClose}>
      {shown.request ? (
        <PurchaseBody key={shown.count} request={shown.request} open={request !== null} step={step} onStep={setStep} {...props} />
      ) : null}
    </Sheet>
  );
}

function PurchaseBody({
  trip,
  forSale: offered,
  deadlines,
  request,
  open,
  step,
  onStep,
  onReload,
  onSay,
  onClose,
}: PurchaseSheetProps & {
  request: PurchaseRequest;
  open: boolean;
  step: Step;
  onStep: (step: Step) => void;
}): React.JSX.Element {
  const c = useTheme().tokens.color;
  const api = useApiClient();
  // As it was when this opened: prices that land meanwhile don't change what is being typed.
  const [forSale] = React.useState(offered);
  const [kind, setKind] = React.useState<PurchaseKind>('kind' in request ? request.kind : 'hotel');
  const saved = trip.hotel_cancellation ?? null;
  const [bought, setBought] = React.useState<Partial<Record<PurchaseKind, PurchaseForm>>>({});
  const [includes, setIncludes] = React.useState(false);
  // The count starts the fields over when another device's deadline replaces this one.
  const [cutoff, setCutoff] = React.useState(() => ({ draft: cutoffDraft(saved), count: 0 }));
  const [problem, setProblem] = React.useState<Problem | null>(null);
  const [busy, setBusy] = React.useState(false);
  // Closed while saving: what was asked still happens, but this is no longer here to close.
  const isOpen = React.useRef(open);
  React.useEffect(() => {
    isOpen.current = open;
    return () => {
      isOpen.current = false;
    };
  }, [open]);

  const now = useNow();
  const today = todayIso();
  const side = forSale[kind];
  const asked = request.step === 'mark' && request.kind === kind ? request.paid : undefined;
  const form = bought[kind] ?? markPrefill(side?.name, asked ?? side?.price, today);
  const purchase = purchaseFor(trip.purchases, kind);

  const say = (found: Problem) => {
    setProblem(found);
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(found.message);
  };
  const change = (next: Partial<PurchaseForm>) => {
    setProblem(null);
    setBought({ ...bought, [kind]: { ...form, ...next } });
  };
  const changeCutoff = (draft: CutoffDraft) => {
    setProblem(null);
    setCutoff({ ...cutoff, draft });
  };
  const go = (next: Step) => {
    setProblem(null);
    onStep(next);
  };
  const close = () => isOpen.current && onClose();

  /** Send it, then show what the server has. `refused` answers whether it dealt with the refusal itself. */
  const send = async (
    call: () => Promise<unknown>,
    done: string,
    failed: string,
    refused: (err: unknown) => Promise<boolean>,
  ) => {
    setProblem(null);
    setBusy(true);
    try {
      await call();
      const fresh = await onReload();
      onSay([`${done}.`, fresh?.alert_adjustment?.reason].filter(Boolean).join(' '));
      close();
    } catch (err) {
      if (!(await refused(err))) say({ field: null, message: refusal(err, failed) });
    } finally {
      setBusy(false);
    }
  };

  /** The trip changed elsewhere, so this form is about nothing: show the trip as it is. */
  const giveUp = async (err: unknown, otherwise: string) => {
    await onReload();
    onSay(refusal(err, otherwise));
    close();
    return true;
  };

  /** The deadline typed, ready to send. Null when something is missing, which it then says. */
  const readDeadline = (revision: string | null) => {
    const reading = readCutoff(cutoff.draft, now, saved);
    const wrong = cutoffProblem(reading);
    if (!wrong) return cutoffBody(cutoff.draft, reading, revision);
    say(wrong);
    return null;
  };

  const mark = () => {
    const errors = validatePurchaseForm(form, today);
    const first = (['label', 'price', 'date'] as const).find((field) => errors[field]);
    if (first) return say({ field: `bought-${first}`, message: errors[first] ?? '' });
    const withDeadline = kind === 'hotel' && includes;
    const cancellation = withDeadline ? readDeadline(null) : null;
    if (withDeadline && !cancellation) return;
    void send(
      () => api.markBought(trip.id, buildPurchaseBody(kind, form, side?.offerKey, cancellation)),
      BOUGHT_COPY[kind].marked,
      MARK_FAILED,
      async (err) => closesMarkSheet(err) && !isProblem(err, 'cancellation-reminders-off') && giveUp(err, MARK_FAILED),
    );
  };

  /** A deadline changed on another device: start again from that one, and say so. */
  const startOver = async (err: unknown, otherwise: string) => {
    if (err instanceof ApiError && err.status === 404) return giveUp(err, otherwise);
    if (!isProblem(err, 'cancellation-changed')) return false;
    const fresh = await onReload();
    setCutoff({ draft: cutoffDraft(fresh?.hotel_cancellation), count: cutoff.count + 1 });
    onStep('deadline');
    say({ field: null, message: 'This deadline was changed somewhere else. Check it, then save again.' });
    return true;
  };

  const saveDeadline = () => {
    if (!purchase) return;
    const body = readDeadline(saved?.revision ?? purchase.cancellation_revision ?? null);
    if (!body) return;
    void send(
      () => api.saveCancellation(trip.id, purchase.id, body),
      'Deadline saved',
      DEADLINE_FAILED,
      (err) => startOver(err, DEADLINE_FAILED),
    );
  };

  const removeDeadline = () => {
    if (!purchase || !saved) return;
    void send(
      () => api.removeCancellation(trip.id, purchase.id, saved.revision),
      'Deadline removed',
      REMOVE_FAILED,
      (err) => startOver(err, REMOVE_FAILED),
    );
  };

  const undo = (gone: Purchase) =>
    void send(
      () => api.undoPurchase(trip.id, gone.id),
      'Purchase removed',
      UNDO_FAILED,
      async (err) => isUndoGone(err) && giveUp(err, UNDO_FAILED),
    );

  const wrong = (field: string) => problem?.field === field;
  const problemLine = problem ? (
    <T size={15} weight={700} c="stop" testID="purchase-problem" accessibilityLiveRegion="polite">
      {problem.message}
    </T>
  ) : null;
  const intro = (name: string | null | undefined) => (
    <View>
      {name ? (
        <T size={18.2} weight={800} line={1.3}>
          {soldName(kind, name)}
        </T>
      ) : null}
      <T size={15} c="muted">
        {sideFacts(trip, kind)}
      </T>
    </View>
  );
  const cutoffFields = (
    <CutoffFields
      key={cutoff.count}
      draft={cutoff.draft}
      saved={saved}
      listed={request.step === 'mark' ? (request.listed ?? null) : null}
      month={trip.hotel_prefs?.check_in ?? trip.depart_date}
      channels={trip.reminder_channels}
      wrong={problem?.field ?? null}
      onChange={changeCutoff}
    />
  );

  if (step === 'undo' || step === 'remove') {
    const undoing = step === 'undo';
    return (
      <View style={styles.form}>
        <T size={16} line={1.45}>
          {undoing
            ? undoLine(kind, trackingOf(trip.status))
            : 'This also removes upcoming reminders. Your hotel stays marked as bought.'}
        </T>
        {problemLine}
        <Save
          testID="purchase-confirm"
          label={undoing ? 'Undo purchase' : 'Remove deadline'}
          disabled={busy}
          onPress={() => (undoing ? purchase && undo(purchase) : removeDeadline())}
        />
        <Quiet
          centered
          label={undoing ? 'Keep receipt' : 'Keep deadline'}
          disabled={busy}
          onPress={() => (undoing ? onClose() : go('deadline'))}
        />
      </View>
    );
  }

  if (step === 'deadline') {
    return (
      <View style={styles.form}>
        {intro(purchase?.label)}
        {cutoffFields}
        {saved ? (
          <T size={14.4} line={1.4} c="muted">
            Changes replace any scheduled reminders.
          </T>
        ) : null}
        {problemLine}
        <Save testID="deadline-save" label="Save deadline" disabled={busy} onPress={saveDeadline} />
        {saved ? <Quiet centered label="Remove deadline and reminders" disabled={busy} onPress={() => go('remove')} /> : null}
      </View>
    );
  }

  const tabs = KINDS.filter((each) => forSale[each] || purchaseFor(trip.purchases, each));
  return (
    <View style={styles.form}>
      {intro(side?.name)}
      {tabs.length > 1 ? (
        <View style={[styles.tabs, { backgroundColor: c.surfaceAlt }]}>
          {tabs.map((each) => {
            const Icon = ICONS[each];
            const on = each === kind;
            const off = busy || !forSale[each];
            return (
              <Pressable
                key={each}
                testID={`bought-tab-${each}`}
                accessibilityRole="button"
                accessibilityState={{ selected: on, disabled: off }}
                disabled={off}
                onPress={() => {
                  setProblem(null);
                  setKind(each);
                }}
                style={[
                  styles.tab,
                  on ? { backgroundColor: c.surface, borderColor: c.soft } : { opacity: off ? 0.6 : 1 },
                ]}
              >
                <Icon size={20} color={off ? c.muted : c.ink} />
                <T size={16} weight={700} c={off ? 'muted' : 'ink'}>
                  {BOUGHT_COPY[each].tab}
                </T>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {side?.name ? null : (
        <TextField
          testID="bought-label"
          label={kind === 'flight' ? 'Which flights' : 'Which hotel'}
          wrong={wrong('bought-label')}
          value={form.label}
          maxLength={200}
          autoCapitalize="words"
          onChangeText={(label) => change({ label })}
        />
      )}
      <FieldPair>
        <TextField
          testID="bought-price"
          label="Total paid · USD"
          wrong={wrong('bought-price')}
          value={form.price}
          maxLength={9}
          keyboardType="decimal-pad"
          onChangeText={(price) => change({ price: sanitizeDecimal(price) })}
        />
        <DayField
          label="Purchase date"
          testID="bought-date"
          wrong={wrong('bought-date')}
          value={form.date}
          min={PURCHASE_MIN_DATE}
          max={today}
          onChange={(date) => change({ date })}
        />
      </FieldPair>
      {kind === 'hotel' && deadlines ? (
        <View style={[styles.cut, { borderColor: c.soft }]}>
          <Toggle
            testID="bought-cancellation"
            label="Free cancellation"
            hint={includes ? undefined : 'Save a deadline from your receipt'}
            checked={includes}
            onChange={(on) => {
              setProblem(null);
              setIncludes(on);
            }}
          />
          {includes ? cutoffFields : null}
        </View>
      ) : null}
      <T size={14.4} line={1.4} c="muted">
        {marksLine(KINDS.filter((each) => each !== kind && forSale[each]))}
      </T>
      {problemLine}
      <Save testID="bought-save" label={BOUGHT_COPY[kind].open} disabled={busy} onPress={mark} />
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: 8 },
  tabs: { flexDirection: 'row', gap: 4, padding: 4, borderRadius: 11 },
  tab: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    alignContent: 'center',
    justifyContent: 'center',
    columnGap: 8,
    minHeight: 44,
    padding: 4,
    borderWidth: 1,
    borderColor: 'transparent',
    borderRadius: 9,
  },
  cut: { gap: 9, paddingTop: 7, paddingBottom: 9, borderTopWidth: 1, borderBottomWidth: 1 },
});
