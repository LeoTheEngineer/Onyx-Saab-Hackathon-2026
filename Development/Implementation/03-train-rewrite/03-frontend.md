# 03 — Frontend

## Rewrite `/training`

Replace `frontend/src/app/training/page.tsx` with a brain-centric layout. The page now reads **Brain \u00d7 Attack Set \u2192 new version**.

### Layout

```
\u250c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2510
\u2502 \u26a1 TRAIN                                                                  \u2502
\u2502 Pick a Brain, pick an Attack Set, decide how to save the result.          \u2502
\u251c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2524
\u2502 \u2460 BRAIN                  \u2502 \u2461 ATTACK SET            \u2502 \u2462 SAVE MODE         \u2502
\u2502                          \u2502                         \u2502                      \u2502
\u2502 Brain:                   \u2502 Set:                    \u2502 \u25c9 New version (v4)  \u2502
\u2502 [Capital Sentinel   \u25be]   \u2502 [Bomber Saturation  \u25be]  \u2502   adds to Capital    \u2502
\u2502                          \u2502   12 plans              \u2502   Sentinel          \u2502
\u2502 Source version:          \u2502 [Manage sets \u2192]         \u2502                      \u2502
\u2502 [v3 (active, 9/12 wins)\u25be]\u2502                         \u2502 \u25cb Overwrite v3      \u2502
\u2502                          \u2502                         \u2502   replaces in place  \u2502
\u2502 [Manage brains \u2192]        \u2502                         \u2502                      \u2502
\u2502                          \u2502                         \u2502 \u25cb Fork as new brain  \u2502
\u2502                          \u2502                         \u2502   Name: [________]   \u2502
\u2502                          \u2502                         \u2502                      \u2502
\u2502                          \u2502                         \u2502 Extra prompt         \u2502
\u2502                          \u2502                         \u2502 (optional):          \u2502
\u2502                          \u2502                         \u2502 [____________]       \u2502
\u251c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2534\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2534\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2524
\u2502                                                                           \u2502
\u2502         [\u26a1 TRAIN CAPITAL SENTINEL v3 \u2192 v4 ON 12 PLANS]                       \u2502
\u2502                                                                           \u2502
\u251c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2524
\u2502 CURRENT JOB (polling)                                                     \u2502
\u2502 \u25cf running \u2014 8 / 12 simulations                                              \u2502
\u2502 progress \u258a\u258a\u258a\u258a\u258a\u258a\u258a\u258a\u258a\u258a\u258a\u258a\u258a\u258a\u258a\u258a\u2591\u2591\u2591\u2591\u2591\u2591                                                 \u2502
\u251c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2524
\u2502 JOB HISTORY (10)                                                           \u2502
\u2502 Brain                 Set                     Status      Versions   Time  \u2502
\u2502 Capital Sentinel      Bomber Saturation       completed   v3\u2192v4      08:21 \u2502
\u2502 Capital Sentinel      Drone Feints            completed   v2\u2192v3      07:44 \u2502
\u2502 (Legacy job)          \u2014                       completed   \u2014          06:12 \u2502
\u2514\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2518
```

### State

```typescript
const [brains, setBrains] = useState<Brain[]>([]);
const [sets, setSets] = useState<AttackSet[]>([]);
const [jobs, setJobs] = useState<TrainingJobDetail[]>([]);

const [brainId, setBrainId] = useState<string>("");
const [sourceVersionId, setSourceVersionId] = useState<string | null>(null);
const [brainDetail, setBrainDetail] = useState<BrainDetail | null>(null);
const [setId, setSetId] = useState<string>("");
const [saveMode, setSaveMode] = useState<SaveMode>("new_version");
const [newBrainName, setNewBrainName] = useState("");
const [extraPrompt, setExtraPrompt] = useState("");

const [activeJobId, setActiveJobId] = useState<string | null>(null);
const [activeJob, setActiveJob] = useState<TrainingJobDetail | null>(null);
const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
```

