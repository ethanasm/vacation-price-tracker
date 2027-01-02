"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import compare from "@/components/compare/compare.module.css";
import styles from "@/components/journeys/journeys.module.css";
import { Sheet } from "@/components/trip-detail/sheets";
import { AI_CONSENT, AI_SHARING } from "@/lib/ai-sharing";

/** Asks before anything goes to the AI companies, or takes the yes back. */
export function AiConsentSheet({
  allowed,
  opener,
  onAnswer,
  onClose,
}: Readonly<{
  allowed: boolean;
  opener: string;
  /** Rejects when it wasn't saved. */
  onAnswer: (allowed: boolean) => Promise<void>;
  onClose: () => void;
}>) {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const answer = async (next: boolean) => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      await onAnswer(next);
      onClose();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };
  return (
    <Sheet
      title={AI_CONSENT.title}
      opener={opener}
      onClose={onClose}
      scrollTitleWhenNarrow
    >
      <p className={styles.strong}>{AI_CONSENT.body}</p>
      <details className={compare.prefs}>
        <summary>{AI_CONSENT.more}</summary>
        <ul className={styles.sent}>
          {AI_SHARING.sent.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <p>{AI_SHARING.copies}</p>
        <Link href="/privacy" target="_blank" className={styles.textLink}>
          {AI_SHARING.privacy}
        </Link>
      </details>
      <p>{AI_CONSENT.without}</p>
      {failed && (
        <p className={compare.refused} role="alert">
          {AI_SHARING.saveFailed}. Please try again.
        </p>
      )}
      <div className={compare.pair}>
        <button
          type="button"
          className={`${compare.border} ${compare.fill}`}
          aria-disabled={saving || undefined}
          onClick={() => void answer(true)}
        >
          {allowed ? "Keep it on" : AI_CONSENT.allow}
        </button>
        <button
          type="button"
          className={`${compare.border} ${compare.fill}`}
          aria-disabled={saving || undefined}
          onClick={() => void answer(false)}
        >
          {allowed ? "Turn off" : "Not now"}
        </button>
      </div>
    </Sheet>
  );
}

const REVIEW_ID = "review-ai-permissions";

/** In place of the conversation until the person allows it. It asks by itself once, when the chat first opens. */
export function AiOptional({
  asked,
  shown = false,
  onAnswer,
}: Readonly<{ asked: boolean; shown?: boolean; onAnswer: (allowed: boolean) => Promise<void> }>) {
  const [open, setOpen] = useState(false);
  const offered = useRef(false);
  useEffect(() => {
    if (!shown || asked || offered.current) return;
    offered.current = true;
    setOpen(true);
  }, [shown, asked]);
  return (
    <section className={styles.aiOff} aria-labelledby="ai-off-title" data-testid="ai-permission">
      <h3 id="ai-off-title">{AI_CONSENT.offTitle}</h3>
      <p>{AI_CONSENT.without}</p>
      <button type="button" id={REVIEW_ID} className={`${compare.border} ${compare.fill}`} onClick={() => setOpen(true)}>
        {AI_CONSENT.review}
      </button>
      {open && <AiConsentSheet allowed={false} opener={REVIEW_ID} onAnswer={onAnswer} onClose={() => setOpen(false)} />}
    </section>
  );
}
