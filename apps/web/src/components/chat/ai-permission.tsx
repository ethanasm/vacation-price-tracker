"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { AI_SHARING } from "@/lib/ai-sharing";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Pictogram } from "../ui/pictogram";

/**
 * Asks before anything goes to the AI companies, in place of the conversation.
 * `refused` is a "no" given earlier: it says so, and asks again only on request.
 */
export function AiPermission({
  refused,
  onAnswer,
}: Readonly<{ refused: boolean; onAnswer: (allowed: boolean) => Promise<void> }>) {
  const [reconsidering, setReconsidering] = useState(false);
  const [saving, setSaving] = useState(false);

  // Each answer replaces the button that had focus: move it to what took its place.
  const regionRef = useRef<HTMLElement>(null);
  const asking = !refused || reconsidering;
  const wasAskingRef = useRef(asking);
  useEffect(() => {
    if (wasAskingRef.current === asking) return;
    wasAskingRef.current = asking;
    regionRef.current?.focus();
  }, [asking]);

  const answer = async (allowed: boolean) => {
    setSaving(true);
    try {
      await onAnswer(allowed);
      setReconsidering(false);
    } catch {
      toast.error(AI_SHARING.saveFailed, { description: "Please try again." });
      // Turning the pressed button off while saving took focus out of the panel.
      regionRef.current?.focus();
    } finally {
      setSaving(false);
    }
  };

  if (!asking) {
    return (
      <section ref={regionRef} tabIndex={-1} aria-label={AI_SHARING.offTitle} className="outline-none">
        <EmptyState
          icon={ShieldCheck}
          tone="mute"
          title={AI_SHARING.offTitle}
          body={AI_SHARING.offBody}
          action={
            <Button variant="outline" onClick={() => setReconsidering(true)}>
              {AI_SHARING.reconsider}
            </Button>
          }
        />
      </section>
    );
  }

  return (
    <section
      ref={regionRef}
      tabIndex={-1}
      aria-labelledby="ai-permission-title"
      data-testid="ai-permission"
      className="grid gap-3 py-3 text-[14.5px] outline-none"
    >
      <Pictogram icon={ShieldCheck} />
      <h3 id="ai-permission-title" className="text-[20px] font-extrabold leading-tight">
        {AI_SHARING.title}
      </h3>
      <p>{AI_SHARING.intro}</p>
      <ul className="grid list-disc gap-1.5 pl-5">
        {AI_SHARING.sent.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <p>{AI_SHARING.copies}</p>
      <p>{AI_SHARING.choice}</p>
      <div className="mt-1 grid grid-cols-2 gap-2">
        <Button variant="outline" disabled={saving} onClick={() => void answer(false)}>
          {AI_SHARING.refuse}
        </Button>
        <Button disabled={saving} onClick={() => void answer(true)}>
          {AI_SHARING.allow}
        </Button>
      </div>
      <Link href="/privacy" target="_blank" className="inline-flex min-h-11 items-center justify-self-center text-[13px] font-semibold underline underline-offset-4">
        {AI_SHARING.privacy}
      </Link>
    </section>
  );
}
