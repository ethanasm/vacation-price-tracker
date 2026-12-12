"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, Loader2, Wrench, CheckCircle2, XCircle } from "lucide-react";
import { cn } from "../../lib/utils";
import type { ToolCall, ToolResult } from "../../lib/chat-types";

interface ToolCallDisplayProps {
  toolCall: ToolCall;
  result?: ToolResult;
  isExecuting?: boolean;
  /** Shows a "waiting for update" state after tool completes (e.g., waiting for SSE price update) */
  isPendingUpdate?: boolean;
  className?: string;
}

/**
 * Formats a tool name for display by converting snake_case to Title Case
 */
function formatToolName(name: string | undefined): string {
  if (!name) return "Unknown Tool";
  return name
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * Status icon component for tool execution state
 */
function StatusIcon({ isExecuting, hasResult, isError, isPendingUpdate }: {
  isExecuting: boolean;
  hasResult: boolean;
  isError: boolean;
  isPendingUpdate: boolean;
}) {
  if (isExecuting) {
    return <Loader2 className="h-4 w-4 flex-shrink-0 animate-spin" aria-label="Executing tool" />;
  }
  if (isPendingUpdate) {
    return <Loader2 className="h-4 w-4 flex-shrink-0 animate-spin" aria-hidden="true" />;
  }
  if (hasResult && !isError) {
    return <CheckCircle2 className="h-4 w-4 flex-shrink-0 text-[var(--wf-go)]" aria-label="Tool completed successfully" />;
  }
  if (hasResult && isError) {
    return <XCircle className="h-4 w-4 flex-shrink-0 text-[var(--wf-stop)]" aria-label="Tool failed" />;
  }
  return <Wrench className="h-4 w-4 flex-shrink-0" aria-hidden="true" />;
}

/**
 * Expandable content for arguments and results
 */
function ToolDetails({ toolCall, result, isError }: {
  toolCall: ToolCall;
  result?: ToolResult;
  isError: boolean;
}) {
  const hasArguments = toolCall.arguments && Object.keys(toolCall.arguments).length > 0;
  const hasResult = result !== undefined;

  return (
    <div
      id={`tool-details-${toolCall.id}`}
      className="space-y-3 border-t-2 border-[var(--wf-line)] px-3 py-2.5"
    >
      {hasArguments && (
        <div>
          <h4 className="mb-0.5 text-[13.5px] font-extrabold text-[var(--wf-ink)]">
            Arguments
          </h4>
          <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-[12.5px] font-medium leading-[1.45] text-[var(--wf-muted)]">
            <code>{JSON.stringify(toolCall.arguments, null, 2)}</code>
          </pre>
        </div>
      )}

      {hasResult && (
        <div>
          <h4 className="mb-0.5 text-[13.5px] font-extrabold text-[var(--wf-ink)]">
            {isError ? "Error" : "Result"}
          </h4>
          <pre
            className={cn(
              "overflow-x-auto whitespace-pre-wrap break-words font-mono text-[12.5px] font-medium leading-[1.45]",
              isError ? "text-[var(--wf-stop)]" : "text-[var(--wf-muted)]"
            )}
          >
            <code>
              {typeof result.result === "string"
                ? result.result
                : JSON.stringify(result.result, null, 2)}
            </code>
          </pre>
        </div>
      )}
    </div>
  );
}

/**
 * Chevron icon for expand/collapse state
 */
function ExpandChevron({ isExpanded }: { isExpanded: boolean }) {
  const Icon = isExpanded ? ChevronUp : ChevronDown;
  return (
    <span className="flex-shrink-0">
      <Icon className="h-4 w-4" aria-hidden="true" />
    </span>
  );
}

/**
 * Header button/row for the tool call display
 */
function ToolCallHeader({
  toolCall,
  isExpanded,
  hasExpandableContent,
  isExecuting,
  hasResult,
  isError,
  isPendingUpdate,
  onToggle,
}: {
  toolCall: ToolCall;
  isExpanded: boolean;
  hasExpandableContent: boolean;
  isExecuting: boolean;
  hasResult: boolean;
  isError: boolean;
  isPendingUpdate: boolean;
  onToggle: () => void;
}) {
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onToggle();
    }
  };

  return (
    <div
      className={cn(
        "flex min-h-11 w-full items-center gap-2 rounded-[calc(var(--wf-radius-control)-2px)] px-3 text-left",
        hasExpandableContent &&
          "cursor-pointer hover:bg-[var(--wf-soft)] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--wf-blue)]"
      )}
      onClick={hasExpandableContent ? onToggle : undefined}
      onKeyDown={hasExpandableContent ? handleKeyDown : undefined}
      role={hasExpandableContent ? "button" : undefined}
      tabIndex={hasExpandableContent ? 0 : undefined}
      aria-expanded={hasExpandableContent ? isExpanded : undefined}
      aria-controls={hasExpandableContent ? `tool-details-${toolCall.id}` : undefined}
    >
      <StatusIcon isExecuting={isExecuting} hasResult={hasResult} isError={isError} isPendingUpdate={isPendingUpdate} />
      <span className="min-w-0 truncate">{formatToolName(toolCall.name)}</span>
      {isPendingUpdate && (
        <span className="flex-shrink-0 font-semibold text-[var(--wf-muted)]">Fetching prices</span>
      )}
      {hasExpandableContent && <ExpandChevron isExpanded={isExpanded} />}
    </div>
  );
}

