# Feature 4 — Progression

## What we're building

A new `/progression` page that answers the single most important question in this whole product: **"is the AI getting better?"**

Two views:

1. **Per-Brain progression** \u2014 one line per Attack Set, X axis = brain version, Y axis = win rate (and/or avg fitness). Shows a single brain improving (or not) across training rounds.
2. **Head-to-head comparison** \u2014 pick 2\u20134 brains, pick one Attack Set, see their scorecards side by side.

## Why

Without this page:
- Users can train all day but can't answer "did today's training help?"
- The demo has no screenshot that proves the system works.
- "It works" is anecdotal rather than visible.

This page is also the **money shot** for the hackathon presentation.

## Data requirement

Feature 3 stamps `brain_version_id` onto every `MatchResult`. That's the key \u2014 we can now aggregate matches by `(brain_version_id, attack_set_id)` to build the chart.

The `attack_set_id` on a match is **inferred**, not stored, because a match's attack plan can belong to multiple sets. Resolution rule: for each match, find all sets whose `plan_ids` contain the match's `attack_plan_id`; any such set counts. This is cheap because sets per settings are usually small (< 50).

## Scope

- **New aggregation service**: `backend/src/application/progression_service.py` \u2014 pure functions that compute progression curves and comparisons from KB data.
- **New API endpoints**:
  - `GET /api/v1/progression/brains/{brain_id}` \u2014 per-version scorecards rolled up by attack set
  - `GET /api/v1/progression/compare?brain_version_ids=a,b,c&attack_set_id=X` \u2014 side-by-side
  - `GET /api/v1/progression/leaderboard` \u2014 cross-brain "which Brain v has the best win rate" table (nice-to-have; ship only if time)
- **New frontend page**: `/progression`.
- **Charting lib**: use a small in-house SVG line chart \u2014 no `recharts`/`chart.js` dependency for hackathon speed. (Spec in `02-frontend.md`.)

## Out of scope

- Per-plan drilldown (a plan-level attribution view). Could be added later.
- Automated regression detection ("alert me when win rate drops"). Overkill for hackathon.

## Files

| File | Purpose |
|---|---|
| `README.md` | this file |
| `01-api.md` | progression service + endpoints |
| `02-frontend.md` | /progression page + in-house chart component |
| `03-testing.md` | verification |

## Order of work

1. `01-api.md` \u2014 service + endpoints (and cheap aggregations).
2. `02-frontend.md` \u2014 page, chart, comparison view.
3. `03-testing.md` \u2014 seed data + visual check.

## Done criteria

- [ ] `GET /api/v1/progression/brains/{id}` returns a matrix of version \u00d7 attack_set with scorecards.
- [ ] `/progression` page picks a brain and renders a line chart of win rate across versions, one line per attack set.
- [ ] Chart is legible at 3 versions \u00d7 3 sets.
- [ ] Comparison tab picks 2+ brain versions + one set and renders a horizontal bar for each metric.
- [ ] Empty-state copy when a brain has \u22641 version.
- [ ] Nav adds PROGRESSION; overview stats include "best-win-rate brain + delta."
