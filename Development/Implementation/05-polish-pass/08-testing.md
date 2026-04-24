# 08 — Testing

## 1. Sanity

```bash
docker compose exec frontend npx tsc --noEmit
```

Should pass. If a missing component import or stale prop type is the issue, fix before moving on.

## 2. Header clock

1. Open any page.
2. Watch the timestamp top-right.
3. Confirm it ticks every second without flicker.
4. Open React DevTools \u2192 Profiler. Re-render time per tick should be <2ms; only `<Header>` re-renders.

## 3. Overview redesign

| Step | Expected |
|---|---|
| Load `/` after at least one training run | ACTIVE BRAIN, BEST WIN RATE, LAST TRAINING, HARDEST SET cards populate |
| `BEST WIN RATE` matches the top row of `/progression` Leaderboard tab | yes |
| `LAST TRAINING` shows headline + relative time (e.g. "5m ago") | yes |
| Workflow cards reference Brains and Sets, not "plans + playbooks" | yes |
| "Where everything is stored" footer lists `attack_sets`, `brains`, `brain_versions` | yes |

## 4. Empty states

Browse fresh (e.g. fresh DB, or filter to a brand-new brain):

- /attacks with 0 sets \u2192 centered card with "+ Create your first set" CTA
- /brains with 0 brains \u2192 centered card with "+ New brain" CTA
- /brains/?id=<empty brain> \u2192 "No versions yet" card with "Go to training" CTA
- /training with 0 brains AND 0 sets \u2192 "Set up first" card
- /progression with brand-new brain \u2192 "No progression data yet" card with link

Verify NONE of these still show the bracketed placeholder (`[ no X ]`).

## 5. Inline confirm

```bash
grep -r "confirm(" frontend/src/app | grep -v "//"
```

Should return zero matches.

For each delete button on Attacks / Brains / Knowledge / Training / Settings:
- Click DEL \u2192 inline CONFIRM/CANCEL appears.
- Click outside or press Esc \u2192 cancels.
- Click CONFIRM \u2192 deletes; spinner appears briefly.

## 6. Knowledge deprecation

| Step | Expected |
|---|---|
| Top nav | KNOWLEDGE not present |
| Overview footer | "Raw data inspector \u2192" link present |
| /settings | "Advanced" panel includes link to /knowledge |
| /knowledge heading | reads "RAW DATA INSPECTOR" |
| All four /knowledge tabs | still load and show data |

## 7. Evaluation brain-first

| Step | Expected |
|---|---|
| Load /evaluation | Brain dropdown shown first; version dropdown auto-fills |
| Filter-by-set narrows attack plan dropdown | yes |
| Toggle Advanced \u2192 override playbook | playbook dropdown becomes editable |
| Run with brain only \u2192 outcome panel shows breadcrumb "Brain v3 \u00d7 Plan name" | yes |
| Replay still plays | yes |

## 8. Loading skeletons

Network throttle to "Slow 3G" in DevTools \u2192 reload each page. Each page should show a skeleton matching the layout shape, not blank space, and replace it cleanly when data lands.

## 9. Destructive guards

| Action | Expected |
|---|---|
| Delete a brain | TypeToConfirm modal appears; danger button disabled until name typed exactly; Esc closes; click-outside closes |
| Delete a settings row | Same |
| Delete an attack set | Inline ConfirmButton (no modal) |
| Delete an attack plan | Inline ConfirmButton |
| Delete a non-active brain version | Inline ConfirmButton |
| Delete an active brain version | Button disabled with tooltip "activate a different version first" |

## 10. Stale-job cleanup (if implemented)

| Step | Expected |
|---|---|
| Force a failed job (e.g. delete the attack set mid-run) | Job ends in `failed` state |
| Reload Overview | Failed job appears in "Stale jobs" panel with one-click ARCHIVE |
| ARCHIVE \u2192 row vanishes from Overview but stays in Job History | yes |

If you skip this card, document it as known-deferred in the README.

## 11. Final regression sweep

Hit every page in nav order, click every primary button at least once, and verify no console errors:

- Overview \u2192 click each workflow link
- Train \u2192 launch a quick training run
- Attacks \u2192 expand a set, generate 1 plan, delete it
- Brains \u2192 view detail, switch versions
- Progression \u2192 each tab
- Evaluate \u2192 run a sim, scrub the replay
- Settings \u2192 view active

Open browser DevTools console. Should be **zero red errors** on every page after navigation.

## Done

When everything in this list checks, the polish pass is complete and the system is demo-ready.
