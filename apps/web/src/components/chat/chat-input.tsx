"use client";

import { useState, useRef, useCallback, type KeyboardEvent, type FormEvent } from "react";
import { Send, Loader2 } from "lucide-react";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

interface ChatInputProps {
  onSend: (message: string) => void | Promise<void>;
  disabled?: boolean;
  isLoading?: boolean;
  placeholder?: string;
  className?: string;
}

/**
 * ChatInput provides a text input with send button for the chat interface.
 * Supports multi-line input with Shift+Enter and submit on Enter.
 */
export function ChatInput({
  onSend,
  disabled = false,
  isLoading = false,
  placeholder = "Ask me to track a trip...",
  className,
}: ChatInputProps) {
  const [value, setValue] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const isDisabled = disabled || isLoading;
  const canSubmit = value.trim().length > 0 && !isDisabled;

  const handleSubmit = useCallback(
    async (e?: FormEvent) => {
      e?.preventDefault();

      if (!canSubmit) {
        return;
      }

      const message = value.trim();
      setValue("");

      // Reset textarea height
      if (textareaRef.current) {
        textareaRef.current.style.height = "auto";
      }

      await onSend(message);
    },
    [canSubmit, value, onSend]
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      // Submit on Enter, but allow Shift+Enter for new lines
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void handleSubmit();
      }
    },
    [handleSubmit]
  );

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      setValue(e.target.value);

      // Auto-resize textarea
      const textarea = e.target;
      textarea.style.height = "auto";
      textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
    },
    []
  );

  return (
    <form
      onSubmit={handleSubmit}
      className={cn("flex items-end gap-2", className)}
    >
      <textarea
        ref={textareaRef}
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        disabled={isDisabled}
        placeholder={placeholder}
        rows={1}
        aria-label="Message input"
        className={cn(
          "block min-h-12 min-w-0 flex-1 resize-none",
          "rounded-[var(--wf-radius-control)] border-2 border-[var(--wf-ink)] bg-[var(--wf-surface)]",
          "px-3 py-[11px] text-[15px] leading-snug text-[var(--wf-ink)]",
          "placeholder:text-[var(--wf-muted)]",
          "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--wf-blue)]",
          "disabled:cursor-default disabled:opacity-45"
        )}
      />

      <Button
        type="submit"
        disabled={!canSubmit}
        aria-label={isLoading ? "Sending message" : "Send message"}
        className="min-h-12 flex-shrink-0"
      >
        {isLoading ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        ) : (
          <Send className="h-4 w-4" aria-hidden="true" />
        )}
        Send
      </Button>
    </form>
  );
}
