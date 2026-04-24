"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

type ToastKind = "info" | "success" | "error";

export interface ToastOptions {
  message: string;
  kind?: ToastKind;
  durationMs?: number;          // default 4000; 8000 if undo present
  undo?: {
    label?: string;             // default "UNDO"
    onUndo: () => void | Promise<void>;
  };
}

interface ToastItem extends ToastOptions {
  id: number;
}

interface ToastCtx {
  push: (opts: ToastOptions) => void;
}

const Ctx = createContext<ToastCtx | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
    const t = timers.current.get(id);
    if (t) {
      clearTimeout(t);
      timers.current.delete(id);
    }
  }, []);

  const push = useCallback(
    (opts: ToastOptions) => {
      const id = ++seq.current;
      setToasts((prev) => [...prev, { ...opts, id }]);
      const dur = opts.durationMs ?? (opts.undo ? 8000 : 4000);
      const timer = setTimeout(() => dismiss(id), dur);
      timers.current.set(id, timer);
    },
    [dismiss],
  );

  useEffect(() => {
    return () => {
      for (const t of timers.current.values()) clearTimeout(t);
      timers.current.clear();
    };
  }, []);

  return (
    <Ctx.Provider value={{ push }}>
      {children}
      <div className="fixed bottom-4 right-4 z-40 flex flex-col gap-2 max-w-sm">
        {toasts.map((t) => (
          <ToastCard
            key={t.id}
            toast={t}
            onClose={() => dismiss(t.id)}
          />
        ))}
      </div>
    </Ctx.Provider>
  );
}

function ToastCard({
  toast,
  onClose,
}: {
  toast: ToastItem;
  onClose: () => void;
}) {
  const accent =
    toast.kind === "error"
      ? "border-red-900/60 text-danger"
      : toast.kind === "success"
      ? "border-green-700/60"
      : "border-mil";

  return (
    <div
      className={`mil-panel px-3 py-2 min-w-[260px] ${accent}`}
      style={{ background: "var(--surface-0)" }}
    >
      <div className="flex items-start gap-3">
        <div className="flex-1 text-xs leading-relaxed">{toast.message}</div>
        <div className="flex items-center gap-1">
          {toast.undo && (
            <button
              className="mil-btn mil-btn-sm mil-btn-primary"
              onClick={async () => {
                onClose();
                await toast.undo!.onUndo();
              }}
            >
              {toast.undo.label ?? "UNDO"}
            </button>
          )}
          <button
            className="mil-btn mil-btn-sm"
            onClick={onClose}
            title="Dismiss"
          >
            ✕
          </button>
        </div>
      </div>
    </div>
  );
}

export function useToast(): ToastCtx {
  const ctx = useContext(Ctx);
  if (!ctx) {
    // Silent noop if provider missing — easier than throwing during SSR
    return { push: () => {} };
  }
  return ctx;
}
