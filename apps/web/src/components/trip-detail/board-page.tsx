"use client";

import type { ReactNode } from "react";
import { ChatPanelWithForms } from "@/components/chat/chat-panel-with-forms";
import { useChatExpanded } from "@/components/dashboard/chat-toggle";
import { ChatProvider } from "@/lib/chat-provider";
import type { ToolResult } from "@/lib/chat-types";
import { BoardBand, BoardTabs } from "./board-band";
import styles from "./trip-detail.module.css";

/** A page in the trip page's design: the yellow band, the phone's tabs and the assistant beside it. */
export function BoardPage({
  testId,
  chatKey,
  className = "",
  home = false,
  onChanged = () => {},
  children,
}: Readonly<{
  testId: string;
  /** Where the browser tab remembers whether the assistant is open. */
  chatKey: string;
  className?: string;
  /** The trips list. */
  home?: boolean;
  /** The assistant changed a trip, or answered with one. */
  onChanged?: () => void;
  children: ReactNode;
}>) {
  const chat = useChatExpanded(false, chatKey);
  const beside = { open: chat.isExpanded, toggle: chat.setExpanded };
  const ran = ({ name, isError }: ToolResult) => {
    if (!isError && CHANGES.has(name)) onChanged();
  };
  return (
    <div className={styles.page} data-scroll="page" data-testid={testId}>
      <BoardBand chat={beside} home={home} />
      <div className={`${styles.shell} ${className}`}>{children}</div>
      <BoardTabs chat={beside} />
      {chat.isHydrated && (
        <div
          className={styles.chat}
          style={{ display: chat.isExpanded ? undefined : "none" }}
        >
          <ChatProvider
            api={`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"}/v1/chat/messages`}
            onToolResult={ran}
          >
            <ChatPanelWithForms
              shown={chat.isExpanded}
              onClose={() => chat.setExpanded(false)}
              onTripCreated={onChanged}
            />
          </ChatProvider>
        </div>
      )}
    </div>
  );
}

/** The assistant's tools that change what a list of trips shows. */
const CHANGES = new Set([
  "create_trip",
  "delete_trip",
  "pause_trip",
  "resume_trip",
  "set_notification",
]);
