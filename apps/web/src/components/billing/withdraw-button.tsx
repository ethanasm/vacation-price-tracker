"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ApiError, api } from "../../lib/api";
import { planDate } from "../../lib/plan";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

interface WithdrawButtonProps {
  until: string;
  isTrial: boolean;
  onWithdrawn: () => void;
}

/** The right to withdraw in the EU and the UK. The law sets the steps: a labelled button, one confirmation, an email. */
export function WithdrawButton({ until, isTrial, onWithdrawn }: Readonly<WithdrawButtonProps>) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);

  const withdraw = async () => {
    setSending(true);
    try {
      await api.billing.withdraw();
      setOpen(false);
      toast.success("You withdrew from your subscription", { description: "We sent you an email that confirms it." });
      onWithdrawn();
    } catch (error) {
      const reason = error instanceof ApiError ? error.detail : null;
      toast.error("The withdrawal didn't go through", { description: reason ?? "Please try again in a minute." });
    }
    setSending(false);
  };

  return (
    <div className="flex basis-full flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p className="min-w-0 flex-1 basis-64 text-[13px] text-[var(--wf-muted)]">
        Changed your mind? You can withdraw until {planDate(until, Date.now(), { timeZone: "UTC" })}
        {isTrial ? "." : " and get your last payment back."}
      </p>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        Withdraw from contract here
      </Button>
      <AlertDialog open={open} onOpenChange={(next) => !sending && setOpen(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Withdraw from your subscription?</AlertDialogTitle>
            <AlertDialogDescription>
              It ends right away and the app locks. Your trips and their price history are saved.{" "}
              {isTrial ? "You haven't been charged, and won't be." : "You get your last payment back in full."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={sending}>Keep it</AlertDialogCancel>
            <Button variant="destructive-solid" onClick={withdraw} disabled={sending}>
              {sending ? "Withdrawing…" : "Confirm withdrawal"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
