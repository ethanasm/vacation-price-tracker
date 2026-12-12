import { Check, Undo2 } from "lucide-react";
import type { Purchase } from "@/lib/api";
import { purchaseRecordLine } from "@/lib/purchases";
import { Pictogram } from "@/components/ui/pictogram";
import styles from "./purchase-record.module.css";

/**
 * One bought side: `Flights bought Dec 10 · $512 · UA1809 / UA1810` with an
 * Undo button. Shown on the trip page and, in place of the tracking switch,
 * on the edit page.
 */
export function PurchaseRecord({
  purchase,
  onUndo,
  isUndoing = false,
}: Readonly<{
  purchase: Purchase;
  onUndo: (purchase: Purchase) => void;
  isUndoing?: boolean;
}>) {
  const line = purchaseRecordLine(purchase);
  return (
    <div
      className={styles.record}
      data-testid={`purchase-record-${purchase.kind}`}
    >
      <Pictogram icon={Check} tone="go" size="sm" />
      <span className={styles.line}>{line}</span>
      <button
        type="button"
        className={styles.undo}
        data-testid={`purchase-undo-${purchase.kind}`}
        aria-label={`Undo: ${line}`}
        disabled={isUndoing}
        onClick={() => onUndo(purchase)}
      >
        <Undo2 className={styles.undoIcon} aria-hidden="true" />
        Undo
      </button>
    </div>
  );
}
