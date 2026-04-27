# Boreal Passage — Coordinated Air Defense Brain

> SAAB × KTH Hackathon · April 2026
>
> A tactical air defense simulator where an LLM-trained "brain" learns *coordinated* policy — posture, commitments, mutex groups — not a flat list of independent reactive rules. Built for human officers to read, audit, and improve.

---

## TL;DR

Earlier hackathon brains were 50 independent triggers competing for the same aircraft pool. They thrashed: 8 rules would simultaneously scramble interceptors at the same drone swarm, draining the rear bases and leaving the cities undefended. Doctrine was decorative — natural-language vibes the LLM hopefully encoded into a rule.

This README documents the **new coordinated brain architecture** that fixes those failure modes structurally:

| Old | New |
|---|---|
| 50 independent rules, each fires whenever its `when` matches | **Posture invariants** the executor enforces *before* any rule runs |
| Edge-trigger reset: rule A firing reopens *every* other rule | **Commitment ledger** — claim a threat, no other rule can fire on it until the claim expires |
| Multiple rules race for the same aircraft each tick | **Mutex groups** — at most one rule per group fires per tick |
| Observer only adds new rules → library grows monotonically | **Observer as curator** — proposes deletions, merges, retunes; librarian auto-prunes |
| `reserve_fraction` is a single global percentage | **Per-base floors** — no rule may pull a base below its floor |
| No persistent CAP — must fire a trigger every tick | **Zone owners** — declarative "always cover X with N planes from Y" |

Result: a brain that behaves like a *single coordinated commander* watching the whole map, not 50 independent dispatchers fighting each other.

---

## Quick Start

```bash
cp .env.example .env  # add ANTHROPIC_API_KEY=sk-ant-...
docker compose up --build
```

- **UI**: http://localhost:3000
- **API docs**: http://localhost:8000/docs
- **Health**: http://localhost:8000/health

The UI is unchanged — same `/brains`, `/training`, `/evaluation`, `/attacks` tabs. The **internals** of the brain are different. Old DBs from before this rewrite need to be wiped (the brain version schema gained `posture` and `mutex_groups`).

---

## The Three-Layer Brain

A trained Brain owns four separable pieces of state. The deterministic executor reads them in this order every tick:

```
┌────────────────────────────────────────────────────────────────┐
│  1. POSTURE          — invariants the executor enforces        │
│     • base_floors    "never pull base X below N grounded"      │
│     • zone_owners    "always 2 combat_planes over arktholm"    │
│     • commit_budgets "≤ 6 aircraft total committed to capital" │
├────────────────────────────────────────────────────────────────┤
│  2. COMMITMENT LEDGER — which rule owns which threat           │
│     • {threat_id → (rule_name, [aircraft_ids], expires_at)}    │
│     • A rule cannot fire on a threat that is already claimed   │
├────────────────────────────────────────────────────────────────┤
│  3. RULES (triggers)  — reactive priority-ordered when→action  │
│     • Each rule may belong to a mutex_group                    │
│     • One rule per group fires per tick                        │
├────────────────────────────────────────────────────────────────┤
│  4. DOCTRINE          — natural-language principles            │
│     • Used as LLM context at playbook regeneration time        │
│     • Never executed — it's how knowledge transfers between    │
│       brain versions                                           │
└────────────────────────────────────────────────────────────────┘
```

The crucial insight: **posture is state**, not a rule firing. Once the brain says "northern_vanguard reserves 2 planes," the executor enforces that on every aircraft request from then on. The reactive rules see a *pre-filtered* candidate pool — they cannot violate posture even if their priority is high.

---

## Why This Is Different — A Side-by-Side Walkthrough

Imagine a 4-bomber strike on the capital arrives at tick 40, and a simultaneous 8-drone swarm arrives at tick 42 over a major city.

### Old behaviour (the 50-rule brain)

```
t=40:  Bomber detected within 400km of capital.
       Rule #11 (pri 80) fires: scramble 4 interceptors from northern_vanguard.
       Edge-trigger reset clears every other rule's history.

t=41:  Same bombers still detected.
       Rule #13 (pri 78) re-fires (history was cleared): scramble 3 from highridge.
       Rule #17 (pri 95) also fires: scramble 4 from boreal_watch.
       Northern_vanguard, highridge, boreal_watch all draining toward capital.

t=42:  Drone swarm appears. Rule #23 (pri 75) wants 4 from northern_vanguard.
       Northern_vanguard has 1 plane left. Rule fires anyway with what it can.
       Rule #45 (pri 26) ALSO fires for the swarm — there's no mutex.
       Now 11 aircraft assigned to bombers, 1.5 to swarm, NO base reserve.

t=80:  Second bomber wave arrives at the rear base. Northern_vanguard has 0
       grounded combat_planes. Base burns.
```

