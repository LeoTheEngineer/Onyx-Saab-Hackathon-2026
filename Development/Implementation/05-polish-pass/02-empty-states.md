# 02 — Empty states

## Goal

Replace every "[ no X yet ]" / "[ empty ]" flat-text placeholder with a centered, branded empty-state card that includes a CTA pointing the user to the next action.

## Reusable component

Create `frontend/src/components/mil/EmptyState.tsx`:

```tsx
import Link from "next/link";
import type { ReactNode } from "react";

export function EmptyState({
  title,
  description,
  ctaLabel,
  ctaHref,
  ctaOnClick,
  icon = "\u25cb",
}: {
  title: string;
  description: ReactNode;
  ctaLabel?: string;
  ctaHref?: string;
  ctaOnClick?: () => void;
  icon?: string;
}) {
  const Cta = () => {
    if (!ctaLabel) return null;
    if (ctaHref) {
      return (
        <Link href={ctaHref}
              className="mil-btn mil-btn-primary inline-block mt-4 no-underline">
          {ctaLabel}
        </Link>
      );
    }
    return (
      <button onClick={ctaOnClick}
              className="mil-btn mil-btn-primary mt-4">
        {ctaLabel}
      </button>
    );
  };
  return (
    <div className="text-center py-10 px-4 border border-dashed border-mil bg-surface-0">
      <div className="text-2xl text-dim mb-2">{icon}</div>
      <div className="mil-heading text-sm mb-1">{title}</div>
      <div className="text-xs text-dim max-w-sm mx-auto leading-relaxed">{description}</div>
      <Cta />
    </div>
  );
}
```

## Usage map

| File | Old text | New EmptyState |
|---|---|---|
| `app/attacks/page.tsx` | `[ no attack sets yet ... ]` | title="No attack sets yet"; cta="+ Create your first set"; onClick=createForm |
| `app/brains/page.tsx` (list) | none today \u2014 add | title="No brains yet"; description="A brain is a named, versioned AI defender."; cta="+ New brain"; onClick=create |
| `app/brains/page.tsx` (detail, no versions) | none today | title="No versions yet"; description="Train this brain in /training to add v1."; cta="Go to training"; href="/training" |
| `app/training/page.tsx` (job history empty) | `[ no jobs yet ]` | title="No training runs yet"; description="Pick a brain and a set, then press TRAIN."; (no CTA, instructional) |
| `app/training/page.tsx` (no brains AND no sets) | n/a | title="Set up first"; description="You need at least one brain and one attack set to train."; cta="Go to /attacks"; href="/attacks" |
| `app/evaluation/page.tsx` (no plans) | n/a | title="No attack plans yet"; description="Generate some via /attacks."; href="/attacks" |
| `app/evaluation/page.tsx` (no playbooks/brains) | "Run a Training job to generate one." | title="No defenders yet"; description="Train at least one brain to evaluate its performance."; href="/training" |
| `app/progression/page.tsx` (no data) | "[ not enough data yet ]" | title="No progression data yet"; description="Train this brain on at least one attack set to see the curve."; href="/training" |
| `app/knowledge/page.tsx` various tabs | "[ doctrine is empty ]" / `[ empty ]` / `[ no matches yet ]` | title appropriate; description="Run training to populate."; href="/training" |
| `app/settings/page.tsx` ("[ NO SETTINGS ]") | flat | title="No settings yet"; description="Create one from the scenario template."; (no CTA, form is right next to it) |

## Migration

Search for the literal `[ ` token in `frontend/src/app/**` and replace each instance using the table above. Keep the file structure; just swap the placeholder JSX block with `<EmptyState ... />`.

## Done

- [ ] No `[ ... ]` placeholder strings remain in user-facing JSX.
- [ ] Each empty state is centered, has dashed border, icon, title, description, and (where applicable) CTA.
- [ ] CTAs route to a sensible next step.
