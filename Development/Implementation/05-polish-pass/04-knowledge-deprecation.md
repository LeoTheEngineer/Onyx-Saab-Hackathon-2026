# 04 — Knowledge page deprecation

## Why

After Features 1\u20134:
- Doctrine is shown inside Brain version detail.
- Patterns are still useful but rarely the user's entry point.
- Playbooks are owned by Brain versions.
- Matches are filtered by version on the Brain detail page.

The /knowledge page becomes a **raw inspector** \u2014 useful for debugging, but no longer where users start.

## Plan

1. **Demote /knowledge from primary nav.** Move the link to a small footer link on the Overview page ("Raw inspector \u2192") and add it under "Settings" as an advanced option.
2. **Reskin the page**: a single line "RAW DATA INSPECTOR \u2014 use Brains/Attacks for normal flows." at the top, then the existing 4 tabs (slimmed).
3. **Keep all existing functionality.** No deletions \u2014 it's still the only place to look at the full doctrine list across versions, the full pattern table, the raw match list, and any orphaned/legacy playbooks.

## Nav update

In `frontend/src/components/mil/Header.tsx`:

```typescript
const NAV = [
  { href: "/", label: "OVERVIEW" },
  { href: "/training", label: "TRAIN" },
  { href: "/attacks", label: "ATTACKS" },
  { href: "/brains", label: "BRAINS" },
  { href: "/progression", label: "PROGRESSION" },
  { href: "/evaluation", label: "EVALUATE" },
  { href: "/settings", label: "SETTINGS" },
  // Knowledge removed from top nav
];
```

## Footer link on Overview

Inside `frontend/src/app/page.tsx`, near the bottom (above or below the "WHERE IS EVERYTHING STORED" panel):

```tsx
<div className="mt-8 text-center">
  <Link href="/knowledge" className="text-dim text-[11px] underline">
    Raw data inspector \u2192
  </Link>
</div>
```

## Heading on /knowledge itself

In `frontend/src/app/knowledge/page.tsx` heading block:

```tsx
<div className="mb-6 flex justify-between items-end">
  <div>
    <h1 className="mil-heading text-2xl mb-1">\u2317 RAW DATA INSPECTOR</h1>
    <p className="text-dim text-sm tracking-wider">
      ADVANCED \u00b7 PREFER /BRAINS, /ATTACKS, /PROGRESSION FOR NORMAL USE
    </p>
  </div>
  <button onClick={onRefresh} className="mil-btn mil-btn-sm">\u21bb REFRESH</button>
</div>
```

## Settings page link

Add an "Advanced" panel on /settings that links to /knowledge:

```tsx
<Panel title="ADVANCED">
  <Link href="/knowledge" className="text-accent text-xs underline">
    Open raw data inspector \u2192
  </Link>
  <div className="text-[10px] text-dim mt-1">
    Doctrine, patterns, playbooks, and match rows in their unfiltered form.
  </div>
</Panel>
```

## Done

- [ ] /knowledge no longer appears in the top nav.
- [ ] /knowledge page heading reads "RAW DATA INSPECTOR" with "advanced" subtext.
- [ ] Overview footer + Settings page expose the link.
- [ ] All four tabs still load.
