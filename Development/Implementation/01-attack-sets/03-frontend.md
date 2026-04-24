# 03 — Frontend

## New page: `/attacks`

Create `frontend/src/app/attacks/page.tsx`. Replaces what the right column of `/training` does today, plus more.

### Layout

```
┌────────────────────────────────────────────────────────────────────┐
│ HEADER (nav now includes "ATTACKS" between TRAIN and EVALUATE)     │
├────────────────────────────────────────────────────────────────────┤
│ ⌕ ATTACK LIBRARY                                                   │
│ Organize enemy attack scenarios into named sets.                   │
├──────────────────┬─────────────────────────────────────────────────┤
│ CREATE / IMPORT  │  ATTACK SETS (collapsible)                      │
│                  │                                                  │
│ [+ NEW SET]      │  \u25be Bomber Saturation                 [12 plans] \u22ef  │
│                  │    Plans:                                        │
│ Name:  [______]  │      \u2022 Plan a7c \u2014 Wave on Arktholm       [DEL]    │
│ [CREATE]         │      \u2022 Plan 9b2 \u2014 Feint + main strike    [DEL]    │
│                  │      ...                                         │
│                  │    [+ GENERATE MORE \u25be]                           │
│                  │      (\u25cf Random)  (\u25cb AI)                         │
│                  │      count: [8]  seed: [42]                      │
│                  │      [GENERATE INTO SET]                         │
│                  │                                                  │
│                  │  \u25b8 Drone Feints                         [40 plans] \u22ef  │
│                  │  \u25b8 Ungrouped (backfilled)                [4 plans] \u22ef  │
└──────────────────┴─────────────────────────────────────────────────┘
```

### State

```typescript
const [sets, setSets] = useState<AttackSet[]>([]);
const [expandedSet, setExpandedSet] = useState<string | null>(null);
const [expandedDetail, setExpandedDetail] = useState<AttackSetDetail | null>(null);
const [newSetName, setNewSetName] = useState("");
const [genMode, setGenMode] = useState<"random" | "ai">("random");
const [genCount, setGenCount] = useState(8);
const [genSeed, setGenSeed] = useState(() => Date.now() % 10000);
const [genPrompt, setGenPrompt] = useState("Multi-wave bomber attack on Arktholm with drone feints.");
const [generatingFor, setGeneratingFor] = useState<string | null>(null);
```

### Behavior

- **Click a set header** → toggles expanded. On expand, fetch `getAttackSet(id)` and cache in `expandedDetail`. Collapse clears.
- **Create set** → `createAttackSet({ name })`, refresh list, auto-expand the new one.
- **Generate into set** → shown only when a set is expanded. Posts to `generateIntoSet(id, ...)`. Progress indicator while running.
- **Delete plan from set** → calls new endpoint `DELETE /attack-sets/{id}/plans/{plan_id}`. Plan still exists in the global plan list; just removed from this set.
- **Delete set** → confirm inline (not `window.confirm`), then call `deleteAttackSet(id)`.

### Empty state

When no sets exist, show a centered CTA card:

```
[ no attack sets yet ]

An attack set is a named collection of enemy plans \u2014
generate a batch, name it, and train against it.

[+ CREATE YOUR FIRST SET]
```

### Inline confirm pattern

Replace `window.confirm` usage from existing pages (e.g. `training/page.tsx:202`, `knowledge/page.tsx:72`) with:

```tsx
const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
// ...
{confirmingDelete === set.set_id ? (
  <span className="flex gap-1">
    <button className="mil-btn mil-btn-sm mil-btn-danger"
            onClick={() => doDelete(set.set_id)}>CONFIRM</button>
    <button className="mil-btn mil-btn-sm"
            onClick={() => setConfirmingDelete(null)}>CANCEL</button>
  </span>
) : (
  <button className="mil-btn mil-btn-sm mil-btn-danger"
          onClick={() => setConfirmingDelete(set.set_id)}>DEL</button>
)}
```

