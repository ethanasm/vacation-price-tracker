"use client";

import {
  useRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { MessageSquare, RefreshCw } from "lucide-react";
import { cn } from "../../lib/utils";
import { WIDTH_CLASS } from "../../lib/width-class";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Panel } from "../ui/panel";
import { useChatContext } from "../../lib/chat-provider";
import { formatDailyLimit, limitTitle } from "../../lib/limits";
import { ChatMessageList } from "./chat-message";
import { ChatInput } from "./chat-input";
import { ThreadHistoryDropdown } from "./thread-history-dropdown";

interface ChatPanelProps {
  className?: string;
  onClose?: () => void;
  showCloseButton?: boolean;
  /** Questions to start with, shown until the first message. A trip page's are about that trip. */
  prompts?: readonly string[];
  /** Shown instead of the conversation and the composer, while the assistant may not be used. */
  gate?: ReactNode;
}

/** Below the expanded width class the panel is a drawer over a scrim. */
const DRAWER_QUERY = `(max-width: ${WIDTH_CLASS.expanded - 0.02}px)`;

const FOCUSABLE =
  'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/**
 * Tracks whether the panel should present as a drawer. Follows the media query
 * live, so crossing 1100 while the panel is open switches presentation without
 * remounting (conversation, scroll and focus survive). SSR/jsdom without
 * matchMedia: column.
 */
