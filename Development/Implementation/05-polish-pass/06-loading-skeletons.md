# 06 — Loading skeletons

## Why

Right now most pages flash empty/blank content while the initial fetch resolves. A consistent skeleton looks pro and tells the user "we're working" without forcing them to second-guess.

## Reusable components

Create `frontend/src/components/mil/Skeleton.tsx`:

```tsx
"use client";

import { cn } from "@/lib/utils";

export function Skeleton({
  className,
  rows = 1,
}: {
  className?: string;
  rows?: number;
}) {
  return (
    <div className="space-y-1">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i}
             className={cn(
               "h-3 mil-skeleton bg-surface-1 animate-pulse",
               className,
             )} />
      ))}
    </div>
  );
}

export function TableSkeleton({ cols = 4, rows = 5 }: { cols?: number; rows?: number }) {
  return (
    <table className="mil-table">
      <thead>
        <tr>
          {Array.from({ length: cols }).map((_, i) => (
            <th key={i}><Skeleton className="w-16 h-3" /></th>
          ))}
        </tr>
      </thead>
      <tbody>
        {Array.from({ length: rows }).map((_, r) => (
          <tr key={r}>
            {Array.from({ length: cols }).map((_, c) => (
              <td key={c}><Skeleton className="w-24 h-3" /></td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function CardSkeleton() {
  return (
    <div className="mil-panel p-4 space-y-2">
      <Skeleton className="w-1/3 h-4" />
      <Skeleton className="w-2/3 h-3" />
      <Skeleton className="w-1/2 h-3" />
    </div>
  );
}
```

Add a small CSS rule to `frontend/src/app/globals.css` (or wherever the mil-* styles live) to control the pulse if Tailwind's `animate-pulse` looks off in this theme:

```css
@keyframes mil-pulse {
  0%, 100% { opacity: 0.4; }
  50% { opacity: 0.8; }
}
.mil-skeleton { animation: mil-pulse 1.4s ease-in-out infinite; }
```

## Usage map

| File | Loading state |
|---|---|
| `app/page.tsx` | `<CardSkeleton>` for each stat card while initial fetch pending |
| `app/attacks/page.tsx` | 3 collapsed-set skeleton rows while sets load |
| `app/brains/page.tsx` (list) | `<TableSkeleton cols={5} rows={3}>` |
| `app/brains/page.tsx` (detail) | version timeline = 3 dim version chips; right panel = `<CardSkeleton>` |
| `app/training/page.tsx` | dropdowns disabled with `loading...` placeholder; job history `<TableSkeleton cols={5}>` |
| `app/evaluation/page.tsx` | when running, the existing `\u25cc SIMULATING...` button stays \u2014 fine |
| `app/progression/page.tsx` | chart placeholder (gray rectangle of `height={280}`) while data loads |
| `app/knowledge/page.tsx` | each tab gets an appropriately-shaped skeleton |
| `app/settings/page.tsx` | `<TableSkeleton cols={6}>` for the list |

## Convention

All pages should follow this pattern:

```tsx
const [data, setData] = useState<Foo | null>(null);
useEffect(() => { fetchFoo().then(setData); }, []);

if (data === null) {
  return <CardSkeleton />;       // or TableSkeleton, etc.
}
// real content
```

Where there's already cached data via `getCached()` (e.g. `frontend/src/app/knowledge/page.tsx:62-67`), keep the optimistic paint and only show skeleton if cache misses.

## Done

- [ ] No page renders empty for >100ms when cold-loading.
- [ ] Skeletons match the layout shape they replace (cards, tables, charts).
- [ ] Pulse animation reads as "loading" not "broken."
