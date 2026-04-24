# Feature 2 — Brains

## What we're building

Introduce the **Brain** — a named, versioned AI defender that bundles doctrine + a generated playbook + scorecard. Replaces the current model where doctrine is global and playbooks are floating artifacts with no identity.

## Why

Today (see `frontend/src/app/training/page.tsx:303-344` and `knowledge/page.tsx`):
- Doctrine entries are stored as a flat global list per-settings.
- Playbooks are generated each training run with no link to "which doctrine state produced you."
- Users can't answer: "which AI am I working with?", "is v3 better than v2?", or "what changed when I trained?"

A Brain fixes this by being a **first-class object with versions**. Every training run creates a new `BrainVersion` (or, opt-in, overwrites the latest) so progression is visible.

## Mental model

```
Brain "Capital Sentinel"
\u251c\u2500\u2500 v1  doctrine_snapshot=12 entries  playbook=pbk-abc  scorecard=8/12 wins
\u251c\u2500\u2500 v2  doctrine_snapshot=15 entries  playbook=pbk-def  scorecard=9/12 wins
\u2514\u2500\u2500 v3  doctrine_snapshot=18 entries  playbook=pbk-ghi  scorecard=11/12 wins  \u2190 active
```

Key properties:

1. **A Brain has a current active version.** That's "the AI" right now.
2. **Each version is immutable.** Once frozen, doctrine_snapshot and playbook stay. New training = new version.
3. **Versions can be activated/rolled back.** v3 is active by default; user can "set v2 active" to roll back.
4. **Brains can be branched.** "Fork Capital Sentinel v3 \u2192 Aggressive Variant v1" lets users explore alternatives without losing the parent.

## Scope

- **New domain objects**: `Brain` (identity + metadata), `BrainVersion` (snapshot + playbook + scorecard).
- **New DB tables**: `brains`, `brain_versions`.
- **Match results gain a `brain_version_id` column** so we can answer "show me all matches v3 played."
- **New API routes**: brain CRUD, version listing, activate, branch.
- **New frontend page**: `/brains` \u2014 replaces what /knowledge currently shows.
- **Migration**: existing playbooks get wrapped in a default Brain ("Legacy Brain") with one version each.

## Relationship to existing objects

| Existing | Stays as-is | Changes |
|---|---|---|
| `DefensePlaybook` | yes | now referenced by `BrainVersion.playbook_id` |
| `DoctrineEntry` | yes | now snapshotted into `BrainVersion.doctrine_entry_ids` (list) |
| `MatchResult` | yes | adds nullable `brain_version_id` column |
| `TrainingJob` | yes (changed in Feature 3) | will gain `brain_id` and `result_brain_version_id` |

We do **not** delete any existing tables. Brains layer on top.

## Out of scope (later features)

- Training flow that creates new brain versions \u2192 Feature 3.
- Progression charts across versions \u2192 Feature 4.
- Doctrine editor inside a brain version \u2192 explicitly out of hackathon scope (read-only for now).

## Files

| File | Purpose |
|---|---|
| `README.md` | this file |
| `01-data-model.md` | Brain + BrainVersion domain objects, tables, repos |
| `02-api.md` | REST endpoints |
| `03-frontend.md` | `/brains` page, brain detail, version timeline |
| `04-migration.md` | wrap existing playbooks into a "Legacy Brain" |
| `05-testing.md` | verification steps |

## Order of work

1. `01-data-model.md`
2. `02-api.md`
3. `04-migration.md` (run before frontend so the page isn't empty)
4. `03-frontend.md`
5. `05-testing.md`

## Done criteria

- [ ] `GET /api/v1/brains` returns at least the legacy-wrapped brain after migration.
- [ ] `POST /api/v1/brains` creates an empty brain (no versions).
- [ ] `GET /api/v1/brains/{id}/versions` returns versions in chronological order.
- [ ] `POST /api/v1/brains/{id}/versions/{version_id}/activate` switches the active version.
- [ ] `/brains` page lists brains with active-version badge.
- [ ] Clicking a brain shows version timeline + selected version detail (doctrine + playbook + matches).
- [ ] `/knowledge` still loads (we'll deprecate it in Feature 4 polish, not now).
- [ ] No regressions: training and evaluation still work end-to-end with the legacy brain.
