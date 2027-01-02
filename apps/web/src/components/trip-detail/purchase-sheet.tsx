"use client";

import { BedDouble, Plane } from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import {
  ApiError,
  api,
  type HotelCancellation,
  type Purchase,
  type PurchaseKind,
  type TripDetail,
} from "@/lib/api";
import { sideFacts, soldName } from "@/lib/bought";
import {
  type CutoffDraft,
  type CutoffField,
  channelWords,
  cutoffBody,
  cutoffDays,
  cutoffDraft,
  cutoffProblem,
  formatMoment,
  listingHint,
  NO_CHANNEL,
  ownClock,
  type Repeated,
  readCutoff,
  zoneLabel,
} from "@/lib/cancellation";
import {
  BOUGHT_COPY,
  closesMarkForm,
  draftErrors,
  localIsoDate,
  MARK_FAILED,
  marksLine,
  PURCHASE_KINDS,
  type PurchaseDraft,
  purchaseBody,
  purchaseDraft,
  purchaseOf,
  UNDO_FAILED,
  undoLine,
} from "@/lib/purchases";
import { COMMON_ZONES, OTHER_ZONES } from "@/lib/time-zones";
import { trackingOf } from "@/lib/trip-board";
import styles from "./purchases.module.css";
import { Sheet } from "./sheets";
import shared from "./trip-detail.module.css";
import { useNow } from "./use-now";

/** The button a side is marked and undone with has one id, so focus has somewhere to return to either way. */
export const purchaseButtonId = (kind: PurchaseKind) => `purchase-${kind}`;
export const DEADLINE_BUTTON_ID = "cancellation-deadline";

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
      step: "mark";
      kind: PurchaseKind;
      /** What the opened sellers asked, over the tracked price. */
      paid?: number;
      /** The last free day on the opened hotel's listing. A hint beside the form. */
      listed?: string | null;
    }
  | { step: "deadline" }
  | { step: "remove" }
  | { step: "undo"; kind: PurchaseKind };

interface Problem {
  field: string | null;
  message: string;
}

/** The server's own words for a refusal, or ours. */
function refusal(err: unknown, otherwise: string): string {
  return (err instanceof ApiError && err.detail) || otherwise;
}

const isType = (err: unknown, type: string) =>
  err instanceof ApiError && (err.type?.endsWith(`/${type}`) ?? false);

function Switch({
  label,
  hint,
  checked,
  onChange,
}: Readonly<{
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}>) {
  const id = useId();
  return (
    <div className={styles.toggle}>
      <label htmlFor={id}>
        {label}
        {hint && <small id={`${id}-hint`}>{hint}</small>}
      </label>
      <button
        type="button"
        id={id}
        role="switch"
        className={styles.switch}
        aria-label={label}
        aria-checked={checked}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onClick={() => onChange(!checked)}
      />
    </div>
  );
}

function Field({
  label,
  children,
}: Readonly<{ label: string; children: ReactNode }>) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child
    <label className={styles.field}>
      {label}
      {children}
    </label>
  );
}

