# 04 — Migration

## Goal

Existing databases have plans with `batch:*` tags but no `attack_sets` table rows. After deploying Feature 1, the user should not see "0 sets" with a pile of orphaned plans \u2014 they should see backfilled sets that mirror the implicit batches they had before.

## Strategy

A one-shot Python script that:

1. Iterates every settings row.
2. For each settings, groups its plans by their `batch:*` tag (or by date+source if no tag).
3. Creates one `AttackSet` per group with `source=BACKFILL`.
4. Adds the plan ids to the set.
5. Plans without any logical group land in a single per-settings "Ungrouped" set.

**Idempotent**: running it twice should not duplicate sets. Use a deterministic `set_id` derived from `(settings_id, group_key)` for backfills.

## Script

Create `backend/scripts/migrate_to_attack_sets.py`:

```python
"""
One-shot backfill: create AttackSet rows from existing batch:* tags.

Idempotent \u2014 safe to run multiple times. Backfilled sets get a deterministic
set_id derived from (settings_id, group_key) so reruns hit the same row.

Usage (from repo root):
    docker compose exec backend python -m scripts.migrate_to_attack_sets
"""
from __future__ import annotations

import hashlib
from collections import defaultdict
from datetime import datetime, timezone

from src.domain.value_objects.attack_set import AttackSet, AttackSetSource
from src.infrastructure.persistence.repos import (
    SqlAttackPlanRepo,
    SqlAttackSetRepo,
    SqlSettingsRepo,
)


def _backfill_set_id(settings_id: str, group_key: str) -> str:
    h = hashlib.sha256(f"{settings_id}:{group_key}".encode()).hexdigest()[:12]
    return f"set-bf-{h}"


def _group_key_for_plan(plan) -> tuple[str, str]:
    """Return (key, human-label) for grouping a plan into a backfill set."""
    batch_tag = next((t for t in plan.tags if t.startswith("batch:")), None)
    if batch_tag:
        key = batch_tag
        label = batch_tag.removeprefix("batch:").replace("-", " ")
        return key, label
    # No tag: bucket by source + date (hour-bucket is too granular for backfill)
    bucket = plan.created_at[:10]   # YYYY-MM-DD
    key = f"{plan.source.value if hasattr(plan.source, 'value') else plan.source}:{bucket}"
    src_label = "AI" if "ai" in key.lower() else "Random" if "random" in key.lower() else "Custom"
    return key, f"{src_label} batch \u2014 {bucket}"


def main() -> None:
    settings_repo = SqlSettingsRepo()
    plan_repo = SqlAttackPlanRepo()
    set_repo = SqlAttackSetRepo()

    all_settings = settings_repo.list_all()
    print(f"[migrate] found {len(all_settings)} settings")

    total_sets = 0
    total_plans_added = 0

    for settings in all_settings:
        plans = plan_repo.list_by_settings(settings.settings_id)
        if not plans:
            continue

        # Group plans
        groups: dict[str, list] = defaultdict(list)
        labels: dict[str, str] = {}
        for p in plans:
            key, label = _group_key_for_plan(p)
            groups[key].append(p)
            labels[key] = label

        for key, group_plans in groups.items():
            set_id = _backfill_set_id(settings.settings_id, key)
            existing = set_repo.get(set_id)
            if existing:
                # Idempotency: just ensure all plan_ids are in it
                for p in group_plans:
                    if p.plan_id not in existing.plan_ids:
                        set_repo.add_plan(set_id, p.plan_id)
                        total_plans_added += 1
                continue

            new_set = AttackSet(
                set_id=set_id,
                settings_id=settings.settings_id,
                name=labels[key],
                description=f"Backfilled from {len(group_plans)} existing plans (group_key={key}).",
                source=AttackSetSource.BACKFILL,
                plan_ids=[p.plan_id for p in group_plans],
                tags=["backfill"],
                generator_prompt="",
                created_at=datetime.now(timezone.utc).isoformat(),
            )
            set_repo.save(new_set)
            total_sets += 1
            total_plans_added += len(group_plans)
            print(f"[migrate]   settings={settings.name[:30]:30s}  "
                  f"set='{new_set.name[:40]:40s}'  plans={len(group_plans)}")

    print(f"[migrate] done \u2014 created {total_sets} sets, added {total_plans_added} plan memberships")


if __name__ == "__main__":
    main()
```

## When to run

**After** the new `attack_sets` table has been created (i.e. after the backend has booted with the new model). The script depends on the table existing.

```bash
docker compose up -d --build
docker compose exec backend python -m scripts.migrate_to_attack_sets
```

Sample expected output (will vary by data):

```
[migrate] found 1 settings
[migrate]   settings=Boreal Passage \u2014 Default     set='Random batch \u2014 2026-04-22         '  plans=8
[migrate]   settings=Boreal Passage \u2014 Default     set='AI batch \u2014 2026-04-22             '  plans=2
[migrate] done \u2014 created 2 sets, added 10 plan memberships
```

## What if the script is broken / data looks wrong

This is hackathon scope, so the recovery plan is simple:

```bash
# Wipe sets and rerun
docker compose exec backend python -c "
from src.infrastructure.persistence.database import get_session
from src.infrastructure.persistence.models import AttackSetModel
s = get_session()
s.query(AttackSetModel).delete()
s.commit()
s.close()
"
docker compose exec backend python -m scripts.migrate_to_attack_sets
```

Plans themselves are not touched by the script \u2014 only `attack_sets` table membership.

## Verifying

```bash
curl -s http://localhost:8000/api/v1/attack-sets | jq '.sets | length'
curl -s http://localhost:8000/api/v1/attack-sets | jq '.sets[0]'
```

The frontend `/attacks` page should now show the backfilled sets on first load.
