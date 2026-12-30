"use client";

import { useEffect, useRef, useState } from "react";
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
  const done = useRef<HTMLButtonElement>(null);
  // Not over the page that is still asking Stripe.
  const openFor = user && !user.locked && pathname !== "/trips/subscribed" ? user.id : null;

  useEffect(() => {
    if (!openFor || !expectsThanks(openFor)) return;
    let left = false;
    api.billing.plan().then(
      (plan) => {
        if (left) return;
        forgetThanks();
        // Bought on an iPhone instead: the app there has said it.
        const thanks = plan.store === "stripe" ? thankYou(plan, Date.now()) : null;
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
      <AlertDialogContent
        className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-[var(--wf-radius-panel)]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          done.current?.focus();
        }}
      >
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle>{text?.title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="grid gap-2">
              <p className="text-[var(--wf-ink)]">{text?.next}</p>
              <p>{text?.where}</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction ref={done}>Done</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