### New behaviour (the coordinated brain)

```
Tick 0 setup:
  Posture: zone_owners[arktholm]=2 from highridge_command,
           base_floors[northern_vanguard]=2,
           commit_budgets[arktholm]=6
  Mutex groups: ["intercept_bomber_capital", "intercept_drone_capital"]
  Zone owner spawns 2 combat_planes over arktholm at tick 1.

t=40:  Bomber detected near capital.
       Rule "intercept_bomber_capital" (pri 90) is highest in its mutex group.
       Threat target_asset = arktholm. Budget = 6. Already on station = 2.
       Available budget = 4. Rule scrambles min(4, 4) = 4 interceptors.
       LEDGER: {bomber_03 -> ("intercept_bomber_capital", [4 ac], expires=t+60)}
       Mutex group "intercept_bomber_capital" marked fired.

t=41:  Bomber still detected. LEDGER says claimed by rule #11. NO other rule
       fires on it. Cooldown ticks normally. Northern_vanguard untouched.

t=42:  Drone swarm appears. "intercept_drone_capital" (pri 70) fires from a
       DIFFERENT mutex group. Asset = the city. Budget separate. base_floor
       on northern_vanguard prevents over-pull — only 2 of its 4 grounded
       are spendable.

t=80:  Second bomber wave. Northern_vanguard floor still respected; 2 planes
       available. Zone_owner over arktholm intact (replaced any losses).
       Reactive rule fires from the available pool. Capital holds.
```

The new brain *coordinates* because the executor sees the global state — base floors, budgets, ledger — that no single rule can violate.

---

## How a Brain Learns (the new training loop)

```
┌───────────────────────────────────────────────────────────────────┐
│  TRAINING ROUND (per attack-set, per brain version)               │
│                                                                   │
│  1. GENERATE PLAYBOOK A                                           │
│     LLM reads doctrine + scenario → emits playbook with           │
│     posture, mutex_groups, triggers.                              │
│                                                                   │
│  2. SIMULATE FIRST HALF                                           │
│     Run plans against playbook A in parallel processes. Pure      │
│     deterministic Python — no LLM.                                │
│                                                                   │
│  3. ANALYZE + OBSERVE (per match, in parallel)                    │
│     Analyzer (Haiku) writes the human-facing narrative.           │
│     Observer (Haiku, structured) reads:                           │
│       - the brain's CURRENT rule library                          │
│       - the brain's CURRENT posture + mutex_groups                │
│       - the match event log (ACTIONS + RESULTS feeds)             │
│     Observer outputs a CURATION packet:                           │
│       - proposed_doctrine[]      (additions, same as before)      │
│       - proposed_rules[]         (NEW rules — exceptional)        │
│       - rule_changes[]           (delete / merge_into / tighten / │
│                                   reduce_priority / raise)        │
│       - conflict_groups[]        (mutex hints)                    │
│       - posture_suggestions[]    (base_floor / zone_owner /       │
│                                   commit_budget)                  │
│                                                                   │
│  4. SYNTHESIZE DOCTRINE                                           │
│     DoctrineSynthesizer merges takeaways + observer doctrine      │
│     into the doctrine library (additions, reinforcements,         │
│     supersessions). Writes to DB.                                 │
│                                                                   │
│  5. GENERATE PLAYBOOK B (only if attack set has 2+ plans)         │
│     Re-runs the playbook generator with the now-updated doctrine. │
│                                                                   │
│  6. SIMULATE SECOND HALF + analyze + observe                      │
│                                                                   │
│  7. FINAL SYNTHESIS                                               │
│     All takeaways from both halves → doctrine.                    │
│                                                                   │
│  8. AUGMENT FINAL PLAYBOOK FROM OBSERVER                          │
│     Observer's conflict_groups → playbook.mutex_groups (union).   │
│     Observer's posture_suggestions → playbook.posture (max for    │
│     base_floors, min for commit_budgets, additive for owners).    │
│     This is direct surgical injection — doctrine is too lossy.    │
│                                                                   │
│  9. COMPOUND RULES WITH CURATION                                  │
│     prior_rules                                                   │
│       + apply observer rule_changes (delete/merge/tighten/etc.)   │
│       + new playbook-derived rules (fill empty name slots)        │
│       + observer-proposed new rules (with collision suffixing)    │
│     = derived_rules                                               │
│                                                                   │
│ 10. LIBRARIAN PASS (auto, when len(derived_rules) > 25)           │
│     Calls BrainCompressor: idempotent dedup pass over rules +     │
│     doctrine. Removes structurally-redundant entries the          │
│     observer missed. Returns empty when library is clean.         │
│                                                                   │
│ 11. SAVE NEW BRAIN VERSION                                        │
│     BrainVersion {                                                │
│       playbook_id (with full posture + mutex),                    │
│       rules (curated + librarian-pruned),                         │
│       doctrine_entry_ids,                                         │
│       scorecard,                                                  │
│       notes — short delta summary                                 │
│     }                                                             │
└───────────────────────────────────────────────────────────────────┘
```

