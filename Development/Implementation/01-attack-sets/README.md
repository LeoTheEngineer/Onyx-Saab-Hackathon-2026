# Feature 1 — Attack Sets

## What we're building

Turn "attack plans" into **first-class named collections**. Today plans live in a flat list, and "batches" are only inferred from a `batch:*` tag (see `frontend/src/app/training/page.tsx:29-45`). An `AttackSet` becomes the canonical unit of training and evaluation — you train a Brain *against a set*, you evaluate progression *across sets*.

## Why

1. Users want to generate **100 plans with a single prompt** and treat them as one cohesive test suite.
2. Sets are the natural unit of **progression**: "how does Brain v3 score on 'Bomber Saturation'?" only makes sense if "Bomber Saturation" is a real object.
3. The UI needs **collapsible groups** — impossible without a real grouping object.
4. Sets decouple *generation* from *training*. You generate once, train many times, evaluate many times.

## Scope

- **New domain object**: `AttackSet` (name, description, tags, plan ids, source, created_at).
- **New DB table**: `attack_sets`.
- **Membership** is stored on the set as an ordered list of `plan_id`s (many-to-many via a join table would also work, but for hackathon velocity we go with a JSON array — see `01-data-model.md` for tradeoffs).
- **New API routes**: CRUD + generation (`POST /attack-sets`, `POST /attack-sets/{id}/generate`, etc.).
- **New frontend page**: `/attacks` — list of sets, collapsible, inline generator.
- **Migration**: existing plans with `batch:*` tags get grouped into backfill sets; tagless plans land in an "Ungrouped" set.

## Out of scope (handled in later features)

- Training against a set (→ Feature 3).
- Progression charts across sets (→ Feature 4).
- Brain object (→ Feature 2). For Feature 1, training still works against individual plans.

## Files in this folder

| File | Purpose |
|---|---|
| `README.md` | this file |
| `01-data-model.md` | `AttackSet` value object, DB model, repo |
| `02-api.md` | REST endpoints + Pydantic schemas |
| `03-frontend.md` | `/attacks` page + API client + nav update |
| `04-migration.md` | one-shot backfill script for existing plans |
| `05-testing.md` | test plan (unit + manual) |

## Order of work

1. `01-data-model.md` — domain object, repo port, SQL repo, DB table.
2. `02-api.md` — schemas, routes, wire into `main.py`.
3. `04-migration.md` — run backfill so existing data doesn't look orphaned.
4. `03-frontend.md` — `/attacks` page, replace the "ATTACK SETS" panel on Training page with a dropdown that selects an existing set.
5. `05-testing.md` — manually walk the flow end-to-end.

## Done criteria

- [ ] `GET /api/v1/attack-sets` returns a list that includes at least one backfilled set after migration.
- [ ] `POST /api/v1/attack-sets/{id}/generate` with `{mode: "random", count: 8}` adds 8 plans to the set.
- [ ] `POST /api/v1/attack-sets/{id}/generate` with `{mode: "ai", count: 3, prompt: "..."}` adds 3 AI-crafted plans.
- [ ] `/attacks` page lists sets, expands/collapses, shows per-plan detail.
- [ ] Training page's attack picker shows sets, not ungrouped plans.
- [ ] No regressions: evaluation still runs, existing training jobs visible in history.
