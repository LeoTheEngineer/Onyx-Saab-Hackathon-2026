# 07 — Destructive-action guards

## Why

Inline confirms (Feature 5 \u00b7 03) are good for low-stakes deletes (a single attack plan, a single playbook). For **high-stakes destructive actions** \u2014 deleting an entire Brain (with all its history) \u2014 we want a stronger guard so a stray click during the demo doesn't destroy work.

Pattern: **type-the-name** confirmation, like GitHub repo deletion.

## Reusable component

Create `frontend/src/components/mil/TypeToConfirm.tsx`:

```tsx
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
  expected: string;             // user must type this exactly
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
      setTimeout(() => inputRef.current?.focus(), 50);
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
         onClick={onClose}>
      <div className="mil-panel p-5 max-w-md w-full" onClick={(e) => e.stopPropagation()}>
        <div className="mil-heading text-sm mb-2 text-danger">\u26a0 {title}</div>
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
          <button className="mil-btn mil-btn-sm" onClick={onClose} disabled={busy}>
            CANCEL
          </button>
          <button
            className="mil-btn mil-btn-sm mil-btn-danger"
            disabled={!valid || busy}
            onClick={async () => {
              setBusy(true);
              try { await onConfirm(); onClose(); }
              finally { setBusy(false); }
            }}>
            {busy ? "\u25cc..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
```

## Usage: brain delete

In `frontend/src/app/brains/page.tsx` detail view:

```tsx
const [confirmDeleteBrain, setConfirmDeleteBrain] = useState(false);

// ... in the detail header actions ...
<button className="mil-btn mil-btn-sm mil-btn-danger"
        onClick={() => setConfirmDeleteBrain(true)}>
  DELETE
</button>

<TypeToConfirm
  open={confirmDeleteBrain}
  expected={detail?.name ?? ""}
  title="Delete brain"
  description={
    <>
      This will permanently delete <span className="text-foreground">{detail?.name}</span> and all
      its <span className="text-foreground">{detail?.total_versions}</span> version(s). Match
      results and playbooks remain in the database but become orphaned. Cannot be undone.
    </>
  }
  onConfirm={async () => {
    if (!detail) return;
    await deleteBrain(detail.brain_id);
    router.push("/brains");
  }}
  onClose={() => setConfirmDeleteBrain(false)}
/>
```

## When to use Type-to-Confirm vs ConfirmButton

| Action | Guard |
|---|---|
| Delete a single attack plan | ConfirmButton |
| Delete a single playbook (raw inspector) | ConfirmButton |
| Delete an attack set | ConfirmButton |
| Delete a brain version (not active) | ConfirmButton |
| **Delete a Brain** | **TypeToConfirm** |
| **Delete a Settings row** | **TypeToConfirm** |
| Re-run training on a set (overwrite) | inline confirm radio + submit, no modal needed |

Update `frontend/src/app/settings/page.tsx` delete button to use `TypeToConfirm` with `expected = settings.name`.

## Done

- [ ] `TypeToConfirm` exists.
- [ ] Brain delete uses it.
- [ ] Settings delete uses it.
- [ ] Lower-stakes deletes still use ConfirmButton.
- [ ] Esc closes; click-outside closes; valid name unlocks the danger button.