function useIsDrawer(): boolean {
  const [isDrawer, setIsDrawer] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mql = window.matchMedia(DRAWER_QUERY);
    setIsDrawer(mql.matches);
    const onChange = (e: MediaQueryListEvent) => setIsDrawer(e.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return isDrawer;
}

/**
 * ChatPanel is the assistant: a 360 column at expanded and wide; below 1100 a
 * right-hand drawer (full width under 700) over a scrim. The host page only
 * shows or hides it; the panel owns its own drawer presentation.
 */
export function ChatPanel({
  className,
  onClose,
  showCloseButton = false,
  prompts,
  gate,
}: ChatPanelProps) {
  const {
    messages,
    isLoading,
    error,
    dailyLimit,
    pendingRefreshIds,
    sendMessage,
    clearMessages,
    retryLastMessage,
    switchThread,
    startNewThread,
  } = useChatContext();

  const panelRef = useRef<HTMLElement>(null);
  const messageListRef = useRef<HTMLDivElement>(null);
  const prevMessageCountRef = useRef(0);
  const wasDrawerOpenRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const isDrawer = useIsDrawer();

  // Auto-scroll to bottom when message count changes
  useLayoutEffect(() => {
    const currentCount = messages.length;
    if (currentCount !== prevMessageCountRef.current && messageListRef.current) {
      // The list alone: scrollIntoView would move the page behind it too.
      const list = messageListRef.current;
      list.scrollTo?.({ top: list.scrollHeight, behavior: "smooth" });
      prevMessageCountRef.current = currentCount;
    }
  });

  // Whenever the panel becomes a visible drawer (opened below 1100, or the
  // window shrinks past 1100 while it is open), move focus inside it (the
  // composer, else the panel) unless it is already there, remembering where it
  // came from. When the drawer closes (hidden, not merely widened into the
  // column), give focus back: to that element if it is still on the page,
  // else to the fixed "Chat" button, which remounts on close. Runs every
  // render: the host toggles visibility with CSS, so there is no prop to
  // depend on.
  useEffect(() => {
    const panel = panelRef.current;
    const isVisible = Boolean(panel && panel.getClientRects().length > 0);
    const isOpenDrawer = isDrawer && isVisible;
    if (isOpenDrawer && !wasDrawerOpenRef.current && panel && !panel.contains(document.activeElement)) {
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      (panel.querySelector<HTMLElement>("textarea:not([disabled])") ?? panel).focus();
    } else if (!isOpenDrawer && wasDrawerOpenRef.current && !isVisible) {
      const back = returnFocusRef.current;
      returnFocusRef.current = null;
      const target =
        back && back.isConnected && back !== document.body
          ? back
          : document.querySelector<HTMLElement>("[data-floating-chat-toggle]");
      target?.focus();
    }
    wasDrawerOpenRef.current = isOpenDrawer;
  });

  // The AI question and the composer replace each other, which removes the
  // focused button. Keep focus in the panel, or Escape stops closing the drawer.
  const hadFocusRef = useRef(false);
  const gated = Boolean(gate);
  useEffect(() => {
    if (!hadFocusRef.current || document.activeElement !== document.body) return;
    const panel = panelRef.current;
    (panel?.querySelector<HTMLElement>("textarea:not([disabled])") ?? panel)?.focus();
  }, [gated]);

  const handleSend = useCallback(
    async (content: string) => {
      await sendMessage(content);
    },
    [sendMessage]
  );

  // Drawer keyboard: Escape closes, Tab stays inside. Events from portaled
  // menus (History) bubble here through React but are not inside the DOM node,
  // so they are left to their own handlers.
  const handleDrawerKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      const panel = panelRef.current;
      if (!panel || !panel.contains(e.target as Node)) return;
      if (e.key === "Escape" && onClose) {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    },
    [onClose]
  );

  return (
    <>
      <aside
        ref={panelRef}
        aria-label="Assistant"
        role={isDrawer ? "dialog" : undefined}
        aria-modal={isDrawer ? true : undefined}
        tabIndex={-1}
        onFocus={() => {
          hadFocusRef.current = true;
        }}
        onBlur={(e) => {
          // Focus that moved on to another element left the panel; a removed button has none.
          if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) hadFocusRef.current = false;
        }}
        onKeyDown={isDrawer ? handleDrawerKeyDown : undefined}
        data-testid="chat-panel"
        data-presentation={isDrawer ? "drawer" : "column"}
        className={cn(
          "flex h-full min-h-0 flex-col text-[var(--wf-ink)] outline-none",
          "max-expanded:fixed max-expanded:inset-y-0 max-expanded:right-0 max-expanded:z-40 max-expanded:h-auto",
          "max-expanded:w-full medium:max-expanded:w-[420px]",
          "max-expanded:border-l-2 max-expanded:border-[var(--wf-ink)] max-expanded:bg-[var(--wf-bg)] max-expanded:px-3.5 max-expanded:py-3",
          className
        )}
      >
        {/* Header */}
        <div className="mb-2 flex min-h-11 items-center justify-between gap-2">
          <div className="flex min-w-0 items-baseline gap-2">
            <h2 className="text-lg font-extrabold">Assistant</h2>
            {isLoading && (
              <span className="text-[13.5px] text-[var(--wf-muted)]">Thinking</span>
            )}
          </div>

          <div className="flex items-center">
            {gate ? null : (
              <>
                <ThreadHistoryDropdown
                  onSelectThread={switchThread}
                  disabled={isLoading}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className="px-2"
                  onClick={startNewThread}
                  disabled={isLoading}
                  aria-label="New thread"
                >
                  New
                </Button>
                {messages.length > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="px-2"
                    onClick={clearMessages}
                    disabled={isLoading}
                    aria-label="Clear chat"
                  >
                    Clear
                  </Button>
                )}
              </>
            )}
            {showCloseButton && onClose && (
              <Button
                variant="ghost"
                size="sm"
                className="px-2"
                onClick={onClose}
                aria-label="Close chat"
              >
                Close
              </Button>
            )}
          </div>
        </div>

        <Panel as="div" className="flex min-h-0 flex-1 flex-col px-3.5 pb-3.5 pt-2">
          {gate ? (
            <div className="min-h-0 flex-1 overflow-y-auto">{gate}</div>
          ) : (
            <>
              {/* Messages */}
              <div ref={messageListRef} className="min-h-0 flex-1 overflow-y-auto py-2.5">
                {messages.length === 0 && prompts ? (
                  <EmptyState
                    icon={MessageSquare}
                    title="Ask about this trip"
                    body="I can see its prices and what they did this week."
                    action={
                      <div className="flex flex-wrap justify-center gap-2">
                        {prompts.map((prompt) => (
                          <Button
                            key={prompt}
                            variant="outline"
                            size="sm"
                            onClick={() => void sendMessage(prompt)}
                            disabled={isLoading || Boolean(dailyLimit)}
                          >
                            {prompt}
                          </Button>
                        ))}
                      </div>
                    }
                  />
                ) : (
                  <ChatMessageList messages={messages} pendingUpdateIds={pendingRefreshIds} />
                )}

                {/* Error state */}
                {error && (
                  <div
                    role="alert"
                    className="mt-2.5 max-w-[88%] rounded-[var(--wf-radius-panel)] bg-[var(--wf-bg)] px-3.5 py-2.5 text-[14.5px] shadow-[inset_0_0_0_2px_var(--wf-stop)]"
                  >
                    <p className="font-extrabold">Something went wrong</p>
                    <p className="mt-0.5">{error.message}</p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={retryLastMessage}
                      disabled={Boolean(dailyLimit)}
                      className="mt-2"
                    >
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                      Try again
                    </Button>
                  </div>
                )}

                {/* Daily assistant limit: its own notice, not an error; sending is off until it resets. */}
                {dailyLimit && (
                  <div
                    role="status"
                    data-testid="chat-daily-limit"
                    className="mt-2.5 max-w-[88%] rounded-[var(--wf-radius-panel)] bg-[var(--wf-bg)] px-3.5 py-2.5 text-[14.5px] shadow-[inset_0_0_0_2px_var(--wf-hold)]"
                  >
                    <p className="font-extrabold">{limitTitle(dailyLimit)}</p>
                    <p className="mt-0.5">{formatDailyLimit(dailyLimit)}</p>
                  </div>
                )}
              </div>

              {/* Input */}
              <ChatInput
                onSend={handleSend}
                isLoading={isLoading}
                disabled={Boolean(dailyLimit)}
                placeholder={dailyLimit ? limitTitle(dailyLimit) : prompts ? "Ask about this trip..." : "Ask me to track a trip..."}
              />
              <small className="mt-2 text-center text-[13px] text-[var(--wf-muted)]">
                Powered by Groq
              </small>
            </>
          )}
        </Panel>
      </aside>

      {/* Scrim: only shown in drawer presentation (CSS), closes the drawer. */}
      <div
        aria-hidden="true"
        data-testid="chat-scrim"
        onClick={onClose}
        className="fixed inset-0 z-30 hidden bg-[var(--wf-scrim)] max-expanded:block"
      />
    </>
  );
}

/**
 * Standalone chat panel that includes its own provider.
 * Use this when you need a self-contained chat component.
 */
export { ChatProvider } from "../../lib/chat-provider";
