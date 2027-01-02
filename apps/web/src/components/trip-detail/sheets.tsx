"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { ChevronRight, X } from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  type AlertPrefs,
  alertDraft,
  alertEditProblem,
  alertFieldLabel,
  alertPrefs,
  parseAlertPrice,
} from "@/lib/alert-line";
import type { TripDetail } from "@/lib/api";
import { type BudgetLine, EXTRAS_NOTE } from "@/lib/bought";
import { formatPrice } from "@/lib/format";
import { formatMoney } from "@/lib/purchases";
import { quote } from "@/lib/trip-board";
import styles from "./trip-detail.module.css";

export type SheetName =
  "more" | "alert" | "schedule" | "rename" | "delete";

/** A bottom sheet on a phone, a small dialog on anything wider. Closing it gives focus back to `opener`. */
export function Sheet({
  title,
  opener,
  wide = false,
  scrollTitleWhenNarrow = false,
  onClose,
  children,
}: Readonly<{
  title: string;
  opener: string;
  /** More room on a large screen, for a form with pairs of fields. */
  wide?: boolean;
  scrollTitleWhenNarrow?: boolean;
  onClose: () => void;
  children: ReactNode;
}>) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.veil} />
        <Dialog.Content
          className={`${styles.sheet} ${wide ? styles.wide : ""} ${scrollTitleWhenNarrow ? styles.reflowTitle : ""}`}
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            document.getElementById(opener)?.focus({ preventScroll: true });
          }}
        >
          <div className={styles.sheetHead}>
            <Dialog.Title className={styles.sheetTitle}>{title}</Dialog.Title>
            <Dialog.Close className={styles.close} aria-label="Close">
              <X size={21} aria-hidden="true" />
            </Dialog.Close>
          </div>
          <SheetBody>{children}</SheetBody>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * An error that appears above the buttons pushes them down, off a small screen. So the button
 * in use is scrolled back into view: the focused one, or the last one pressed, because Safari
 * doesn't focus a button that is tapped. Focus itself never moves.
 */
function SheetBody({ children }: Readonly<{ children: ReactNode }>) {
  const body = useRef<HTMLDivElement>(null);
  const pressed = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const element = body.current;
    if (!element) return;
    // New, or already there and only now given its words. An empty one moves nothing.
    const isAlert = (node: Node) => {
      const inside = node instanceof Element ? node.querySelector('[role="alert"]') : null;
      const around = (node instanceof Element ? node : node.parentElement)?.closest('[role="alert"]');
      return Boolean((around ?? inside)?.textContent);
    };
    const observer = new MutationObserver((changes) => {
      const said = changes.some(({ addedNodes, target, type }) =>
        type === "characterData" ? isAlert(target) : Array.from(addedNodes).some(isAlert),
      );
      if (!said) return;
      const focused = document.activeElement;
      const nowhere = focused === document.body || focused?.matches('[role="dialog"]');
      const inUse = nowhere ? pressed.current : focused;
      if (inUse instanceof HTMLButtonElement && element.contains(inUse)) inUse.scrollIntoView({ block: "nearest" });
    });
    observer.observe(element, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={body}
      className={styles.sheetBody}
      onClickCapture={(event) => {
        pressed.current = (event.target as Element).closest("button");
      }}
    >
      {children}
    </div>
  );
}

export interface MenuEntry {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
}

