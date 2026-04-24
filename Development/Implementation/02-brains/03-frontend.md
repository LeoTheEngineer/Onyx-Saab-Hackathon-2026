# 03 — Frontend

## New page: `/brains`

Create `frontend/src/app/brains/page.tsx`. This replaces what `/knowledge` tries to do today, with a brain-centric structure.

### Layout: list view (no brain selected)

```
\u250c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2510
\u2502  \u25a3 BRAINS                                                         \u2502
\u2502  Named, versioned AI defenders. Train to add versions; activate    \u2502
\u2502  a version to use it in evaluation.                                 \u2502
\u251c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2524
\u2502  [+ NEW BRAIN]       Name: [_________]   [CREATE]                   \u2502
\u251c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2524
\u2502  NAME               VERSIONS   ACTIVE    BEST WIN-RATE    STATUS    \u2502
\u2502  Capital Sentinel    3          v3        71%              active   \u2502
\u2502  Aggressive Variant  1          v1        \u2014                active   \u2502
\u2502  Legacy Brain        1          v1        58%              active   \u2502
\u2514\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2518
```

Rows are clickable \u2192 opens detail view.

### Layout: detail view (brain selected)

```
\u250c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2510
\u2502  [\u2190 back]  \u25a3 Capital Sentinel             [RENAME] [DELETE]        \u2502
\u2502  Description: Primary defender, capital-focused doctrine.           \u2502
\u251c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u252c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2524
\u2502  VERSIONS                                      \u2502  SELECTED VERSION   \u2502
\u2502                                                 \u2502                    \u2502
\u2502  \u25cf v3  active  9/12 wins  +3 doctrine         \u2502  v3 \u2014 active       \u2502
\u2502  \u25cb v2          7/12 wins  +1 doctrine         \u2502                    \u2502
\u2502  \u25cb v1          4/12 wins  initial             \u2502  Playbook:         \u2502
\u2502                                                 \u2502    Capital-heavy   \u2502
\u2502  [FORK v3 AS NEW BRAIN]                        \u2502    3 standing      \u2502
\u2502                                                 \u2502    4 triggers      \u2502
\u2502                                                 \u2502                    \u2502
\u2502                                                 \u2502  Doctrine: 18 rules\u2502
\u2502                                                 \u2502    \u2022 Capital non-   \u2502
\u2502                                                 \u2502      negotiable    \u2502
\u2502                                                 \u2502    \u2022 30% reserve   \u2502
\u2502                                                 \u2502    \u2022 ...           \u2502
\u2502                                                 \u2502                    \u2502
\u2502                                                 \u2502  Matches: 12 total \u2502
\u2502                                                 \u2502    [view in        \u2502
\u2502                                                 \u2502     knowledge]     \u2502
\u2502                                                 \u2502                    \u2502
\u2502                                                 \u2502  [ACTIVATE v3]     \u2502
\u2502                                                 \u2502  [DELETE v3]       \u2502
\u2514\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2534\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2518
```

### Routing

Stay on `/brains` for both list and detail; use URL query param for the brain:

```
/brains                \u2192 list view
/brains?id=brn-abc     \u2192 detail view
/brains?id=brn-abc&v=bvr-xyz   \u2192 detail with specific version selected
```

This is simpler than a nested `/brains/[id]/page.tsx` dynamic route, and keeps back-navigation trivial (just clear the query param).

### State

```typescript
const searchParams = useSearchParams();
const router = useRouter();
const brainId = searchParams.get("id");
const versionId = searchParams.get("v");

const [brains, setBrains] = useState<Brain[]>([]);
const [detail, setDetail] = useState<BrainDetail | null>(null);
const [selectedVersion, setSelectedVersion] = useState<BrainVersionDetail | null>(null);
const [creating, setCreating] = useState(false);
const [newName, setNewName] = useState("");
const [forking, setForking] = useState(false);
```

On mount:
- If `brainId` is null: `listBrains()` \u2192 `setBrains(...)`.
- If `brainId` is set: `getBrain(brainId)` \u2192 `setDetail(...)`. Then pick the version to display: `versionId` param, else `active_version_id`, else the latest version. Fetch via `getBrainVersion(brainId, vid)`.

### Key behaviors