### Data loading

```typescript
useEffect(() => {
  Promise.all([listBrains(), listAttackSets(), listTrainingJobs()]).then(
    ([b, s, j]) => {
      setBrains(b.brains);
      setSets(s.sets);
      setJobs(j.jobs);
      if (b.brains[0]) setBrainId(b.brains[0].brain_id);
      if (s.sets[0]) setSetId(s.sets[0].set_id);
    },
  );
}, []);

useEffect(() => {
  if (!brainId) { setBrainDetail(null); return; }
  getBrain(brainId).then((d) => {
    setBrainDetail(d);
    setSourceVersionId(d.active_version_id);
  });
}, [brainId]);
```

### Source version dropdown

When a brain has multiple versions, allow picking one as the source (default = active). When a brain is empty (`total_versions === 0`), hide the source dropdown and force `save_mode = new_version` (it'll create v1 from scratch).

```tsx
{brainDetail && brainDetail.versions.length > 0 && (
  <div>
    <div className="mil-label mb-1">Source version</div>
    <select className="mil-select"
            value={sourceVersionId ?? ""}
            onChange={(e) => setSourceVersionId(e.target.value)}>
      {brainDetail.versions.map((v) => {
        const isActive = v.version_id === brainDetail.active_version_id;
        const wr = v.scorecard.win_rate;
        const wrStr = wr !== undefined ? ` \u00b7 ${Math.round(wr * 100)}% wins` : "";
        return (
          <option key={v.version_id} value={v.version_id}>
            v{v.version_number}{isActive ? " (active)" : ""}{wrStr}
          </option>
        );
      })}
    </select>
  </div>
)}
```

### Save mode radio

```tsx
<label className="flex items-start gap-2 text-xs p-2 border border-mil hover:bg-surface-1 cursor-pointer"
       style={{ background: saveMode === "new_version" ? "var(--surface-2)" : undefined }}>
  <input type="radio" checked={saveMode === "new_version"}
         onChange={() => setSaveMode("new_version")} className="accent-green-400 mt-0.5" />
  <span>
    <span className="mil-value">New version</span>
    <span className="text-dim text-[10px] block">
      Appends v{(brainDetail?.total_versions ?? 0) + 1} to {brainDetail?.name ?? "\u2014"}
    </span>
  </span>
</label>
<label /* ... same pattern for overwrite ... */>
  <input type="radio" checked={saveMode === "overwrite"}
         onChange={() => setSaveMode("overwrite")} disabled={!brainDetail?.active_version_id} />
  <span>
    <span className="mil-value">Overwrite source</span>
    <span className="text-dim text-[10px] block">
      Replaces the selected version in place (no history gain)
    </span>
  </span>
</label>
<label>
  <input type="radio" checked={saveMode === "fork_brain"}
         onChange={() => setSaveMode("fork_brain")} />
  <span>
    <span className="mil-value">Fork as new brain</span>
    <span className="text-dim text-[10px] block">
      Clones this brain into a new one; training becomes its v1
    </span>
  </span>
</label>

{saveMode === "fork_brain" && (
  <input type="text" placeholder="New brain name"
         className="mil-input mt-2"
         value={newBrainName}
         onChange={(e) => setNewBrainName(e.target.value)} />
)}
```

### Dynamic submit button label

```typescript
function submitLabel(): string {
  if (!brainDetail || !setId) return "SELECT BRAIN AND SET";
  const set = sets.find((s) => s.set_id === setId);
  const planCount = set?.plan_count ?? 0;
  const nextV = (brainDetail.total_versions ?? 0) + 1;
  if (saveMode === "new_version") {
    return `\u26a1 TRAIN ${brainDetail.name} \u2192 v${nextV} ON ${planCount} PLANS`;
  }
  if (saveMode === "overwrite") {
    const srcN = brainDetail.versions.find((v) => v.version_id === sourceVersionId)?.version_number;
    return `\u26a1 RETRAIN ${brainDetail.name} v${srcN} ON ${planCount} PLANS`;
  }
  return `\u26a1 FORK \u2192 TRAIN NEW BRAIN ON ${planCount} PLANS`;
}
```

### Submit

```typescript
const onTrain = async () => {
  if (!brainId || !setId) return;
  if (saveMode === "fork_brain" && !newBrainName.trim()) {
    setError("Fork mode requires a name for the new brain.");
    return;
  }
  try {
    const res = await train({
      brain_id: brainId,
      attack_set_id: setId,
      save_mode: saveMode,
      source_version_id: sourceVersionId ?? undefined,
      new_brain_name: saveMode === "fork_brain" ? newBrainName : undefined,
      extra_playbook_prompt: extraPrompt,
    });
    setActiveJobId(res.job_id);
  } catch (e) { setError(String(e)); }
};
```

### Active job polling

Already exists in the current training page (see `frontend/src/app/training/page.tsx:92-112`). Keep it, but call `getTrainingJobDetail` (the richer endpoint) instead of `getTrainingJob` so you see brain/set/version context.

### Completion summary

When `activeJob.status === "completed"`, replace the "Current Job" panel with a **result card**:

```tsx
{activeJob.status === "completed" && activeJob.result_summary && (
  <Panel title="TRAINING COMPLETE" badge="\u2713">
    <div className="text-sm mil-value-accent mb-2">
      {brainDetail?.name} v{prevVersionNumber} \u2192 v{newVersionNumber}
    </div>
    <MetricRow label="Matches" value={activeJob.result_summary.total_matches as number} />
    <MetricRow label="Wins"
               value={`${activeJob.result_summary.wins} (was ${prevWins ?? "\u2014"})`}
               accent />
    <MetricRow label="Avg fitness"
               value={(activeJob.result_summary.avg_fitness as number).toFixed(1)} />
    <MetricRow label="Doctrine additions"
               value={(activeJob.result_summary.doctrine_updates as any).additions} />
    <hr className="mil-divider" />
    <Link href={`/brains?id=${activeJob.brain_id}&v=${activeJob.result_brain_version_id}`}
          className="mil-btn mil-btn-primary w-full text-center">
      VIEW NEW VERSION \u2192
    </Link>
  </Panel>
)}
```

`prevVersionNumber`, `newVersionNumber`, `prevWins` come from looking up the brain detail before and after the job. Keep the pre-job snapshot in state:

```typescript
const [preJobBrain, setPreJobBrain] = useState<BrainDetail | null>(null);
// when starting a job:
setPreJobBrain(brainDetail);
```

### Job history table

Stays mostly the same, but add columns:

- Brain name (lookup from `brain_id`; show "(Legacy)" if null)
- Set name (lookup from `attack_set_id`; "\u2014" if null)
- Version transition: `v{prev}\u2192v{result}` if known; "\u2014" for legacy jobs

```tsx
<td>
  {j.brain_id
    ? (brains.find((b) => b.brain_id === j.brain_id)?.name ?? j.brain_id.substring(0, 10))
    : <span className="text-dim">(legacy)</span>}
</td>
<td>
  {j.attack_set_id
    ? (sets.find((s) => s.set_id === j.attack_set_id)?.name ?? j.attack_set_id.substring(0, 10))
    : "\u2014"}
</td>
```

## Done criteria (frontend)

- [ ] /training loads with dropdowns for Brain, Source version, Attack Set.
- [ ] Save mode radios work; fork requires a name.
- [ ] Submit label reflects current choices dynamically.
- [ ] Starting a job polls progress in real-time.
- [ ] On completion, shows a summary card with prev\u2192new version and a link to /brains.
- [ ] Job history table shows brain, set, version transition columns.
- [ ] Works for empty brain (no source version, new_version only).
- [ ] No regression on /attacks (left nav still routes correctly).
