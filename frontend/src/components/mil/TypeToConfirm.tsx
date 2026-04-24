"use client";

import { useEffect, useRef, useState } from "react";

export function TypeToConfirm({
  open,
  expected,
  title,
  description,
  confirmLabel = "DELETE",
  onConfirm,
  onClose,
}: {
  open: boolean;
  expected: string;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  const [val, setVal] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setVal("");
      const id = setTimeout(() => inputRef.current?.focus(), 50);
      return () => clearTimeout(id);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  const valid = val === expected;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
      onClick={onClose}
    >
      <div
        className="mil-panel p-5 max-w-md w-full"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mil-heading text-sm mb-2 text-danger">⚠ {title}</div>
        <div className="text-xs text-dim mb-3 leading-relaxed">{description}</div>
        <div className="text-[11px] text-dim mb-1">
          To confirm, type <span className="font-mono text-foreground">{expected}</span>:
        </div>
        <input
          ref={inputRef}
          className="mil-input w-full mb-3"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          autoComplete="off"
        />
        <div className="flex justify-end gap-2">
          <button
            className="mil-btn mil-btn-sm"
            onClick={onClose}
            disabled={busy}
          >
            CANCEL
          </button>
          <button
            className="mil-btn mil-btn-sm mil-btn-danger"
            disabled={!valid || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
                onClose();
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "◌..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
