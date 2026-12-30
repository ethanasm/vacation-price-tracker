"use client";

import { useCallback } from "react";
import { ChatPanelWithForms } from "@/components/chat/chat-panel-with-forms";
import { ChatProvider } from "@/lib/chat-provider";
import type { ToolResult } from "@/lib/chat-types";

/** What to ask about a trip. The same two as apps/mobile/lib/trip-chat.ts. */
export const TRIP_QUESTIONS = ["Should I book now?", "What changed this week?"] as const;

/** Tools that change what the trip page shows. */
const CHANGES_TRIP = new Set(["pause_trip", "resume_trip", "set_notification"]);

/** A question asked with a button on the page; the id tells a repeat from a re-render. */
export interface AskedQuestion {
  id: number;
  text: string;
}

/** The assistant on a trip's page: it knows which trip is open, and its prices and verdict. */
export function TripChat({
  tripId,
  question,
  onClose,
  onTripChanged,
  onTripDeleted,
}: Readonly<{
  tripId: string;
  question: AskedQuestion | null;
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
      <ChatPanelWithForms onClose={onClose} onTripCreated={onTripChanged} question={question} prompts={TRIP_QUESTIONS} />
    </ChatProvider>
  );
}
