"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Minimal inline-edit primitive. Click the pencil (or the value itself) to
 * switch into an input; Enter commits, Esc cancels, click-outside cancels.
 *
 * Pass `multiline` for descriptions; otherwise renders a single-line input.
 */
export function InlineEdit({
  value,
  onSubmit,
  placeholder,
  className = "",
  multiline = false,
  emptyLabel = "add…",
  label,
}: {
  value: string;
  onSubmit: (next: string) => void | Promise<void>;
  placeholder?: string;
  className?: string;
  multiline?: boolean;
  emptyLabel?: string;
  label?: string;        // accessibility label, shown on pencil tooltip
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  useEffect(() => {
    if (!editing) return;
    setTimeout(() => inputRef.current?.focus(), 20);
  }, [editing]);

  useEffect(() => {
    if (!editing) return;
    const onDoc = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setEditing(false);
        setDraft(value);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [editing, value]);

  const commit = async () => {
    const next = draft.trim();
    if (!next || next === value) {
      setEditing(false);
      setDraft(value);
      return;
    }
    setBusy(true);
    try {
      await onSubmit(next);
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    setEditing(false);
    setDraft(value);
  };

  if (editing) {
    return (
      <span ref={containerRef} className={`inline-flex items-center gap-1 ${className}`}>
        {multiline ? (
          <textarea
            ref={inputRef as React.RefObject<HTMLTextAreaElement>}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="mil-textarea flex-1"
            rows={2}
            placeholder={placeholder}
            onKeyDown={(e) => {
              if (e.key === "Escape") cancel();
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) commit();
            }}
            disabled={busy}
          />
        ) : (
          <input
            ref={inputRef as React.RefObject<HTMLInputElement>}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="mil-input flex-1"
            placeholder={placeholder}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commit();
              } else if (e.key === "Escape") {
                cancel();
              }
            }}
            disabled={busy}
          />
        )}
        <button
          className="mil-btn mil-btn-sm mil-btn-primary"
          onClick={commit}
          disabled={busy}
        >
          {busy ? "◌" : "✓"}
        </button>
        <button className="mil-btn mil-btn-sm" onClick={cancel} disabled={busy}>
          ✕
        </button>
      </span>
    );
  }

  const visible = value || "";
  return (
    <span
      className={`inline-flex items-center gap-1 group cursor-text ${className}`}
      onClick={() => setEditing(true)}
      title={label ?? "Click to edit"}
    >
      {visible ? (
        <span>{visible}</span>
      ) : (
        <span className="text-dim italic">{emptyLabel}</span>
      )}
      <button
        className="mil-btn mil-btn-sm opacity-0 group-hover:opacity-100 transition-opacity"
        onClick={(e) => {
          e.stopPropagation();
          setEditing(true);
        }}
        title={label ?? "Rename"}
      >
        ✎
      </button>
    </span>
  );
}
