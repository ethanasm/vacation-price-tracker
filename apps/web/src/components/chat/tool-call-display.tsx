"use client";

import { Loader2, Wrench, CheckCircle2, XCircle } from "lucide-react";
import { cn } from "../../lib/utils";
import { toolLabel } from "../../lib/tool-labels";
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
 * Status icon component for tool execution state
 */
function StatusIcon({ isExecuting, result, isPendingUpdate }: {
  isExecuting: boolean;
  result?: ToolResult;
  isPendingUpdate: boolean;
}) {
  if (isExecuting) {
    return <Loader2 className="h-4 w-4 flex-shrink-0 animate-spin" aria-label="In progress" />;
  }
  if (isPendingUpdate) {
    return <Loader2 className="h-4 w-4 flex-shrink-0 animate-spin" aria-hidden="true" />;
  }
  if (result?.isError) {
    return <XCircle className="h-4 w-4 flex-shrink-0 text-[var(--wf-stop)]" aria-label="Didn't work" />;
  }
  if (result) {
    return <CheckCircle2 className="h-4 w-4 flex-shrink-0 text-[var(--wf-go)]" aria-label="Done" />;
  }
  return <Wrench className="h-4 w-4 flex-shrink-0" aria-hidden="true" />;
}

/**
 * ToolCallDisplay says in plain words what the assistant is doing. The tool's
 * name, arguments and result are for the model, so none of them show.
 */
export function ToolCallDisplay({
  toolCall,
  result,
  isExecuting = false,
  isPendingUpdate = false,
  className,
}: ToolCallDisplayProps) {
  return (
    <div
      className={cn(
        "flex min-h-11 max-w-full items-center gap-2 rounded-[var(--wf-radius-control)] border-2 border-[var(--wf-line)] px-3 text-[13.5px] font-bold text-[var(--wf-ink)]",
        className
      )}
    >
      <StatusIcon isExecuting={isExecuting} result={result} isPendingUpdate={isPendingUpdate} />
      <span className="min-w-0 truncate">{toolLabel(toolCall.name)}</span>
      {isPendingUpdate && (
        <span className="flex-shrink-0 font-semibold text-[var(--wf-muted)]">Fetching prices</span>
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
 * ToolCallList shows one line per kind of step: three trips looked up read as
 * one. The line shows the newest call that is still busy, else the newest.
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

  const isBusy = (call: ToolCall) =>
    executingIds.has(call.id) || pendingUpdateIds.has(call.id) || !resultsByToolCallId.has(call.id);
  const shown = new Map<string, ToolCall>();
  for (const call of toolCalls) {
    const label = toolLabel(call.name);
    const earlier = shown.get(label);
    if (!earlier || isBusy(call) || !isBusy(earlier)) shown.set(label, call);
  }

  return (
    <div className={cn("flex flex-col items-start gap-2", className)}>
      {[...shown].map(([label, toolCall]) => (
        <ToolCallDisplay
          key={label}
          toolCall={toolCall}
          result={resultsByToolCallId.get(toolCall.id)}
          isExecuting={executingIds.has(toolCall.id)}
          isPendingUpdate={pendingUpdateIds.has(toolCall.id)}
        />
      ))}
    </div>
  );
}