export function MenuSheet({ entries }: Readonly<{ entries: MenuEntry[] }>) {
  return entries.map(({ label, onPress, disabled, danger }) => (
    <button
      key={label}
      type="button"
      className={`${styles.menuItem} ${danger ? styles.danger : ""}`}
      disabled={disabled}
      onClick={onPress}
    >
      {label}
      <ChevronRight size={18} aria-hidden="true" />
    </button>
  ));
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
}: Readonly<{
  trip: TripDetail;
  /** The watched price today, in words. */
  now: string;
  covers: string;
  onSave: (prefs: AlertPrefs) => Promise<boolean>;
  onClose: () => void;
}>) {
  const fieldId = useId();
  const errorId = useId();
  const [draft, setDraft] = useState(() => alertDraft(trip));
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const open = useRef(true);
  const save = async (prefs: AlertPrefs) => {
    setSaving(true);
    const saved = await onSave(prefs);
    setSaving(false);
    if (saved && open.current) onClose();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const price = parseAlertPrice(draft.price);
    if (price === null) setProblem(alertEditProblem(draft.price));
    else void save(alertPrefs(draft, { kind: "below", price }));
  };
  return (
    <form
      onSubmit={submit}
      noValidate
      data-testid="alert-editor"
      ref={(form) => {
        open.current = form !== null;
      }}
    >
      <p aria-live="polite">
        {trip.name} · {now}
      </p>
      <label htmlFor={fieldId}>
        {draft.type === "trip_total"
          ? "Alert me at or below"
          : alertFieldLabel(draft.type)}
      </label>
      <div className={styles.field}>
        <span aria-hidden="true">$</span>
        <input
          id={fieldId}
          inputMode="decimal"
          autoComplete="off"
          // biome-ignore lint/a11y/noAutofocus: opened by the user's own press on the alert
          autoFocus
          value={draft.price}
          aria-invalid={problem !== null}
          aria-describedby={problem ? errorId : undefined}
          onChange={(event) => {
            setDraft({ ...draft, price: event.target.value });
            setProblem(null);
          }}
        />
      </div>
      {problem && (
        <p id={errorId} role="alert" className={styles.error}>
          {problem}
        </p>
      )}
      <p>{covers}</p>
      {trip.alert_adjustment?.reason && <p>{trip.alert_adjustment.reason}</p>}
      {trip.alert_blocked && (
        <p data-testid="alert-blocked">{trip.alert_blocked}</p>
      )}
      <button type="submit" className={styles.save} disabled={saving}>
        Save alert
      </button>
      <div className={styles.choices}>
        <button
          type="button"
          className={styles.quiet}
          disabled={saving}
          onClick={() => void save(alertPrefs(draft, { kind: "any" }))}
        >
          Alert on any drop instead
        </button>
        {trip.alert && (
          <button
            type="button"
            className={styles.quiet}
            disabled={saving}
            onClick={() => void save(alertPrefs(draft, { kind: "off" }))}
          >
            Turn off
          </button>
        )}
      </div>
    </form>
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
}: Readonly<{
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
}>) {
  return (
    <div className={styles.receipt}>
      <p>{about}</p>
      {lines.map(({ label, amount }) => (
        <div key={label} className={styles.pair}>
          <span>{label}</span>
          <b>{amount === null ? "No price" : quote(amount, cents)}</b>
        </div>
      ))}
      {lines.length > 0 && (
        <>
          <hr />
          <div
            className={`${styles.pair} ${styles.sum}`}
            data-testid="bill-total"
          >
            <span>Tracked price</span>
            <b>{total === null ? "No total" : quote(total, cents)}</b>
          </div>
          <small>{follows}</small>
        </>
      )}
      {(extras.length > 0 || paid.length > 0) && (
        <div className={styles.extras}>
          {paid.map(({ label, amount }) => (
            <div key={label} className={styles.pair}>
              <span>{label}</span>
              <b>{amount}</b>
            </div>
          ))}
          {paid.length > 0 && <small>{paidNote}</small>}
          {extras.map(({ label, amount }) => (
            <div key={label} className={styles.pair}>
              <span>{label}</span>
              <b>{formatPrice(amount)}</b>
            </div>
          ))}
          {estimate !== null && (
            <>
              <hr />
              <div className={styles.pair}>
                <span>Estimated total</span>
                <b>{formatMoney(estimate)}</b>
              </div>
            </>
          )}
          {extras.length > 0 && (
            <small>
              {EXTRAS_NOTE}
            </small>
          )}
        </div>
      )}
    </div>
  );
}

export function RenameSheet({
  name,
  onSave,
}: Readonly<{ name: string; onSave: (name: string) => Promise<void> }>) {
  const fieldId = useId();
  const [text, setText] = useState(name);
  const [saving, setSaving] = useState(false);
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        if (!text.trim()) return;
        setSaving(true);
        await onSave(text.trim());
        setSaving(false);
      }}
    >
      <label htmlFor={fieldId}>Trip name</label>
      <input
        id={fieldId}
        className={styles.text}
        value={text}
        required
        maxLength={100}
        onChange={(event) => setText(event.target.value)}
      />
      <button
        type="submit"
        className={styles.save}
        disabled={saving || !text.trim()}
      >
        Save name
      </button>
    </form>
  );
}