/** Until when the hotel can be cancelled, as its receipt says, and what the reminders would be. */
function CutoffFields({
  id,
  draft,
  saved,
  listed,
  channels,
  wrong,
  onChange,
}: Readonly<{
  id: string;
  draft: CutoffDraft;
  saved: HotelCancellation | null;
  listed: string | null;
  channels: TripDetail["reminder_channels"];
  wrong: string | null;
  onChange: (draft: CutoffDraft) => void;
}>) {
  const now = useNow();
  const reading = readCutoff(draft, now, saved);
  const days = cutoffDays(now);
  const reach = channelWords(channels);
  const set = (change: Partial<CutoffDraft>) =>
    onChange({ ...draft, ...change });
  const field = (name: CutoffField) => ({
    id: `${id}-${name}`,
    "aria-invalid": wrong === name || undefined,
    "aria-describedby": wrong === name ? `${id}-problem` : undefined,
  });
  const moments =
    reading.state === "twice"
      ? reading.moments
      : reading.state === "ready" && reading.moments.length > 1
        ? reading.moments
        : null;
  return (
    <>
      <p className={styles.hint}>{listingHint(listed)}</p>
      <div className={styles.pair}>
        <Field label="Cutoff date">
          <input
            {...field("date")}
            type="date"
            min={days.min}
            max={days.max}
            value={draft.date}
            onChange={(e) => set({ date: e.target.value, repeated: "" })}
          />
        </Field>
        <Field label="Cutoff time">
          <input
            {...field("time")}
            type="time"
            value={draft.time}
            onChange={(e) =>
              set({ time: e.target.value.slice(0, 5), repeated: "" })
            }
          />
        </Field>
      </div>
      <Field label="Property time zone">
        <select
          {...field("timeZone")}
          value={draft.timeZone}
          onChange={(e) => set({ timeZone: e.target.value, repeated: "" })}
        >
          <option value="">Choose hotel time zone</option>
          {draft.timeZone &&
            !COMMON_ZONES.includes(draft.timeZone) &&
            !OTHER_ZONES.includes(draft.timeZone) && (
              <option value={draft.timeZone}>
                {zoneLabel(draft.timeZone)}
              </option>
            )}
          <optgroup label="Common">
            {COMMON_ZONES.map((zone) => (
              <option key={zone} value={zone}>
                {zoneLabel(zone)}
              </option>
            ))}
          </optgroup>
          <optgroup label="All time zones">
            {OTHER_ZONES.map((zone) => (
              <option key={zone} value={zone}>
                {zoneLabel(zone)}
              </option>
            ))}
          </optgroup>
        </select>
      </Field>
      {moments && (
        <Field label="This time occurs twice. Which one?">
          <select
            {...field("repeated")}
            value={draft.repeated}
            onChange={(e) => set({ repeated: e.target.value as Repeated | "" })}
          >
            <option value="">Choose an occurrence</option>
            <option value="first">
              First · {formatMoment(moments[0], now, draft.timeZone)}
            </option>
            <option value="second">
              Second · {formatMoment(moments[1], now, draft.timeZone)}
            </option>
          </select>
        </Field>
      )}
      <Switch
        label="Remind me 72h and 24h before"
        hint={reach ? `${reach} · ${ownClock()}` : NO_CHANNEL}
        checked={draft.remind}
        onChange={(remind) => set({ remind })}
      />
      <div role="status" data-testid="reminder-preview">
        {reading.state === "incomplete" && draft.remind && (
          <p className={styles.hint}>
            Enter all three receipt details to see reminder times.
          </p>
        )}
        {reading.state === "refused" && (
          <p className={styles.warn}>{reading.message}</p>
        )}
        {reading.state === "ready" && (
          <div className={styles.preview}>
            <b>{formatMoment(reading.at, now, draft.timeZone)} · Hotel time</b>
            {reading.reminders.map(({ hoursBefore, dueAt }) => (
              <div key={hoursBefore} className={shared.pair}>
                <span>{hoursBefore}h before</span>
                <b>{formatMoment(dueAt, now)}</b>
              </div>
            ))}
            {reading.note && <small>{reading.note}</small>}
          </div>
        )}
      </div>
    </>
  );
}

/** The purchase, and its deadline, that a form is about. */
const seenOf = (trip: TripDetail, kind: PurchaseKind) => ({
  purchase: purchaseOf(trip.purchases, kind),
  saved: trip.hotel_cancellation ?? null,
});
const CHANGED =
  "This deadline was changed somewhere else. Check it, then save again.";

const ICONS = { flight: Plane, hotel: BedDouble };

/**
 * Everything about a purchase, in one dialog that changes its content: marking a side as
 * bought, a booked hotel's cancellation deadline, and undoing either. It saves by itself
 * and reads the trip again before it closes, so focus returns to what the page shows then.
 */
