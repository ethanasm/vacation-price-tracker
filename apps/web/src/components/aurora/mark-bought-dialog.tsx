"use client";

import { useId, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { PurchaseKind } from "@/lib/api";
import { PURCHASE_COPY, draftErrors, localIsoDate, type PurchaseDraft } from "@/lib/purchases";
import styles from "./mark-bought-dialog.module.css";

/** What the trip page asks to mark: the side, and the draft it starts from. */
export interface MarkBoughtRequest {
  kind: PurchaseKind;
  draft: PurchaseDraft;
  /** The pick's server `stable_key`, sent with the purchase; not shown. */
  offerKey?: string | null;
}

type Field = keyof PurchaseDraft;

/**
 * The request the dialog shows: the current one, or while it closes (request
 * back to null) the last one, so the content doesn't blank during the close
 * animation. `key` changes with each new request, so every open starts a
 * fresh form.
 */
export function useLastRequest(request: MarkBoughtRequest | null): {
  request: MarkBoughtRequest | null;
  key: number;
} {
  const [shown, setShown] = useState({ request, key: 0 });
  if (request !== null && request !== shown.request) {
    const next = { request, key: shown.key + 1 };
    setShown(next);
    return next;
  }
  return shown;
}

function MarkBoughtForm({
  request,
  isSubmitting,
  onSubmit,
}: Readonly<{
  request: MarkBoughtRequest;
  isSubmitting: boolean;
  onSubmit: (kind: PurchaseKind, draft: PurchaseDraft) => void;
}>) {
  const id = useId();
  const copy = PURCHASE_COPY[request.kind];
  const [draft, setDraft] = useState<PurchaseDraft>(request.draft);
  // Errors show once a field is left, or for every field once submit is tried.
  const [touched, setTouched] = useState<ReadonlySet<Field>>(() => new Set());
  const [submitted, setSubmitted] = useState(false);
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const errors = draftErrors(draft, today);

  const touch = (field: Field) => setTouched((prev) => (prev.has(field) ? prev : new Set(prev).add(field)));
  const shownError = (field: Field) => (submitted || touched.has(field) ? errors[field] : undefined);
  const errorId = (field: Field) => `${id}-${field}-error`;
  /** The input's validity attributes and handlers. */
  const fieldProps = (field: Field) => {
    const error = shownError(field);
    return {
      id: `${id}-${field}`,
      value: draft[field],
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDraft({ ...draft, [field]: e.target.value }),
      onBlur: () => touch(field),
      "aria-invalid": error !== undefined,
      "aria-describedby": error ? errorId(field) : undefined,
    };
  };
  const errorLine = (field: Field) => {
    const error = shownError(field);
    return error ? (
      <p id={errorId(field)} className={styles.error}>
        {error}
      </p>
    ) : null;
  };

  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setSubmitted(true);
        if (Object.keys(errors).length === 0) onSubmit(request.kind, draft);
      }}
    >
      <AlertDialogHeader>
        <AlertDialogTitle>{copy.title}</AlertDialogTitle>
      </AlertDialogHeader>
      <div className={styles.fields}>
        <div className={styles.field}>
          <Label htmlFor={`${id}-label`}>{copy.field}</Label>
          <Input maxLength={200} {...fieldProps("label")} />
          {errorLine("label")}
        </div>
        <div className={styles.row}>
          <div className={styles.field}>
            <Label htmlFor={`${id}-price`}>Paid</Label>
            <Input inputMode="decimal" {...fieldProps("price")} />
            {errorLine("price")}
          </div>
          <div className={styles.field}>
            <Label htmlFor={`${id}-purchasedOn`}>Date</Label>
            <Input type="date" min="2020-01-01" max={localIsoDate(tomorrow)} {...fieldProps("purchasedOn")} />
            {errorLine("purchasedOn")}
          </div>
        </div>
      </div>
      <AlertDialogFooter>
        <AlertDialogCancel type="button" disabled={isSubmitting}>
          Cancel
        </AlertDialogCancel>
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Check className="h-4 w-4" aria-hidden="true" strokeWidth={3} />
          )}
          {copy.submit}
        </Button>
      </AlertDialogFooter>
    </form>
  );
}

/**
 * Mark the trip's flights or hotel as bought. Starts from the current pick's
 * name and price, dated today; all three are editable. Open while `request`
 * is set.
 */
export function MarkBoughtDialog({
  request,
  isSubmitting,
  onCancel,
  onSubmit,
}: Readonly<{
  request: MarkBoughtRequest | null;
  isSubmitting: boolean;
  onCancel: () => void;
  onSubmit: (kind: PurchaseKind, draft: PurchaseDraft) => void;
}>) {
  const shown = useLastRequest(request);
  return (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onCancel();
      }}
    >
      <AlertDialogContent aria-describedby={undefined}>
        {shown.request && (
          <MarkBoughtForm
            key={shown.key}
            request={shown.request}
            isSubmitting={isSubmitting}
            onSubmit={onSubmit}
          />
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