The result is **net-zero or net-negative rule churn per training run**. Old brains just accumulated rules version after version. New brains can shrink.

---

## Inside the Executor — One Tick

```python
# Pseudocode of the new playbook_executor.execute_playbook()

def execute_playbook(playbook, state, executor_state, tick, already_tasked):
    # 1. Reap stale commitments
    live_threats   = {t.id for t in state.detected_threats}
    live_aircraft  = {a.id for a in state.friendly_aircraft if a.is_airborne}
    expired = executor_state.ledger.reap(tick, live_threats, live_aircraft)
    # Threats whose commitments just expired are claimable again.

    # 2. Maintain posture zone owners — persistent CAP, not a rule
    for owner in playbook.posture.zone_owners:
        if not enough_aircraft_on_station(owner):
            launch from owner.base_id, respecting posture.base_floors

    # 3. Triggers, priority order, mutex enforced, ledger-aware
    for trigger in sorted(playbook.triggers, key=-priority):
        if trigger.cooldown active: continue
        if trigger.mutex_group already fired this tick: continue
        matched = evaluate_condition(trigger.when, state)
        fresh   = [eid for eid in matched if not ledger.is_claimed(eid)]
        if not fresh: continue

        threat        = fresh[0]
        target_asset  = closest_friendly_asset_to(threat)
        budget        = posture.commit_budgets.get(target_asset, 99)
        already_used  = ledger.assigned_to_asset(target_asset)
        budget_left   = max(0, budget - already_used)
        if budget_left == 0: continue   # asset is at its commit cap

        commands = execute_action(
            trigger.action,
            cap_count_at=budget_left,
            base_floors=posture.base_floors,
        )
        if commands:
            ledger.claim(Commitment(threat, trigger.name, commands, tick+60))
            mark mutex_group fired

    # 4. Legacy standing orders (fill gaps)
    for order in playbook.standing_orders: ...
```

The four loops above replace what used to be a single cascading "fire every rule whose `when` matches" loop. The behaviour is qualitatively different even with the *same* set of rules.

---

## Observer as Curator (the rule librarian)

The Observer LLM now takes the brain's **existing** rule library as input and is asked to **shrink** it whenever possible. Its prompt instructs:

> Net rule churn should be NEGATIVE or ZERO. If the library has 30 rules and you propose 2 additions, you should be proposing at least 2 deletions/merges as well.

It outputs five new packet shapes (in addition to the doctrine + new-rule additions):

```jsonc
{
  "rule_changes": [
    {"name": "scramble_drone_v2", "action": "delete",
     "reason": "subsumed by scramble_drone_v1, never fired t=42-180"},
    {"name": "intercept_bomber_b", "action": "merge_into",
     "into": "intercept_bomber_a",
     "reason": "same when+action, b only fired on collision"},
    {"name": "broad_drone_response", "action": "tighten_when",
     "new_when": {"condition": "enemy_aircraft_detected",
                  "filter": {"type": "drone_swarm",
                             "within_km_of_asset": 200}},
     "reason": "fired at every drone, drained rear bases at t=22"},
    {"name": "feint_chase", "action": "reduce_priority",
     "new_priority": 10,
     "reason": "fired ahead of capital defense at t=18"}
  ],
  "conflict_groups": [
    {"rules": ["intercept_drone_capital", "scramble_uav_swarm"],
     "suggested_group": "drone_response_capital",
     "reason": "both fired t=42 against same swarm, drained vanguard"}
  ],
  "posture_suggestions": [
    {"type": "base_floor", "base_id": "northern_vanguard", "value": 2,
     "reason": "drained at t=18 by feint, real strike at t=80 found 0 planes"},
    {"type": "zone_owner", "asset_id": "valbrek",
     "base_id": "highridge_command", "count": 2,
     "reason": "no CAP at t=80 when bomber arrived"},
    {"type": "commit_budget", "asset_id": "arktholm", "value": 6,
     "reason": "8 aircraft piled onto same swarm at t=40"}
  ]
}
```

