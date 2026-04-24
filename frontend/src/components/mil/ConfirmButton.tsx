"use client";

import { useEffect, useRef, useState } from "react";

export function ConfirmButton({
  label,
  confirmLabel = "CONFIRM",
  cancelLabel = "CANCEL",
  onConfirm,
  variant = "danger",
  size = "sm",
  disabled = false,
  title,
}: {
  label: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void | Promise<void>;
  variant?: "danger" | "primary" | "default";
  size?: "sm" | "md";
  disabled?: boolean;
  title?: string;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!armed) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setArmed(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setArmed(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [armed]);

  const sizeCls = size === "sm" ? "mil-btn-sm" : "";
  const variantCls =
    variant === "primary"
      ? "mil-btn-primary"
      : variant === "danger"
      ? "mil-btn-danger"
      : "";

  if (!armed) {
    return (
      <button
        title={title}
        disabled={disabled}
        className={`mil-btn ${sizeCls} ${variantCls}`}
        onClick={() => setArmed(true)}
      >
        {label}
      </button>
    );
  }

  return (
    <span ref={ref} className="inline-flex gap-1">
      <button
        disabled={busy}
        className={`mil-btn ${sizeCls} mil-btn-danger`}
        onClick={async () => {
          setBusy(true);
          try {
            await onConfirm();
          } finally {
            setBusy(false);
            setArmed(false);
          }
        }}
      >
        {busy ? "◌..." : confirmLabel}
      </button>
      <button
        disabled={busy}
        className={`mil-btn ${sizeCls}`}
        onClick={() => setArmed(false)}
      >
        {cancelLabel}
      </button>
    </span>
  );
}
