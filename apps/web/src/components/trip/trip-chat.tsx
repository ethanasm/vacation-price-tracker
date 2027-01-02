"use client";

import { useCallback } from "react";
import { ChatPanelWithForms } from "@/components/chat/chat-panel-with-forms";
import { ChatProvider } from "@/lib/chat-provider";
import type { ToolResult } from "@/lib/chat-types";

/** What to ask about a trip. The same two as apps/mobile/lib/trip-chat.ts. */
export const TRIP_QUESTIONS = ["Should I book now?", "What changed this week?"] as const;

/** Tools that change what the trip page shows. */
const CHANGES_TRIP = new Set(["pause_trip", "resume_trip", "set_notification"]);

/** A question asked with a button on the page. A new object for each press, so the same one can be asked again. */
export interface AskedQuestion {
  text: string;
}

/** The assistant on a trip's page: it knows which trip is open, and its prices and verdict. */
export function TripChat({
  tripId,
  question,
  shown,
  onAsked,
  onBusyChange,
  onClose,
  onTripChanged,
  onTripDeleted,
}: Readonly<{
  tripId: string;
  question: AskedQuestion | null;
  /** Whether the chat is open, where a closed one stays on the page. */
  shown?: boolean;
  onAsked: () => void;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onTripChanged: () => void;
  onTripDeleted: () => void;
}>) {
  const handleToolResult = useCallback(
    (result: ToolResult) => {
      if (result.isError) return;
      if (result.name === "delete_trip" && (result.result as { trip_id?: string } | null)?.trip_id === tripId) {
        onTripDeleted();
      } else if (CHANGES_TRIP.has(result.name)) {
        onTripChanged();
      }
    },
    [tripId, onTripChanged, onTripDeleted],
  );
  return (
    <ChatProvider
      api={`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"}/v1/chat/messages`}
      tripId={tripId}
      onToolResult={handleToolResult}
    >
      <ChatPanelWithForms
        onClose={onClose}
        onTripCreated={onTripChanged}
        question={question}
        shown={shown}
        onAsked={onAsked}
        onBusyChange={onBusyChange}
        prompts={TRIP_QUESTIONS}
      />
    </ChatProvider>
  );
}
