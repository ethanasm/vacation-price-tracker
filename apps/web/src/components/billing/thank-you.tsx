"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "../../context/AuthContext";
import { api } from "../../lib/api";
import { thankYou, type ThankYouText } from "../../lib/plan";
import { expectsThanks, forgetThanks } from "../../lib/thanks";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog";

/** Shown once, on the first page that opens after subscribing. Mobile twin: components/thank-you.tsx. */
export function ThankYou() {
  const { user } = useAuth();
  const pathname = usePathname();
  const [text, setText] = useState<ThankYouText | null>(null);
  const [open, setOpen] = useState(false);
  const openFor = user && !user.locked ? user.id : null;

  useEffect(() => {
    if (!openFor || !expectsThanks(openFor)) return;
    let left = false;
    api.billing.plan().then(
      (plan) => {
        if (left) return;
        forgetThanks();
        const thanks = thankYou(plan, Date.now());
        setText(thanks);
        setOpen(thanks !== null);
      },
      () => {
        // The next page asks again.
      },
    );
    return () => {
      left = true;
    };
  }, [openFor, pathname]);

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent className="w-[calc(100%-2rem)] max-w-md rounded-[var(--wf-radius-panel)]">
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle>{text?.title}</AlertDialogTitle>
          <AlertDialogDescription className="text-[var(--wf-ink)]">{text?.next}</AlertDialogDescription>
          <p className="text-[15px] text-[var(--wf-muted)]">{text?.where}</p>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction>Done</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