The orchestrator applies `rule_changes` directly to the prior rule library. `conflict_groups` get unioned into the next playbook's `mutex_groups`. `posture_suggestions` get folded into the playbook's posture (taking the **max** of LLM and observer for base_floors — observer is suggesting a floor that *prevented* a loss, so be conservative; **min** for commit_budgets — stricter wins).

When the merged library exceeds 25 rules, the **Librarian** (a structural BrainCompressor pass) auto-runs to remove duplicates the observer missed. It is idempotent: clean libraries pass through unchanged.

---

## File-Level Tour

| File | Role |
|---|---|
| [`backend/src/domain/value_objects/posture.py`](backend/src/domain/value_objects/posture.py) | `Posture` and `ZoneOwner` — executor-enforced invariants |
| [`backend/src/domain/value_objects/commitment.py`](backend/src/domain/value_objects/commitment.py) | `Commitment` and `CommitmentLedger` — replaces edge-trigger reset |
| [`backend/src/domain/value_objects/defense_playbook.py`](backend/src/domain/value_objects/defense_playbook.py) | `DefensePlaybook` extended with `posture` and `mutex_groups`; `Trigger` gained `mutex_group` |
| [`backend/src/domain/services/playbook_executor.py`](backend/src/domain/services/playbook_executor.py) | The new tick loop: reap → posture → triggers → standing orders |
| [`backend/src/infrastructure/ai/prompts.py`](backend/src/infrastructure/ai/prompts.py) | `DEFENSE_PLAYBOOK_GENERATOR_SYSTEM` rewritten for coordinated playbooks; `OBSERVER_SYSTEM` rewritten as curator |
| [`backend/src/infrastructure/ai/observer.py`](backend/src/infrastructure/ai/observer.py) | `Observer.observe()` takes `existing_rules`, `existing_posture`, `existing_mutex_groups` and emits curation packets |
| [`backend/src/application/training_orchestrator.py`](backend/src/application/training_orchestrator.py) | `_compound_rules` now applies `rule_changes`; `_augment_playbook_from_observer` folds observer hints into the final playbook; `_run_librarian` auto-runs above the rule threshold |
| [`backend/src/infrastructure/ai/brain_chat.py`](backend/src/infrastructure/ai/brain_chat.py) | Chat now sees posture + mutex_groups + ledger explanation in its system prompt |
| [`backend/src/infrastructure/persistence/models.py`](backend/src/infrastructure/persistence/models.py) | `defense_playbooks` table gained `posture_json`, `mutex_groups_json` |

---

## Recommendations Implemented (User-Specified)

The user identified four concrete recommendations from a brain self-critique session. All four are implemented:

| # | Name | Where |
|---|---|---|
| **1** | Layered policy: posture → triggers (zone owners are persistent state) | `posture.py` + `playbook_executor._maintain_zone_owners` |
| **2** | Observer as curator with rule_changes/deletions, plus periodic librarian | `observer.py` + `OBSERVER_SYSTEM` + `training_orchestrator._apply_rule_changes` + `_run_librarian` |
| **4** | Commitment ledger replaces edge-trigger reset | `commitment.py` + `playbook_executor` step 1+3 |
| **5** | Conflict-aware playbook generation: mutex_groups + commit_budgets + base_floors | `defense_playbook.py` + `DEFENSE_PLAYBOOK_GENERATOR_SYSTEM` + `training_orchestrator._augment_playbook_from_observer` |

Recommendation #3 (split doctrine into "principles" vs "invariants") is *partially* implemented — invariants now exist as `Posture`, but they're attached to the playbook (regenerated each round), not to a separate `Invariant` table referencing doctrine. This is sufficient for the hackathon and avoids a second migration.

---

## What the User Sees in the UI (Unchanged)

The frontend code (`frontend/src/`) was **not modified**. Every endpoint has the same shape, with new fields added (never removed):

