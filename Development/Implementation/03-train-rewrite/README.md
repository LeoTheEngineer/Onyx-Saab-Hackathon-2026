# Feature 3 — Train Rewrite

## What we're building

Rewrite the training flow to be **Brain \u00d7 Attack Set \u2192 new Brain Version**. The core training logic (generate playbook, run sims, analyze, synthesize doctrine) stays; the inputs and outputs change.

## Why

Today (see `backend/src/application/training_orchestrator.py:82-115`):
- Training takes a **list of plan ids** and an **optional playbook id**.
- It produces a **new playbook + doctrine mutations**, scattered loosely.

With Features 1 and 2 shipped, the right inputs are:
- An **Attack Set** (unit of enemy scenarios).
- A **Brain** (optionally a specific source version to build on).

The right output is:
- A **new `BrainVersion`** owned by that brain, with playbook + doctrine snapshot + scorecard.

This closes the loop: the user picks "Capital Sentinel v3" + "Bomber Saturation" and gets back "Capital Sentinel v4" with visible deltas. Progression becomes a first-class artifact, not an inferred relationship.

## Scope

- **Orchestrator signature change**: `start_job(brain_id, attack_set_id, mode, ...)` replaces the plan-id-list form.
- **Training job row** gains `brain_id`, `source_version_id`, `attack_set_id`, `result_brain_version_id`, `save_mode` columns.
- **Three save modes**:
  - `new_version` (default) \u2014 creates a new `BrainVersion`, auto-activates it.
  - `overwrite` \u2014 replaces the source version's playbook/doctrine/scorecard in place. Rare; used when iterating fast.
  - `fork_brain` \u2014 creates a new `Brain` whose v1 is this training output (equivalent to branch + train).
- **Match results** are now written with `brain_version_id` set correctly.
- **New `/training` page layout** fronts this: brain picker + attack set picker + save-mode radio.
- **Old "plan-id list" endpoint stays** but is marked deprecated \u2014 useful only for low-level/CLI callers.

## Key behavior: what counts as "new"?

A training run is **semantically** a new brain version even if:
- No doctrine changed (nothing learned),
- No playbook changed (LLM produced identical output).

We still create a new row, because:
1. The scorecard is different (different attack set, different results).
2. Version history stays a continuous timeline.
3. Users can always prune empty versions later (Feature 5 polish).

Exception: if `save_mode=overwrite`, no new row is created.

## Files

| File | Purpose |
|---|---|
| `README.md` | this file |
| `01-orchestrator.md` | Training orchestrator rewrite |
| `02-api.md` | New endpoints and schemas |
| `03-frontend.md` | New /training page layout |
| `04-testing.md` | Verification |

## Order of work

1. `01-orchestrator.md` \u2014 backend changes (domain + application layer).
2. `02-api.md` \u2014 thin API wrapper over the new orchestrator signature.
3. `03-frontend.md` \u2014 rewrite /training page.
4. `04-testing.md` \u2014 walk the full loop.

## Done criteria

- [ ] Starting a training run with `mode=new_version` creates a new `BrainVersion`, sets it active, writes matches with `brain_version_id`.
- [ ] `mode=overwrite` does not create a new version row; scorecard and playbook on the source version update.
- [ ] `mode=fork_brain` creates a new Brain whose v1 is the training output.
- [ ] /training page lists Brains + Attack Sets; start button works end-to-end.
- [ ] Job completion shows: "Capital Sentinel v3 \u2192 v4. 9/12 wins (was 7/12). +2 doctrine."
- [ ] Legacy plan-id-list endpoint still callable (regression safety).
- [ ] No regressions on /evaluation, /brains, /attacks.
