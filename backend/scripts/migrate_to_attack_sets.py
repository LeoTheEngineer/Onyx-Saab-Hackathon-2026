"""
One-shot backfill: create AttackSet rows from existing batch:* tags.

Idempotent — safe to run multiple times. Backfilled sets get a deterministic
set_id derived from (settings_id, group_key) so reruns hit the same row.

Usage (from repo root):
    docker compose exec backend python -m scripts.migrate_to_attack_sets
"""
from __future__ import annotations

import hashlib
from collections import defaultdict
from datetime import datetime, timezone

from src.domain.value_objects.attack_set import AttackSet, AttackSetSource
from src.infrastructure.persistence.database import init_db
from src.infrastructure.persistence.repos import (
    SqlAttackPlanRepo,
    SqlAttackSetRepo,
    SqlSettingsRepo,
)


def _backfill_set_id(settings_id: str, group_key: str) -> str:
    h = hashlib.sha256(f"{settings_id}:{group_key}".encode()).hexdigest()[:12]
    return f"set-bf-{h}"


def _group_key_for_plan(plan) -> tuple[str, str]:
    batch_tag = next((t for t in plan.tags if t.startswith("batch:")), None)
    if batch_tag:
        key = batch_tag
        label = batch_tag.removeprefix("batch:").replace("-", " ")
        return key, label
    source_val = plan.source.value if hasattr(plan.source, "value") else str(plan.source)
    bucket = (plan.created_at or "")[:10] or "unknown"
    key = f"{source_val}:{bucket}"
    src_label = (
        "AI" if "ai" in source_val.lower()
        else "Random" if "random" in source_val.lower()
        else "Custom"
    )
    return key, f"{src_label} batch — {bucket}"


def main() -> None:
    init_db()
    settings_repo = SqlSettingsRepo()
    plan_repo = SqlAttackPlanRepo()
    set_repo = SqlAttackSetRepo()

    all_settings = settings_repo.list_all()
    print(f"[migrate] found {len(all_settings)} settings")

    total_sets_created = 0
    total_plans_linked = 0

    for settings in all_settings:
        plans = plan_repo.list_by_settings(settings.settings_id)
        if not plans:
            continue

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
                # Idempotent: ensure all plans are linked, skip if already present
                added = 0
                for p in group_plans:
                    if set_repo.add_plan(set_id, p.plan_id):
                        added += 1
                total_plans_linked += added
                if added:
                    print(f"[migrate]   + {added} plans into existing set '{existing.name[:40]}'")
                continue

            new_set = AttackSet(
                set_id=set_id,
                settings_id=settings.settings_id,
                name=labels[key],
                description=(
                    f"Backfilled from {len(group_plans)} existing plans "
                    f"(group_key={key})."
                ),
                source=AttackSetSource.BACKFILL,
                plan_ids=[p.plan_id for p in group_plans],
                tags=["backfill"],
                generator_prompt="",
                created_at=datetime.now(timezone.utc).isoformat(),
            )
            set_repo.save(new_set)
            total_sets_created += 1
            total_plans_linked += len(group_plans)
            print(
                f"[migrate]   settings='{settings.name[:30]:30s}' "
                f"set='{new_set.name[:40]:40s}' plans={len(group_plans)}"
            )

    print(
        f"[migrate] done — created {total_sets_created} sets, "
        f"linked {total_plans_linked} plan memberships"
    )


if __name__ == "__main__":
    main()
