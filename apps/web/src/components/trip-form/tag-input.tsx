"use client";

import { useState } from "react";
import { X } from "lucide-react";
import styles from "./tag-input.module.css";

export interface TagInputProps {
  tags: string[];
  onTagsChange: (tags: string[]) => void;
  placeholder: string;
  /** Tags to offer, in the form they are saved. */
  suggestions?: string[];
  /** The tag for what was typed, or null when there is none. Default: the text itself. */
  parse?: (text: string) => string | null;
  /** How a saved tag reads. Default: as saved. */
  format?: (tag: string) => string;
  /** Said when `parse` finds nothing. */
  notFound?: string;
  id?: string;
  disabled?: boolean;
}

const asTyped = (text: string) => text;

export function TagInput({
  tags,
  onTagsChange,
  placeholder,
  suggestions,
  parse = asTyped,
  format = asTyped,
  notFound,
  id,
  disabled = false,
}: TagInputProps) {
  const [inputValue, setInputValue] = useState("");
  const [failed, setFailed] = useState(false);

  const addTag = (text: string) => {
    if (disabled) return;
    const trimmed = text.trim();
    const tag = trimmed && parse(trimmed);
    if (trimmed && !tag) {
      setFailed(true);
      return;
    }
    if (tag && !tags.includes(tag)) {
      onTagsChange([...tags, tag]);
    }
    setInputValue("");
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const text = e.target.value;
    setInputValue(text);
    setFailed(false);
    // Picking from the list is not typing: add it without a press of Enter.
    const typed = (e.nativeEvent as InputEvent).inputType;
    if (!typed || typed === "insertReplacementText") {
      if (suggestions?.some((s) => format(s) === text)) addTag(text);
    }
  };

  const removeTag = (tagToRemove: string) => {
    if (disabled) return;
    onTagsChange(tags.filter((t) => t !== tagToRemove));
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      addTag(inputValue);
    } else if (e.key === "Backspace" && !inputValue && tags.length > 0) {
      removeTag(tags[tags.length - 1]);
    }
  };

  const errorId = `${id ?? "tag"}-error`;
  const datalistId = id ? `${id}-suggestions` : "tag-suggestions";

  return (
    <div className={styles.tagInput} data-unfinished={(failed && !disabled) || undefined}>
      {tags.map((tag) => (
        <span key={tag} className={styles.tag}>
          {format(tag)}
          <button
            type="button"
            className={styles.tagRemove}
            onClick={() => removeTag(tag)}
            aria-label={`Remove ${format(tag)}`}
            disabled={disabled}
          >
            <X size={14} strokeWidth={2.5} aria-hidden="true" />
          </button>
        </span>
      ))}
      <input
        type="text"
        id={id}
        className={styles.tagInputField}
        value={inputValue}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onBlur={() => inputValue && addTag(inputValue)}
        placeholder={tags.length === 0 ? placeholder : ""}
        list={suggestions ? datalistId : undefined}
        disabled={disabled}
        aria-invalid={failed || undefined}
        aria-describedby={failed ? errorId : undefined}
      />
      {failed && notFound && (
        <span id={errorId} role="alert" data-field-error className={styles.notFound}>
          {notFound}
        </span>
      )}
      {suggestions && (
        <datalist id={datalistId}>
          {suggestions
            .filter((s) => !tags.includes(s))
            .map((s) => (
              <option key={s} value={format(s)} />
            ))}
        </datalist>
      )}
    </div>
  );
}
