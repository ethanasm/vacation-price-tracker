"use client";

import { useCallback, useEffect, useRef } from "react";
import { toast } from "sonner";
import type { TripPayload } from "@/components/trip-form";
import { useAuth } from "@/context/AuthContext";
import { AI_PERMISSION_NEEDED } from "@/lib/ai-sharing";
import { AI_PERMISSION_EVENT, api, ApiError } from "@/lib/api";
import { useChatContext } from "@/lib/chat-provider";
import { formatDailyLimit, limitTitle, problemSlug } from "@/lib/limits";
import { errorMessage, logClientEvent } from "@/lib/telemetry";
import { useFeatures } from "@/context/FeaturesContext";
import { AiOptional } from "./ai-consent";
import { AiPermission } from "./ai-permission";
import { ChatPanel } from "./chat-panel";
import { ElicitationDrawer } from "./elicitation-drawer";

interface ChatPanelWithFormsProps {
  onClose: () => void;
  /** A trip was created from the chat's form. */
  onTripCreated: () => void;
  /** Questions to start with (see ChatPanel). */
  prompts?: readonly string[];
  /** A question asked with a button on the page. */
  question?: { text: string } | null;
  /** The question was taken: clear it, so a remount doesn't ask it again. */
  onAsked?: () => void;
  /** Whether a reply is on its way. */
  onBusyChange?: (busy: boolean) => void;
  /** The user allowed or refused the AI companies their data. */
  onAiAnswer?: () => void;
  /** Whether the chat is open, where a closed one stays on the page. */
  shown?: boolean;
}

/** The chat panel and the forms the assistant opens in it. Needs a ChatProvider above it. */
export function ChatPanelWithForms({
  onClose,
  onTripCreated,
  prompts,
  question,
  onAsked,
  onBusyChange,
  onAiAnswer,
  shown,
}: Readonly<ChatPanelWithFormsProps>) {
  const {
    threadId,
    pendingElicitation,
    setPendingElicitation,
    processElicitationResponse,
    noteDailyLimit,
    sendMessage,
    isLoading,
  } = useChatContext();

  const { user, setAiSharing } = useAuth();
  const { journeysV2 } = useFeatures();
  const allowed = user?.ai_sharing_allowed === true;
  const handleAiAnswer = useCallback(
    async (answer: boolean) => {
      await setAiSharing(answer);
      // A question that was waiting for a yes goes away with a no.
      if (!answer) onAsked?.();
      onAiAnswer?.();
    },
    [setAiSharing, onAsked, onAiAnswer],
  );

  const askedRef = useRef<object | null>(null);
  useEffect(() => {
    // Without a yes the question waits, and the panel asks for one.
    if (!allowed || !question || askedRef.current === question) return;
    askedRef.current = question;
    onAsked?.();
    // Sending now would cut off the reply being written.
    if (!isLoading) void sendMessage(question.text);
  }, [allowed, question, sendMessage, onAsked, isLoading]);

  useEffect(() => {
    onBusyChange?.(isLoading);
    return () => onBusyChange?.(false);
  }, [isLoading, onBusyChange]);

  // Handle elicitation form completion
  const handleElicitationComplete = useCallback(async (
    toolCallId: string,
    data: TripPayload
  ) => {
    if (!threadId) {
      console.error("[ChatPanelWithForms] Cannot submit elicitation: no thread ID");
      toast.error("Cannot complete form", {
        description: "Chat session not found. Please try again.",
      });
      setPendingElicitation(null);
      return;
    }

    if (!pendingElicitation) {
      console.error("[ChatPanelWithForms] No pending elicitation found");
      return;
    }

    try {
      // Submit the elicitation to the backend
      // The backend will execute the tool and return a streaming response
      const response = await api.chat.submitElicitation(
        toolCallId,
        threadId,
        pendingElicitation.tool_name,
        data as unknown as Record<string, unknown>
      );

      // Clear the pending elicitation
      setPendingElicitation(null);

      // Process the streaming response through the chat context
      // This updates the chat messages with the assistant's response
      const { tripId, asksAgain } = await processElicitationResponse(response);

      // The assistant asked for another form, which is open now.
      if (!tripId && asksAgain) return;

      // No trip id means the server refused the trip; its reply in the chat says why.
      if (!tripId) {
        toast.error("Trip not created", {
          description: "The assistant's reply in the chat says why.",
        });
        return;
      }

      toast.success(`Trip "${data.name}" created`, {
        description: "Fetching initial prices...",
      });

      // Notify parent to refresh trips
      onTripCreated();

      try {
        await api.trips.refresh(tripId);
      } catch (refreshErr) {
        console.error("[ChatPanelWithForms] Failed to trigger price refresh:", refreshErr);
        // Don't show error toast - the trip was created successfully
      }
    } catch (err) {
      console.error("[ChatPanelWithForms] Elicitation submission failed:", err);
      logClientEvent("elicitation.submit.failed", {
        message: errorMessage(err),
        level: "error",
        context: { status: err instanceof ApiError ? err.status : undefined },
      });
      // Turned off somewhere else: read the answer again, so the panel asks. The form keeps what was typed.
      if (err instanceof ApiError && problemSlug(err.type) === AI_PERMISSION_NEEDED) {
        globalThis.dispatchEvent(new Event(AI_PERMISSION_EVENT));
      }
      // The daily assistant limit also turns sending off in the panel.
      const limit = noteDailyLimit(err);
      if (limit) {
        toast.error(limitTitle(limit), {
          description: formatDailyLimit(limit),
        });
      } else if (err instanceof ApiError) {
        toast.error("Failed to create trip", {
          description: err.detail,
        });
      } else {
        toast.error("Failed to create trip", {
          description: "An unexpected error occurred. Please try again.",
        });
      }
    }
  }, [threadId, pendingElicitation, setPendingElicitation, processElicitationResponse, noteDailyLimit, onTripCreated]);

  // Handle elicitation cancellation
  const handleElicitationCancel = useCallback(() => {
    setPendingElicitation(null);
  }, [setPendingElicitation]);

  const refused = user?.ai_sharing_allowed === false;
  const ask = journeysV2 ? (
    <AiOptional asked={refused} shown={shown} onAnswer={handleAiAnswer} />
  ) : (
    <AiPermission refused={refused} onAnswer={handleAiAnswer} />
  );
  return (
    <>
      <ChatPanel
        showCloseButton
        onClose={onClose}
        prompts={prompts}
        gate={
          allowed ? null : user ? (
            ask
          ) : (
            <p className="py-3 text-[var(--wf-muted)]">Loading…</p>
          )
        }
      />
      <ElicitationDrawer
        elicitation={pendingElicitation}
        onComplete={handleElicitationComplete}
        onCancel={handleElicitationCancel}
      />
    </>
  );
}
