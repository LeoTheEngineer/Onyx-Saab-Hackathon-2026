# 05 — Evaluation page: brain-first

## Why

Today /evaluation picks a Playbook directly. With Brains as the user-facing concept, the natural flow is: pick a Brain (and optionally a specific version), pick an Attack, run.

## New layout

```
\u250c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2510
\u2502 \u25c9 EVALUATE                                                                  \u2502
\u2502 Run a Brain version vs a single attack plan. See replay + metrics.         \u2502
\u251c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u252c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u252c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2524
\u2502 CONFIG                       \u2502 TACTICAL DISPLAY                  \u2502 OUTCOME       \u2502
\u2502                              \u2502                                  \u2502              \u2502
\u2502 Brain                        \u2502     [ ... PixiJS map ... ]        \u2502 Win / Loss   \u2502
\u2502 [ Capital Sentinel    \u25be ]    \u2502                                  \u2502 fitness 78   \u2502
\u2502 Version                      \u2502                                  \u2502 ...          \u2502
\u2502 [ v3 (active)  9/12 wins\u25be ]  \u2502                                  \u2502              \u2502
\u2502                              \u2502                                  \u2502              \u2502
\u2502 Attack plan                  \u2502                                  \u2502              \u2502
\u2502 [ filter by set: any  \u25be ]    \u2502                                  \u2502              \u2502
\u2502 [ Bomber wave A      \u25be ]    \u2502                                  \u2502              \u2502
\u2502                              \u2502                                  \u2502              \u2502
\u2502 \u25b8 ADVANCED                   \u2502                                  \u2502              \u2502
\u2502   \u2503 override playbook        \u2502                                  \u2502              \u2502
\u2502   \u2503 [ playbook \u25be ]          \u2502                                  \u2502              \u2502
\u2502   \u2503 [ ] include AI analysis  \u2502                                  \u2502              \u2502
\u2502                              \u2502                                  \u2502              \u2502
\u2502 [ \u25b6 RUN EVALUATION ]         \u2502                                  \u2502              \u2502
\u2514\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2534\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2534\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2518
```

## Behavior

- **Brain dropdown** lists all brains (active first).
- **Version dropdown** auto-fills to the brain's `active_version_id` and lists all versions with their scorecard.
- **Attack plan dropdown**: introduce a small **"filter by set"** dropdown above it. When a set is picked, only plans in that set are shown. Default = "any" (lists all plans).
- **Advanced section** (collapsed by default):
  - Override playbook: lets users hand-pick a playbook independent of the brain version. Useful for legacy playbooks.
  - Include AI analysis: existing checkbox.
- **Run** posts the resolved `playbook_id` (from version unless overridden) and the chosen `attack_plan_id`.

## State / wiring

Replace the brain-attaching logic from Feature 2's incremental update (`02-brains/03-frontend.md`) with the proper version-aware version. Approximate:

```typescript
const [brains, setBrains] = useState<Brain[]>([]);
const [brainId, setBrainId] = useState<string>("");
const [brainDetail, setBrainDetail] = useState<BrainDetail | null>(null);
const [versionId, setVersionId] = useState<string>("");
const [overridePlaybook, setOverridePlaybook] = useState(false);
const [playbookId, setPlaybookId] = useState<string>("");

const [sets, setSets] = useState<AttackSet[]>([]);
const [filterSetId, setFilterSetId] = useState<string>("");   // "" = any
const [plans, setPlans] = useState<AttackPlan[]>([]);
const [attackId, setAttackId] = useState<string>("");

useEffect(() => {
  Promise.all([listBrains(), listAttackSets(), listAttackPlans()]).then(([b, s, p]) => {
    setBrains(b.brains); setSets(s.sets); setPlans(p.plans);
    if (b.brains[0]) setBrainId(b.brains[0].brain_id);
    if (p.plans[0]) setAttackId(p.plans[0].plan_id);
  });
}, []);

useEffect(() => {
  if (!brainId) return;
  getBrain(brainId).then((d) => {
    setBrainDetail(d);
    setVersionId(d.active_version_id ?? "");
    if (d.active_version?.playbook_id && !overridePlaybook) {
      setPlaybookId(d.active_version.playbook_id);
    }
  });
}, [brainId, overridePlaybook]);

useEffect(() => {
  if (!versionId || overridePlaybook || !brainDetail) return;
  const v = brainDetail.versions.find((x) => x.version_id === versionId);
  if (v) setPlaybookId(v.playbook_id);
}, [versionId, overridePlaybook, brainDetail]);

const filteredPlans = useMemo(() => {
  if (!filterSetId) return plans;
  const set = sets.find((s) => s.set_id === filterSetId);
  if (!set) return plans;
  const allowed = new Set(set.plan_ids);
  return plans.filter((p) => allowed.has(p.plan_id));
}, [filterSetId, plans, sets]);
```

## Submit

The existing `runEvaluation({ attack_plan_id, defense_playbook_id, analyze })` keeps working. Just feed `playbookId` resolved from the brain version.

## Result panel

Add at the top of the Outcome panel a small breadcrumb of what just ran:

```tsx
<div className="mb-2 text-[11px] text-dim">
  {brainDetail?.name} v{brainDetail?.versions.find((v) => v.version_id === versionId)?.version_number}
  &nbsp;\u00d7&nbsp;
  {plans.find((p) => p.plan_id === attackId)?.name}
</div>
```

So users always know what produced the outcome.

## Done

- [ ] Brain + version are the primary selectors.
- [ ] Set filter narrows the attack plan dropdown.
- [ ] Playbook only shown under "Advanced" (collapsed by default).
- [ ] Outcome panel includes breadcrumb.
- [ ] Existing replay + metrics flow unchanged.