- **Activate version** \u2192 `activateBrainVersion(brainId, vid)` \u2192 refetch detail.
- **Fork** \u2192 modal asking for new name, then `branchBrain(...)` \u2192 navigate to the new brain's detail.
- **Delete brain** \u2192 inline confirm \u2192 `deleteBrain(id)` \u2192 back to list.
- **Delete version** \u2192 blocked with toast if version is active ("activate a different version first"); otherwise inline confirm \u2192 refresh.

### Version row rendering

Each version row shows:
- version dot (\u25cf = active, \u25cb = inactive)
- `v{n}`
- scorecard summary: `wins/matches` or `\u2014` if no matches
- delta vs previous version: `+3 doctrine` or `+5% win rate` (computed client-side)

Delta computation:

```typescript
function versionSummary(v: BrainVersion, prev: BrainVersion | undefined): string {
  if (!prev) return v.notes || "initial";
  const dDoc = v.doctrine_entry_count - prev.doctrine_entry_count;
  const wrCur = v.scorecard.win_rate;
  const wrPrev = prev.scorecard.win_rate;
  const parts: string[] = [];
  if (dDoc !== 0) parts.push(`${dDoc > 0 ? "+" : ""}${dDoc} doctrine`);
  if (wrCur !== undefined && wrPrev !== undefined) {
    const d = Math.round((wrCur - wrPrev) * 100);
    if (d !== 0) parts.push(`${d > 0 ? "+" : ""}${d}% win rate`);
  }
  return parts.length ? parts.join(", ") : (v.notes || "no delta");
}
```

## Nav update

Edit `frontend/src/components/mil/Header.tsx`:

```typescript
const NAV = [
  { href: "/", label: "OVERVIEW" },
  { href: "/training", label: "TRAIN" },
  { href: "/attacks", label: "ATTACKS" },
  { href: "/brains", label: "BRAINS" },         // NEW
  { href: "/evaluation", label: "EVALUATE" },
  { href: "/knowledge", label: "KNOWLEDGE" },   // kept; deprecation happens later
  { href: "/settings", label: "SETTINGS" },
];
```

## Overview page update

Add a stat card for Brains (replace one of the existing ones or grow to 5 cards):

```tsx
<Panel title="BRAINS">
  <div className="text-3xl mil-value-accent font-bold">{counts.brains ?? 0}</div>
  <div className="text-dim text-[10px]">AI defenders</div>
</Panel>
```

Update the hero "WHAT THIS SYSTEM IS" copy on `frontend/src/app/page.tsx` to introduce the Brain concept:

> The system trains **Brains** \u2014 named AI defenders that learn from simulated combat. Each training run produces a new Brain version; progression is visible as wins-per-version grows.

## Evaluation page update

The `/evaluation` page currently picks a playbook directly. Layer the Brain concept on top without breaking it:

1. Add a new dropdown **Brain** above the playbook dropdown.
2. When a brain is selected, auto-fill the playbook with that brain's active version's `playbook_id`.
3. Keep "Playbook" dropdown visible but disable it when a brain is chosen; add a small "override" checkbox that re-enables it for manual selection.

This is the minimal change; Feature 3 will fold playbook selection entirely into brain+version.

```typescript
const [brains, setBrains] = useState<Brain[]>([]);
const [brainId, setBrainId] = useState<string>("");
const [overridePlaybook, setOverridePlaybook] = useState(false);

useEffect(() => {
  listBrains().then((r) => setBrains(r.brains));
}, []);

useEffect(() => {
  if (!brainId || overridePlaybook) return;
  const b = brains.find((x) => x.brain_id === brainId);
  if (b?.active_version_id) {
    getBrain(brainId).then((detail) => {
      if (detail.active_version?.playbook_id) {
        setPlaybookId(detail.active_version.playbook_id);
      }
    });
  }
}, [brainId, brains, overridePlaybook]);
```

## Done criteria (frontend)

- [ ] `/brains` list view renders sorted correctly (active first, then recency).
- [ ] Detail view shows version timeline with active-dot marker, scorecard, deltas.
- [ ] Selecting a version updates the right panel with hydrated doctrine + playbook + match count.
- [ ] Activate, fork, delete-version flows all work with inline confirms.
- [ ] Nav includes BRAINS after ATTACKS.
- [ ] Overview stats include brain count.
- [ ] Evaluation page lets you pick a brain, and playbook auto-populates from its active version.
- [ ] No regressions on /attacks, /training, /knowledge, /settings.