(This pattern is a preview of the Feature 5 polish pass. Use it here so we don't have to come back later.)

## Nav update

Edit `frontend/src/components/mil/Header.tsx`. Insert `ATTACKS` between `TRAIN` and `EVALUATE`:

```typescript
const NAV = [
  { href: "/", label: "OVERVIEW" },
  { href: "/training", label: "TRAIN" },
  { href: "/attacks", label: "ATTACKS" },
  { href: "/evaluation", label: "EVALUATE" },
  { href: "/knowledge", label: "KNOWLEDGE" },
  { href: "/settings", label: "SETTINGS" },
];
```

## Training page update (minimal)

For Feature 1 we keep the Training page mostly intact but switch the right-hand "Attack Library" panel to **select a set** rather than browse individual plans:

1. Remove the `groupKeyOf` / `groupLabel` tag-parsing logic in `training/page.tsx:29-45` \u2014 no longer needed.
2. Replace `listAttackPlans()` call with `listAttackSets()`.
3. The left "Start Training" panel now reads `selectedSet` (single id) instead of `selectedPlans` (set of ids). The backend still expects plan ids; resolve them by hydrating the set via `getAttackSet(id)` just before calling `startTraining`.
4. The "Generate" sub-panel on the left becomes a **link**: "Manage sets \u2192 /attacks". Generation logic moves entirely to the Attacks page.

Feature 3 will rewrite this page more heavily; for now this is the minimal change to keep training working.

### Changes in `training/page.tsx`

```typescript
// BEFORE
const [plans, setPlans] = useState<AttackPlan[]>([]);
const [selectedPlans, setSelectedPlans] = useState<Set<string>>(new Set());
// ...
<Panel title={`ATTACK SETS (${groups.length} groups...)`}>
  {/* collapsible groups UI */}
</Panel>

// AFTER
const [sets, setSets] = useState<AttackSet[]>([]);
const [selectedSetId, setSelectedSetId] = useState<string>("");
// ...
<Panel title="SELECT ATTACK SET">
  <select value={selectedSetId}
          onChange={(e) => setSelectedSetId(e.target.value)}
          className="mil-select">
    <option value="">\u2014 Pick a set \u2014</option>
    {sets.map((s) => (
      <option key={s.set_id} value={s.set_id}>
        {s.name} ({s.plan_count} plans)
      </option>
    ))}
  </select>
  <Link href="/attacks" className="mil-btn mil-btn-sm block text-center mt-2">
    MANAGE SETS \u2192
  </Link>
</Panel>
```

Then in `onStartTraining`:

```typescript
const onStartTraining = async () => {
  if (!selectedSetId) return;
  const detail = await getAttackSet(selectedSetId);
  const planIds = detail.plans.map((p) => p.plan_id);
  // existing startTraining call, now with planIds from the set
  await startTraining({
    attack_plan_ids: planIds,
    defense_playbook_id: playbookId || null,
    extra_playbook_prompt: extraPrompt,
  });
};
```

## Overview page update

Replace the "ATTACK PLANS" stat card on `frontend/src/app/page.tsx:48-52` with:

```tsx
<Panel title="ATTACK SETS">
  <div className="text-3xl mil-value-accent font-bold">{counts.attack_sets ?? 0}</div>
  <div className="text-dim text-[10px]">
    {counts.attack_plans ?? 0} total plans
  </div>
</Panel>
```

## Workflow cards on Overview

Update the workflow copy in `page.tsx` (the WORKFLOW A/B/C/D panels, lines 125-187) to reference Attack Sets instead of ungrouped plans. Touch sparingly \u2014 Feature 3 & 4 will rewrite these.

Minimal change for Feature 1: in WORKFLOW A step 1, change

> "In the left Generate Attacks panel, create a batch..."

to

> "Visit [/attacks](#), create an Attack Set, and populate it with Random \u00d7 8 plans."

## Done criteria (frontend)

- [ ] `/attacks` page renders, lists sets, expands to show plans.
- [ ] Create Set flow works; new set appears and can be expanded.
- [ ] Generate-into-set flow works for both Random and AI modes.
- [ ] Plans show up in the expanded detail with name + action count.
- [ ] Training page's set picker lists sets and starts training successfully.
- [ ] Nav shows ATTACKS between TRAIN and EVALUATE on all pages.
- [ ] No regressions on /evaluation, /knowledge, /settings.
