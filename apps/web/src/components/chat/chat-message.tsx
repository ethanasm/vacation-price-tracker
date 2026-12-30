"use client";

import { Clock, Ellipsis, MessageSquare } from "lucide-react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "../../lib/utils";
import type { ChatMessage as ChatMessageType, ToolResult } from "../../lib/chat-types";
import { EmptyState } from "../ui/empty-state";
import { ToolCallList } from "./tool-call-display";

interface ChatMessageProps {
  message: ChatMessageType;
  /** Tool results to display with this message's tool calls */
  toolResults?: ChatMessageType["toolResult"][];
  /** Tool call IDs that are waiting for async updates (e.g., price refresh) */
  pendingUpdateIds?: Set<string>;
  className?: string;
}

/**
 * Formats a date to a human-readable time string
 */
function formatTime(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

// One tilde stays text: replies write "~$500 to ~$700" for "about".
const REMARK_PLUGINS: Options["remarkPlugins"] = [[remarkGfm, { singleTilde: false }]];

const MARKDOWN_COMPONENTS: Components = {
  // A picture would load from whatever site the reply names, so show its description.
  img: ({ alt }) => <>{alt || "[picture]"}</>,
  // A wide table scrolls inside the bubble, by keyboard too.
  table: ({ children }) => (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll area needs focus to be scrolled by keyboard
    <section aria-label="Table" tabIndex={0} className="my-2 overflow-x-auto">
      <table className="!my-0 text-[13.5px]">{children}</table>
    </section>
  ),
  // `style` carries the column's alignment.
  th: ({ children, style }) => (
    <th style={style} className="whitespace-nowrap text-left text-inherit">{children}</th>
  ),
  // One word stays on one line: a browser would break 2027-08-20 at its hyphens.
  td: ({ children, style }) => (
    <td
      style={style}
      className={typeof children === "string" && !/\s/.test(children) ? "whitespace-nowrap" : undefined}
    >
      {children}
    </td>
  ),
};

/** The hook writes rate-limit progress into the assistant bubble as text. */
const RATE_LIMIT_PREFIX = /^\u23f3\s*(Rate limited[\s\S]*)$/u;

/**
 * ChatMessage renders a single message in the chat interface.
 * Supports user, assistant, and tool message types.
 */
export function ChatMessage({ message, toolResults = [], pendingUpdateIds, className }: ChatMessageProps) {
  const isUser = message.role === "user";
  const isAssistant = message.role === "assistant";
  const isTool = message.role === "tool";

  // Tool messages are rendered inline with tool call display
  if (isTool && message.toolResult) {
    return null; // Tool results are shown within the ToolCallList
  }

  const rateLimit = isAssistant ? RATE_LIMIT_PREFIX.exec(message.content) : null;
  const isThinking = isAssistant && !message.content && !message.toolCalls?.length;

  return (
    <div
      className={cn(
        "group flex flex-col gap-1",
        isUser ? "items-end" : "items-start",
        className
      )}
      role="listitem"
      aria-label={`${message.role} message`}
      data-role={message.role}
    >
      {/* Only render the bubble if there's content OR if we're showing "Thinking..." */}
      {(message.content || isThinking) && (
        <div
          role={rateLimit || isThinking ? "status" : undefined}
          className={cn(
            "max-w-[88%] rounded-[var(--wf-radius-panel)] px-3.5 py-2.5 text-[14.5px]",
            isUser
              ? "bg-[var(--wf-primary)] font-semibold text-[var(--wf-on-primary)]"
              : "bg-[var(--wf-bg)] text-[var(--wf-ink)]"
          )}
        >
          {rateLimit ? (
            <span className="inline-flex items-start gap-2">
              <Clock className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
              <span>{rateLimit[1]}</span>
            </span>
          ) : message.content ? (
            isUser ? (
              <p className="whitespace-pre-wrap break-words">
                {message.content}
              </p>
            ) : (
              <div className="prose prose-sm max-w-none break-words text-[14.5px] text-inherit dark:prose-invert prose-p:my-1 prose-ul:my-1 prose-ol:my-1 prose-li:my-0.5 prose-headings:my-2 prose-headings:text-inherit prose-strong:font-extrabold prose-strong:text-inherit prose-a:text-[var(--wf-blue)] prose-code:text-inherit">
                <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
                  {message.content}
                </ReactMarkdown>
              </div>
            )
          ) : (
            <span className="inline-flex items-center gap-2">
              <Ellipsis className="h-4 w-4" aria-hidden="true" />
              Thinking...
            </span>
          )}
        </div>
      )}

      {/* Tool calls */}
      {isAssistant && message.toolCalls && message.toolCalls.length > 0 && (
        <ToolCallList
          toolCalls={message.toolCalls}
          results={toolResults.filter((r): r is NonNullable<typeof r> => r !== undefined)}
          pendingUpdateIds={pendingUpdateIds}
          className="w-full"
        />
      )}

      {/* Timestamp */}
      <span className="text-xs text-[var(--wf-muted)] opacity-0 transition-opacity group-hover:opacity-100">
        {formatTime(message.createdAt)}
      </span>
    </div>
  );
}

interface ChatMessageListProps {
  messages: ChatMessageType[];
  /** Tool call IDs that are waiting for async updates (e.g., price refresh) */
  pendingUpdateIds?: Set<string>;
  className?: string;
}

/**
 * ChatMessageList renders a list of chat messages.
 */
export function ChatMessageList({ messages, pendingUpdateIds, className }: ChatMessageListProps) {
  // Filter out tool messages as they're rendered inline with tool calls
  // Also filter out empty assistant messages that are NOT the last message
  // (the last empty assistant message shows "Thinking..." while waiting for response)
  // Empty assistant messages earlier in the list occur when elicitation is triggered -
  // the placeholder message never gets content because the response goes to elicitation
  const visibleMessages = messages.filter((msg, index) => {
    if (msg.role === "tool") return false;
    // Keep empty assistant messages only if they're the last message (still loading)
    if (msg.role === "assistant" && !msg.content && (!msg.toolCalls || msg.toolCalls.length === 0)) {
      const isLastMessage = index === messages.length - 1;
      return isLastMessage;
    }
    return true;
  });

  // Collect all tool results from tool messages
  const toolResultsByCallId = new Map<string, ChatMessageType["toolResult"]>();
  for (const msg of messages) {
    if (msg.role === "tool" && msg.toolResult) {
      toolResultsByCallId.set(msg.toolResult.toolCallId, msg.toolResult);
    }
  }

  if (visibleMessages.length === 0) {
    return (
      <div className={className}>
        <EmptyState
          icon={MessageSquare}
          title="Start a conversation"
          body="Ask me to help you track vacation prices, create trips, or manage your travel alerts."
        />
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col gap-2.5", className)} role="list" aria-label="Chat messages">
      {visibleMessages.map((message) => {
        // Get tool results for this message's tool calls
        const messageToolResults = message.toolCalls
          ?.map((tc) => toolResultsByCallId.get(tc.id))
          .filter((r): r is NonNullable<typeof r> => r !== undefined) ?? [];

        return (
          <ChatMessage
            key={message.id}
            message={message}
            toolResults={messageToolResults}
            pendingUpdateIds={pendingUpdateIds}
          />
        );
      })}
    </div>
  );
}
