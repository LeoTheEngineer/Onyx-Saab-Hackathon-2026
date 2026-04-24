# 03 — Inline confirm component

## Goal

Replace every `window.confirm(...)` call (browser modal, breaks the C2-console aesthetic) with a small in-page confirm pattern.

## Current `window.confirm` call sites

- `frontend/src/app/training/page.tsx:202` \u2014 delete attack plan
- `frontend/src/app/knowledge/page.tsx:72` \u2014 delete playbook
- `frontend/src/app/settings/page.tsx:58` \u2014 delete settings
- (after Features 1\u20132) anywhere we used the inline pattern from `01-attack-sets/03-frontend.md` should become this component

## Reusable component

Create `frontend/src/components/mil/ConfirmButton.tsx`:

```tsx
"use client";
import { useState, useRef, useEffect } from "react";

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
  title?: string;       // tooltip on hover
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Click-outside cancels
  useEffect(() => {
    if (!armed) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setArmed(false);
    };
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") setArmed(false); };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onEsc);
    };
  }, [armed]);

  const sizeCls = size === "sm" ? "mil-btn-sm" : "";
  const variantCls = variant === "primary" ? "mil-btn-primary" :
                     variant === "danger" ? "mil-btn-danger" : "";

  if (!armed) {
    return (
      <button title={title} disabled={disabled}
              className={`mil-btn ${sizeCls} ${variantCls}`}
              onClick={() => setArmed(true)}>
        {label}
      </button>
    );
  }

  return (
    <span ref={ref} className="inline-flex gap-1">
      <button disabled={busy}
              className={`mil-btn ${sizeCls} mil-btn-danger`}
              onClick={async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); setArmed(false); } }}>
        {busy ? "\u25cc..." : confirmLabel}
      </button>
      <button disabled={busy}
              className={`mil-btn ${sizeCls}`}
              onClick={() => setArmed(false)}>
        {cancelLabel}
      </button>
    </span>
  );
}
```

## Migration

### Training page (delete plan)

Before:
```tsx
const onDeletePlan = async (id: string) => {
  if (!confirm("Delete this attack plan?")) return;
  // ...
};
// ...
<button onClick={() => onDeletePlan(p.plan_id)}
        className="mil-btn mil-btn-sm mil-btn-danger">DEL</button>
```

After:
```tsx
const onDeletePlan = async (id: string) => {
  await deleteAttackPlan(id);
  await refresh();
};
// ...
<ConfirmButton label="DEL" onConfirm={() => onDeletePlan(p.plan_id)} />
```

### Knowledge page (delete playbook)

Same pattern. Drop `confirm()`, use `<ConfirmButton label="DEL" onConfirm={...} />`.

### Settings page (delete settings)

```tsx
<ConfirmButton
  label="DEL"
  onConfirm={() => handleDelete(s.settings_id)}
  title="Match results stay but become orphaned."
/>
```

### Brains / Attack Sets pages (Features 1\u20132)

If the inline-confirm pattern from `01-attack-sets/03-frontend.md` was implemented ad-hoc, rip out that custom state and replace with `<ConfirmButton>`. One source of truth.

## Done

- [ ] Zero `confirm(` calls remain in `frontend/src/app/**/*.tsx`.
  - Verify via grep:
    ```bash
    grep -r "confirm(" frontend/src/app | grep -v "//"
    ```
- [ ] All delete buttons use `<ConfirmButton>`.
- [ ] Click-outside and Esc both cancel an armed confirm.
- [ ] Pending state shows `\u25cc...` while the action runs.
