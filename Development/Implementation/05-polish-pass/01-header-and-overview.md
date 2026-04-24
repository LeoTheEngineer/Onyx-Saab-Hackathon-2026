# 01 — Header clock + Overview redesign + workflow copy

## Header clock

`frontend/src/components/mil/Header.tsx` currently computes `now` at render time and never updates. Replace with a ticking timestamp:

```tsx
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

// ...existing NAV array

function useClockTick(intervalMs = 1000) {
  const [now, setNow] = useState<Date>(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function Header() {
  const pathname = usePathname();
  const now = useClockTick();
  return (
    <header className="border-b border-mil-bright bg-surface-0">
      <div className="px-4 py-2 flex items-center justify-between border-b border-mil">
        {/* ...existing left block... */}
        <div className="flex items-center gap-4 text-xs">
          <span className="text-dim">CLASSIFIED // HACKATHON-USE</span>
          <span className="text-accent mil-glow">
            {now.toISOString().split(".")[0].replace("T", " ")}Z
          </span>
        </div>
      </div>
      <nav className="mil-nav px-4">
        {NAV.map((item) => (
          <Link key={item.href} href={item.href}
                data-state={pathname === item.href ? "active" : "inactive"}
                className="mil-nav-item no-underline">
            {item.label}
          </Link>
        ))}
      </nav>
    </header>
  );
}
```

Verify: open any page, watch the seconds tick. Confirm no render storms (React devtools: only Header re-renders).

## Overview stat cards

Current (`frontend/src/app/page.tsx:41-64`):

- Active Settings
- Attack Plans
- Playbooks
- Knowledge

Replace with **four progress-oriented cards**:

```tsx
<div className="grid grid-cols-4 gap-4 mb-6">
  <Panel title="ACTIVE BRAIN">
    <div className="text-sm mil-value-accent font-bold mb-1">
      {topBrain?.brain_name ?? "\u2014"}
    </div>
    <div className="text-[10px] text-dim">
      {topBrain ? `v${topBrain.active_version_number} \u00b7 best ${Math.round((topBrain.win_rate ?? 0) * 100)}%` : "no trained brains"}
    </div>
  </Panel>
  <Panel title="BEST WIN RATE">
    <div className="text-3xl mil-value-accent font-bold">
      {topBrain ? `${Math.round(topBrain.win_rate * 100)}%` : "\u2014"}
    </div>
    <div className="text-dim text-[10px]">
      {topBrain ? `${topBrain.brain_name} v${topBrain.best_version_number}` : "train a brain"}
    </div>
  </Panel>
  <Panel title="LAST TRAINING">
    <div className="text-sm mil-value-accent font-bold mb-1">
      {lastJob ? lastTrainingHeadline(lastJob, brainsById, setsById) : "\u2014"}
    </div>
    <div className="text-[10px] text-dim">
      {lastJob ? formatRelative(lastJob.completed_at ?? lastJob.started_at) : "no training yet"}
    </div>
  </Panel>
  <Panel title="HARDEST SET">
    <div className="text-sm mil-value-accent font-bold mb-1">
      {hardestSet?.name ?? "\u2014"}
    </div>
    <div className="text-[10px] text-dim">
      {hardestSet ? `${Math.round(hardestSet.avg_win_rate * 100)}% avg across brains` : "\u2014"}
    </div>
  </Panel>
</div>
```

### Data sources

- `topBrain` \u2014 first row from `getLeaderboard()` if any.
- `lastJob` \u2014 most recent completed job from `listTrainingJobs()`.
- `hardestSet` \u2014 for each AttackSet, average the win_rate across all brain versions that ever played it. Pick the set with lowest avg. This aggregation lives in a new API endpoint `GET /api/v1/progression/hardest-sets` (implement alongside this card; return top-5 hardest).

Skip `hardestSet` if it's too much work \u2014 ship the card with `\u2014` fallback and plan to wire it later.

### `lastTrainingHeadline` helper

```tsx
function lastTrainingHeadline(job: TrainingJobDetail, brains: Map<string, Brain>, sets: Map<string, AttackSet>): string {
  if (!job.brain_id || !job.attack_set_id) return "(legacy job)";
  const b = brains.get(job.brain_id);
  const s = sets.get(job.attack_set_id);
  const summary = job.result_summary as any;
  const wins = summary?.wins;
  const total = summary?.total_matches;
  const wr = total ? Math.round((wins / total) * 100) : null;
  return `${b?.name ?? "?"} \u2192 ${wr !== null ? `${wr}%` : "\u2014"} on ${s?.name ?? "?"}`;
}

function formatRelative(iso: string): string {
  const d = new Date(iso);
  const ms = Date.now() - d.getTime();
  if (ms < 60_000) return `${Math.round(ms/1000)}s ago`;
  if (ms < 3600_000) return `${Math.round(ms/60000)}m ago`;
  if (ms < 86400_000) return `${Math.round(ms/3600000)}h ago`;
  return d.toISOString().substring(0, 10);
}
```

## Workflow cards rewrite

The current four cards (WORKFLOW A/B/C/D on `page.tsx:125-187`) reference the old plan-ids flow. Rewrite to match post-Feature-3 reality:

### WORKFLOW A \u2014 First training run
```
1. Go to /attacks. Create a set ("Bomber Saturation"), generate 8 Random plans.
2. Go to /brains. Click "+ NEW BRAIN", name it ("Capital Sentinel").
3. Go to /training. Pick the brain, pick the set, keep save mode on "New version".
   Press TRAIN.
4. When it finishes, the result card links you straight to the new version in /brains.
```

### WORKFLOW B \u2014 Train harder and see improvement
```
1. Generate a second attack set with more varied AI-crafted plans.
2. Train your brain against both sets (train twice).
3. Go to /progression. Pick the brain.
4. The chart shows one line per set; if the brain is learning, lines trend up.
```

### WORKFLOW C \u2014 Compare strategies
```
1. Fork your trained brain ("Aggressive Variant") in /brains.
2. Give the fork a different prompt at training time: "prioritize standoff interception".
3. Head to /progression \u2192 Compare. Pick v3 of each brain, one set.
4. Horizontal bars show which one wins on which metric.
```

### WORKFLOW D \u2014 Stress test a trained brain
```
1. Generate 3\u20135 different attack sets varied in shape.
2. Train the same brain on all of them (separate runs or one large merged set).
3. Check /progression: the brain is robust if every line stays high \u2014 not just one.
```

## "Where is everything stored" footer

Replace the final "WHERE IS EVERYTHING STORED" panel with an accurate list:

```markdown
Database: SQLite at data/simulations.db
Tables: settings, attack_plans, attack_patterns, attack_sets,
        defense_playbooks, brains, brain_versions,
        match_results (now tagged with brain_version_id),
        doctrine_entries, training_jobs
Determinism: RNG seed = hash(attack_plan_id + defense_playbook_id + settings_id)
Scope: All data is per-settings. Switch Settings to work on a different scenario.
```

## Done

- [ ] Header clock ticks every second.
- [ ] Overview shows ACTIVE BRAIN / BEST WIN RATE / LAST TRAINING / HARDEST SET cards.
- [ ] Workflow cards reflect the Brain + Set flow.
- [ ] Footer table is accurate after all features.