- `BrainVersionResponse` still has `rules: list[dict]` and `rules_count`. New fields surfaced through the playbook (`posture`, `mutex_groups`) come back via `BrainVersionDetailResponse.playbook`.
- The training summary's `result_summary` JSON now includes:
  - `observer.rule_changes_proposed`, `rule_changes_applied`, `conflict_groups_proposed`, `posture_suggestions_proposed`
  - `posture` block: `base_floors`, `zone_owners`, `commit_budgets`, `mutex_groups`
  - `librarian` block: `ran`, `rules_removed`, `doctrine_removed`
  - `rule_count`, `prior_rule_count` — instantly tells you whether the brain shrank or grew
- Brain chat (`POST /brains/{id}/versions/{vid}/chat`) now stitches the posture block into the system prompt — the brain can answer "why didn't I scramble more?" with "my posture's commit_budget capped me at 6 aircraft for arktholm."

---

## Key Concepts Cheat Sheet

- **Posture** — the brain's invariant state. Three sub-fields: `base_floors`, `zone_owners`, `commit_budgets`. The executor honours posture before any rule fires.
- **Commitment ledger** — `{threat_id → Commitment}`. A `Commitment` records which rule claimed a threat with which aircraft. While live, no other rule can fire on the same threat. Expires when threat dies, all assigned aircraft RTB/die, or 60 ticks elapse.
- **Mutex group** — a string label on a `Trigger`. At most one trigger per group fires per tick.
- **Zone owner** — an entry in `posture.zone_owners` declaring "always keep `count` `aircraft_type` over `asset_id`, sourced from `base_id`". Replaces the need for "scramble CAP if count<2" reactive rules.
- **Base floor** — `posture.base_floors[base_id] = N`. The executor will not let any rule pull aircraft from base X if doing so would drop X's grounded count below N.
- **Commit budget** — `posture.commit_budgets[asset_id] = N`. Sum of aircraft committed across all rules to defend asset X cannot exceed N this tick.
- **Curation** — observer-driven rule changes (delete/merge/tighten/etc.) applied to the prior rule library before merging in new additions. Replaces the old "monotonically grow" model.
- **Librarian** — a periodic auto-run of the existing `BrainCompressor`. Triggers when merged rule count > 25. Idempotent.

---

## Tech Stack (Unchanged)

| Layer | Technology |
|---|---|
| Simulation engine | Python 3.12, pure stdlib, `ProcessPoolExecutor` parallelism |
| Backend API | FastAPI, Pydantic, SQLAlchemy (SQLite) |
| Frontend | Next.js 16, React, TypeScript, Canvas 2D |
| LLM | Claude Haiku 4.5 (`claude-haiku-4-5-20251001`) via Anthropic API; Sonnet for chat |
| Deployment | Docker Compose (2 services) |
| Architecture | Hexagonal (Ports & Adapters) — domain has zero external dependencies |

---

## Project Structure

```
├── CLAUDE.md                          # Entry point for coding agents
├── README.md                          # this file
├── Development/                       # Architecture + domain + workflow docs
├── research/                          # 6 research documents, 150+ sources
├── scenario/                          # Scenario configs (Boreal Passage)
├── backend/
│   └── src/
│       ├── domain/                    # Pure business logic — zero external deps
│       │   ├── value_objects/
│       │   │   ├── posture.py         # NEW — Posture + ZoneOwner
│       │   │   ├── commitment.py      # NEW — Commitment + CommitmentLedger
│       │   │   ├── defense_playbook.py
│       │   │   └── ...
│       │   └── services/
│       │       └── playbook_executor.py   # rewritten: posture + ledger + mutex
│       ├── application/
│       │   └── training_orchestrator.py   # curation merge + librarian pass
│       └── infrastructure/
│           ├── ai/
│           │   ├── observer.py        # rewritten: curator, not just adder
│           │   ├── brain_chat.py      # exposes posture + mutex
│           │   └── prompts.py         # DEFENSE_PLAYBOOK_* + OBSERVER_* updated
│           └── persistence/           # SQLite + SQLAlchemy
├── frontend/                          # Next.js admin console (unchanged)
├── data/                              # SQLite DB (gitignored)
└── docker-compose.yml
```

---

## Operational Notes

- **DB schema is additive.** Old playbooks without `posture_json` or `mutex_groups_json` load cleanly with empty defaults — the executor degrades gracefully to pure trigger-based behaviour. New training runs always emit the new fields.
- **Backward compatibility for old brains:** they keep working; their posture is empty, ledger semantics still apply (better than the old reset cascade), and the next training run automatically backfills posture.
- **Wiping the DB** (deleting `data/simulations.db*`) is the cleanest path for the new architecture. The hackathon train should do this before recording results.

---

## License

Built for the SAAB × KTH Hackathon 2026. Not intended for production or operational use.
