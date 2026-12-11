"use client";

import { useId, useState } from "react";
import { Loader2 } from "lucide-react";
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
import {
  PURCHASE_COPY,
  draftError,
  localIsoDate,
  type PurchaseDraft,
} from "@/lib/purchases";
import styles from "./mark-bought-dialog.module.css";

/** What the trip page asks to mark: the side, and the draft it starts from. */
export interface MarkBoughtRequest {
  kind: PurchaseKind;
  draft: PurchaseDraft;
  /** The pick's server `stable_key`, sent with the purchase; not shown. */
  offerKey?: string | null;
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
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const error = draftError(draft, today);

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (error === null) onSubmit(request.kind, draft);
      }}
    >
      <AlertDialogHeader>
        <AlertDialogTitle>{copy.title}</AlertDialogTitle>
      </AlertDialogHeader>
      <div className={styles.fields}>
        <div className={styles.field}>
          <Label htmlFor={`${id}-label`}>{copy.field}</Label>
          <Input
            id={`${id}-label`}
            value={draft.label}
            maxLength={200}
            onChange={(e) => setDraft({ ...draft, label: e.target.value })}
          />
        </div>
        <div className={styles.row}>
          <div className={styles.field}>
            <Label htmlFor={`${id}-price`}>Paid</Label>
            <Input
              id={`${id}-price`}
              inputMode="decimal"
              value={draft.price}
              onChange={(e) => setDraft({ ...draft, price: e.target.value })}
            />
          </div>
          <div className={styles.field}>
            <Label htmlFor={`${id}-date`}>Date</Label>
            <Input
              id={`${id}-date`}
              type="date"
              min="2020-01-01"
              max={localIsoDate(tomorrow)}
              value={draft.purchasedOn}
              onChange={(e) =>
                setDraft({ ...draft, purchasedOn: e.target.value })
              }
            />
          </div>
        </div>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
      </div>
      <AlertDialogFooter>
        <AlertDialogCancel type="button" disabled={isSubmitting}>
          Cancel
        </AlertDialogCancel>
        <Button type="submit" disabled={error !== null || isSubmitting}>
          {isSubmitting && (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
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
  return (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onCancel();
      }}
    >
      <AlertDialogContent aria-describedby={undefined}>
        {request && (
          <MarkBoughtForm
            key={request.kind}
            request={request}
            isSubmitting={isSubmitting}
            onSubmit={onSubmit}
          />
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
