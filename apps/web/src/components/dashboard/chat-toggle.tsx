"use client";

import { MessageSquare, PanelRightClose, PanelRightOpen } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "../ui/button";

// sessionStorage, not localStorage: the chat starts collapsed on every new
// visit, and opening it is only remembered for the rest of the tab session
// (e.g. clicking into a trip and coming back).
const STORAGE_KEY = "vacation-tracker-chat-expanded";

function readStored(): string | null {
  try {
    return sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null; // storage blocked (privacy mode, sandboxed frame)
  }
}

function writeStored(expanded: boolean): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, String(expanded));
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
 * Toggle button for expanding/collapsing the chat panel.
 * State is kept for the tab session (see useChatExpanded).
 */
export function ChatToggle({ isExpanded, onToggle, className }: ChatToggleProps) {
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => onToggle(!isExpanded)}
      className={className}
      aria-label={isExpanded ? "Collapse chat panel" : "Expand chat panel"}
      aria-expanded={isExpanded}
    >
      {isExpanded ? (
        <>
          <PanelRightClose className="h-4 w-4" />
          <span className="sr-only md:not-sr-only md:ml-2">Hide Chat</span>
        </>
      ) : (
        <>
          <PanelRightOpen className="h-4 w-4" />
          <span className="sr-only md:not-sr-only md:ml-2">Show Chat</span>
        </>
      )}
    </Button>
  );
}

/**
 * Hook to manage chat panel expansion state. Defaults to collapsed; the
 * user's choice is kept in sessionStorage, so a new visit starts collapsed.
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
export function useChatExpanded(defaultExpanded = false) {
  const [isExpanded, setIsExpanded] = useState<boolean>(defaultExpanded);
  const [isHydrated, setIsHydrated] = useState(false);

  // Load initial state from sessionStorage after hydration
  useEffect(() => {
    const stored = readStored();
    if (stored !== null) {
      setIsExpanded(stored === "true");
    }
    setIsHydrated(true);
  }, []);

  // Persist state for the rest of the tab session
  useEffect(() => {
    if (isHydrated) {
      writeStored(isExpanded);
    }
  }, [isExpanded, isHydrated]);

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
 * Floating chat toggle button for phone widths while chat is collapsed.
 * Fixed position at bottom right; hidden above 820px, where the header's
 * ChatToggle covers it.
 */
export function FloatingChatToggle({
  isExpanded,
  onToggle,
  unreadCount = 0,
}: ChatToggleProps & { unreadCount?: number }) {
  if (isExpanded) {
    return null; // Don't show floating button when panel is expanded
  }

  return (
    <Button
      variant="default"
      size="icon"
      onClick={() => onToggle(true)}
      // Phones only (<=820px, where the page scrolls as one document and the
      // header toggle is an icon). Wider, the header's Show Chat button is
      // right there and this would sit over the table footer. Important: the
      // global .btn-modern display rule outranks utilities.
      className="fixed bottom-4 right-4 z-50 h-14 w-14 rounded-full shadow-lg min-[821px]:!hidden"
      aria-label="Open chat"
      data-floating-chat-toggle
    >
      <MessageSquare className="h-6 w-6" />
      {unreadCount > 0 && (
        <span className="absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-red-500 text-xs text-white">
          {unreadCount > 9 ? "9+" : unreadCount}
        </span>
      )}
    </Button>
  );
}
