"use client";

import { MessageSquare } from "lucide-react";
import { cn } from "../../lib/utils";
import { useCallback, useEffect, useState } from "react";
import { Button } from "../ui/button";

// sessionStorage, not localStorage: the chat starts collapsed on every new
// visit, and opening it is only remembered for the rest of the tab session
// (e.g. clicking into a trip and coming back).
const STORAGE_KEY = "vacation-tracker-chat-expanded";

function readStored(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null; // storage blocked (privacy mode, sandboxed frame)
  }
}

function writeStored(key: string, expanded: boolean): void {
  try {
    sessionStorage.setItem(key, String(expanded));
  } catch {
    // Best-effort: without storage the panel just resets on navigation.
  }
}

/**
 * Props for ChatToggle component
 */
export interface ChatToggleProps {
  /**
   * Whether the chat panel is currently expanded
   */
  isExpanded: boolean;
  /**
   * Callback when toggle is clicked
   */
  onToggle: (expanded: boolean) => void;
  /**
   * Optional class name
   */
  className?: string;
}

/**
 * The band's labelled Show chat / Hide chat button. Expanded and wide only:
 * below 1100 the chat is a drawer opened by FloatingChatToggle.
 * State is kept for the tab session (see useChatExpanded).
 */
export function ChatToggle({ isExpanded, onToggle, className }: ChatToggleProps) {
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => onToggle(!isExpanded)}
      className={cn("max-[1100px]:!hidden", className)}
      aria-expanded={isExpanded}
    >
      <MessageSquare className="h-4 w-4" aria-hidden="true" />
      {isExpanded ? "Hide chat" : "Show chat"}
    </Button>
  );
}

/**
 * Hook to manage chat panel expansion state. Defaults to collapsed; the
 * user's choice is kept in sessionStorage, so a new visit starts collapsed.
 * Pages with their own `storageKey` open and close it apart from each other.
 *
 * @example
 * ```tsx
 * const { isExpanded, toggle, setExpanded } = useChatExpanded();
 *
 * return (
 *   <>
 *     <ChatToggle isExpanded={isExpanded} onToggle={toggle} />
 *     {isExpanded && <ChatPanel />}
 *   </>
 * );
 * ```
 */
export function useChatExpanded(defaultExpanded = false, storageKey = STORAGE_KEY) {
  const [isExpanded, setIsExpanded] = useState<boolean>(defaultExpanded);
  const [isHydrated, setIsHydrated] = useState(false);

  // Load initial state from sessionStorage after hydration
  useEffect(() => {
    const stored = readStored(storageKey);
    if (stored !== null) {
      setIsExpanded(stored === "true");
    }
    setIsHydrated(true);
  }, [storageKey]);

  // Persist state for the rest of the tab session
  useEffect(() => {
    if (isHydrated) {
      writeStored(storageKey, isExpanded);
    }
  }, [isExpanded, isHydrated, storageKey]);

  const toggle = useCallback(() => {
    setIsExpanded((prev) => !prev);
  }, []);

  const setExpanded = useCallback((expanded: boolean) => {
    setIsExpanded(expanded);
  }, []);

  return {
    isExpanded,
    isHydrated,
    toggle,
    setExpanded,
  };
}

/**
 * The fixed "Chat" button below 1100 while the chat is closed; it opens the
 * chat drawer. Hidden from 1100, where the band's ChatToggle covers it.
 */
export function FloatingChatToggle({
  isExpanded,
  onToggle,
  unreadCount = 0,
}: ChatToggleProps & { unreadCount?: number }) {
  if (isExpanded) {
    return null; // The drawer is open; its own Close button shuts it.
  }

  return (
    <Button
      onClick={() => onToggle(true)}
      className="fixed right-4 bottom-4 z-40 min-[1100px]:!hidden"
      aria-expanded={false}
      data-floating-chat-toggle
    >
      <MessageSquare className="h-4 w-4" aria-hidden="true" />
      Chat
      {unreadCount > 0 && (
        <span className="absolute -top-2 -right-2 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--wf-stop)] px-1 text-xs text-[var(--wf-on-status)]">
          {unreadCount > 9 ? "9+" : unreadCount}
        </span>
      )}
    </Button>
  );
}