export function PurchaseSheet({
  trip,
  forSale: offered,
  deadlines,
  request,
  onReload,
  onClose,
}: Readonly<{
  trip: TripDetail;
  /** The sides still tracked. */
  forSale: Partial<Record<PurchaseKind, SideForSale>>;
  /** Whether a new deadline can be saved. One already saved can always be changed. */
  deadlines: boolean;
  request: PurchaseRequest;
  /** Read the trip again. Null when that failed. */
  onReload: () => Promise<TripDetail | null>;
  onClose: () => void;
}>) {
  const id = useId();
  // As it was when this opened: prices that land meanwhile don't change what is being typed.
  const [forSale] = useState(offered);
  const [step, setStep] = useState(request.step);
  const [kind, setKind] = useState<PurchaseKind>(
    request.step === "mark" || request.step === "undo" ? request.kind : "hotel",
  );
  // What this form was filled from. The trip can be read again while it is open, and a newer
  // deadline must be refused by the server and shown, never replaced by what was typed before it.
  const [seen, setSeen] = useState(() => seenOf(trip, kind));
  const { purchase, saved } = seen;
  const [bought, setBought] = useState<
    Partial<Record<PurchaseKind, PurchaseDraft>>
  >({});
  const [includes, setIncludes] = useState(false);
  const [cutoff, setCutoff] = useState(() => cutoffDraft(saved));
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  // Closed while saving: what was asked still happens, but this is no longer here to close.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  useEffect(() => {
    if (problem?.field) document.getElementById(problem.field)?.focus();
  }, [problem]);

  const side = forSale[kind];
  const draft =
    bought[kind] ??
    purchaseDraft(
      {
        label: side?.name,
        price:
          (request.step === "mark" && request.kind === kind
            ? request.paid
            : null) ?? side?.price,
      },
      new Date(),
    );

  const change = (next: Partial<PurchaseDraft>) => {
    setProblem(null);
    setBought({ ...bought, [kind]: { ...draft, ...next } });
  };
  const changeCutoff = (next: CutoffDraft) => {
    setProblem(null);
    setCutoff(next);
  };
  const go = (next: PurchaseRequest["step"]) => {
    setProblem(null);
    setStep(next);
  };
  const close = () => open.current && onClose();
  /** In the form, or on the page once the form is gone. */
  const say = (message: string) => {
    if (open.current) setProblem({ field: null, message });
    else toast.error(message);
  };

  /** Send it, then show what the server has. `refused` answers whether it dealt with the refusal itself. */
  const send = async (
    call: () => Promise<unknown>,
    done: string,
    failed: string,
    refused: (err: unknown) => Promise<boolean>,
    // Buying or undoing changes what the price alert watches. A deadline doesn't.
    movesAlert = true,
  ) => {
    setProblem(null);
    setBusy(true);
    try {
      await call();
      const fresh = await onReload();
      toast.success(done, {
        description:
          (movesAlert && fresh?.alert_adjustment?.reason) || undefined,
      });
      close();
    } catch (err) {
      if (!(await refused(err))) say(refusal(err, failed));
    } finally {
      setBusy(false);
    }
  };

  /** The trip changed elsewhere, so this form is about nothing: show the trip as it is. */
  const giveUp = async (err: unknown, otherwise: string) => {
    toast.error(refusal(err, otherwise));
    await onReload();
    close();
    return true;
  };

  /** The deadline typed, ready to send. Null when something is missing, which it then says. */
  const readDeadline = (revision: string | null) => {
    const reading = readCutoff(cutoff, Date.now(), saved);
    const wrong = cutoffProblem(reading);
    if (!wrong) return cutoffBody(cutoff, reading, revision);
    setProblem({ field: `${id}-${wrong.field}`, message: wrong.message });
    return null;
  };

  const mark = (event: FormEvent) => {
    event.preventDefault();
    const errors = draftErrors(draft, new Date());
    const first = (["label", "price", "purchasedOn"] as const).find(
      (field) => errors[field],
    );
    if (first) {
      setProblem({ field: `${id}-${first}`, message: errors[first] ?? "" });
      return;
    }
    const withDeadline = kind === "hotel" && includes;
    const cancellation = withDeadline ? readDeadline(null) : null;
    if (withDeadline && !cancellation) return;
    void send(
      () =>
        api.trips.markBought(
          trip.id,
          purchaseBody(kind, draft, side?.offerKey, cancellation),
        ),
      BOUGHT_COPY[kind].marked,
      MARK_FAILED,
      async (err) =>
        err instanceof ApiError &&
        closesMarkForm(err) &&
        !isType(err, "cancellation-reminders-off") &&
        giveUp(err, MARK_FAILED),
    );
  };

  /** A deadline changed in another tab: start again from that one, and say so. */
  const startOver = async (err: unknown, otherwise: string) => {
    if (err instanceof ApiError && err.status === 404)
      return giveUp(err, otherwise);
    if (!isType(err, "cancellation-changed")) return false;
    const fresh = await onReload();
    // Not read: keep what was typed, and say what the server said.
    if (!fresh) return false;
    setSeen(seenOf(fresh, "hotel"));
    setCutoff(cutoffDraft(fresh.hotel_cancellation));
    setStep("deadline");
    say(CHANGED);
    return true;
  };

  const saveDeadline = (event: FormEvent) => {
    event.preventDefault();
    if (!purchase) return;
    const body = readDeadline(
      saved?.revision ?? purchase.cancellation_revision ?? null,
    );
    if (!body) return;
    void send(
      () => api.trips.saveCancellation(trip.id, purchase.id, body),
      "Deadline saved",
      DEADLINE_FAILED,
      (err) => startOver(err, DEADLINE_FAILED),
      false,
    );
  };

  const removeDeadline = () => {
    if (!purchase || !saved) return;
    void send(
      () => api.trips.removeCancellation(trip.id, purchase.id, saved.revision),
      "Deadline removed",
      REMOVE_FAILED,
      (err) => startOver(err, REMOVE_FAILED),
      false,
    );
  };

  const undo = (gone: Purchase) =>
    void send(
      () => api.trips.undoPurchase(trip.id, gone.id),
      "Purchase removed",
      UNDO_FAILED,
      async (err) =>
        err instanceof ApiError &&
        err.status === 404 &&
        giveUp(err, UNDO_FAILED),
    );

  const field = (name: keyof PurchaseDraft) => {
    const wrong = problem?.field === `${id}-${name}`;
    return {
      id: `${id}-${name}`,
      value: draft[name],
      "aria-invalid": wrong || undefined,
      "aria-describedby": wrong ? `${id}-problem` : undefined,
      onChange: (e: { target: { value: string } }) =>
        change({ [name]: e.target.value }),
    };
  };
  const wrongCutoff = problem?.field?.startsWith(`${id}-`)
    ? problem.field.slice(id.length + 1)
    : null;
  const cutoffFields = (
    <CutoffFields
      id={id}
      draft={cutoff}
      saved={saved}
      listed={request.step === "mark" ? (request.listed ?? null) : null}
      channels={trip.reminder_channels}
      wrong={wrongCutoff}
      onChange={changeCutoff}
    />
  );
  const problemLine = (
    <p id={`${id}-problem`} role="alert" className={shared.error}>
      {problem?.message}
    </p>
  );
  const intro = (name: string | null | undefined) => (
    <div className={styles.intro}>
      {name && <strong>{soldName(kind, name)}</strong>}
      <span>{sideFacts(trip, kind)}</span>
    </div>
  );
  const opener =
    step === "deadline" || step === "remove"
      ? DEADLINE_BUTTON_ID
      : purchaseButtonId(kind);

  if (step === "undo" || step === "remove") {
    const undoing = step === "undo";
    return (
      <Sheet
        title={undoing ? "Undo purchase?" : "Remove deadline?"}
        opener={opener}
        onClose={onClose}
      >
        <p>
          {undoing
            ? undoLine(kind, trackingOf(trip.status))
            : "This also removes upcoming reminders. Your hotel stays marked as bought."}
        </p>
        {problemLine}
        <button
          type="button"
          className={shared.save}
          disabled={busy}
          onClick={() =>
            undoing ? purchase && undo(purchase) : removeDeadline()
          }
        >
          {undoing ? "Undo purchase" : "Remove deadline"}
        </button>
        <button
          type="button"
          className={`${shared.quiet} ${styles.other}`}
          disabled={busy}
          onClick={() => (undoing ? onClose() : go("deadline"))}
        >
          {undoing ? "Keep receipt" : "Keep deadline"}
        </button>
      </Sheet>
    );
  }

  if (step === "deadline") {
    return (
      <Sheet
        title="Cancellation deadline"
        opener={opener}
        wide
        onClose={onClose}
      >
        <form noValidate className={styles.form} onSubmit={saveDeadline}>
          {intro(purchase?.label)}
          {cutoffFields}
          {saved && (
            <p className={styles.footnote}>
              Changes replace any scheduled reminders.
            </p>
          )}
          {problemLine}
          <button type="submit" className={shared.save} disabled={busy}>
            Save deadline
          </button>
          {saved && (
            <button
              type="button"
              className={`${shared.quiet} ${styles.other}`}
              disabled={busy}
              onClick={() => go("remove")}
            >
              Remove deadline and reminders
            </button>
          )}
        </form>
      </Sheet>
    );
  }

  const tabs = PURCHASE_KINDS.filter(
    (each) => forSale[each] || purchaseOf(trip.purchases, each),
  );
  return (
    <Sheet title="Mark as bought" opener={opener} wide onClose={onClose}>
      <form noValidate className={styles.form} onSubmit={mark}>
        {intro(side?.name)}
        {tabs.length > 1 && (
          <fieldset className={styles.tabs} aria-label="What you bought">
            {tabs.map((each) => {
              const Icon = ICONS[each];
              return (
                <button
                  key={each}
                  type="button"
                  aria-pressed={each === kind}
                  disabled={busy || !forSale[each]}
                  onClick={() => {
                    setProblem(null);
                    setKind(each);
                  }}
                >
                  <Icon size={20} aria-hidden="true" />
                  {BOUGHT_COPY[each].tab}
                </button>
              );
            })}
          </fieldset>
        )}
        {!side?.name && (
          <Field label={kind === "flight" ? "Which flights" : "Which hotel"}>
            <input {...field("label")} maxLength={200} autoComplete="off" />
          </Field>
        )}
        <div className={styles.pair}>
          <Field label="Total paid · USD">
            <input {...field("price")} inputMode="decimal" autoComplete="off" />
          </Field>
          <Field label="Purchase date">
            <input
              {...field("purchasedOn")}
              type="date"
              min="2020-01-01"
              max={localIsoDate(new Date())}
            />
          </Field>
        </div>
        {kind === "hotel" && deadlines && (
          <div className={styles.cut}>
            <Switch
              label="Free cancellation"
              hint={includes ? undefined : "Save a deadline from your receipt"}
              checked={includes}
              onChange={(on) => {
                setProblem(null);
                setIncludes(on);
              }}
            />
            {includes && cutoffFields}
          </div>
        )}
        <p className={styles.footnote}>
          {marksLine(
            PURCHASE_KINDS.filter((each) => each !== kind && forSale[each]),
          )}
        </p>
        {problemLine}
        <button type="submit" className={shared.save} disabled={busy}>
          {BOUGHT_COPY[kind].open}
        </button>
      </form>
    </Sheet>
  );
}