/**
 * ToolCallDisplay shows tool invocation details with collapsible arguments
 * and results. Supports loading state during execution.
 */
export function ToolCallDisplay({
  toolCall,
  result,
  isExecuting = false,
  isPendingUpdate = false,
  className,
}: ToolCallDisplayProps) {
  const [isExpanded, setIsExpanded] = useState(false);

  const hasResult = result !== undefined;
  const isError = result?.isError === true;
  const hasArguments = toolCall.arguments && Object.keys(toolCall.arguments).length > 0;
  const hasExpandableContent = hasArguments || hasResult;

  return (
    <div
      className={cn(
        "max-w-full overflow-hidden rounded-[var(--wf-radius-control)] border-2 border-[var(--wf-line)] text-[13.5px] font-bold text-[var(--wf-ink)]",
        className
      )}
    >
      <ToolCallHeader
        toolCall={toolCall}
        isExpanded={isExpanded}
        hasExpandableContent={hasExpandableContent}
        isExecuting={isExecuting}
        hasResult={hasResult}
        isError={isError}
        isPendingUpdate={isPendingUpdate}
        onToggle={() => setIsExpanded(!isExpanded)}
      />
      {isExpanded && hasExpandableContent && (
        <ToolDetails toolCall={toolCall} result={result} isError={isError} />
      )}
    </div>
  );
}

interface ToolCallListProps {
  toolCalls: ToolCall[];
  results?: ToolResult[];
  executingIds?: Set<string>;
  /** Tool call IDs that are waiting for an async update (e.g., price refresh via SSE) */
  pendingUpdateIds?: Set<string>;
  className?: string;
}

/**
 * ToolCallList displays multiple tool calls with their results.
 */
export function ToolCallList({
  toolCalls,
  results = [],
  executingIds = new Set(),
  pendingUpdateIds = new Set(),
  className,
}: ToolCallListProps) {
  const resultsByToolCallId = new Map(
    results.map((r) => [r.toolCallId, r])
  );

  if (toolCalls.length === 0) {
    return null;
  }

  return (
    <div className={cn("flex flex-col items-start gap-2", className)}>
      {toolCalls.map((toolCall) => (
        <ToolCallDisplay
          key={toolCall.id}
          toolCall={toolCall}
          result={resultsByToolCallId.get(toolCall.id)}
          isExecuting={executingIds.has(toolCall.id)}
          isPendingUpdate={pendingUpdateIds.has(toolCall.id)}
        />
      ))}
    </div>
  );
}
