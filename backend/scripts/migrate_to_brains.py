"""
One-shot backfill: wrap every existing DefensePlaybook into a BrainVersion
attached to a per-settings "Legacy Brain".

Idempotent. Run after Feature 2 backend is deployed.

Usage:
    docker compose exec backend python -m scripts.migrate_to_brains
"""
from __future__ import annotations

import hashlib
from datetime import datetime, timezone

from src.application.brain_service import build_scorecard
from src.domain.value_objects.brain import Brain, BrainStatus, BrainVersion
from src.infrastructure.persistence.database import init_db
from src.infrastructure.persistence.repos import (
    SqlBrainRepo,
    SqlBrainVersionRepo,
    SqlDefensePlaybookRepo,
    SqlDoctrineRepo,
    SqlMatchResultRepo,
    SqlSettingsRepo,
)


def _bf(prefix: str, *parts: str) -> str:
    h = hashlib.sha256(":".join(parts).encode()).hexdigest()[:12]
    return f"{prefix}-bf-{h}"


def main() -> None:
    init_db()
    settings_repo = SqlSettingsRepo()
    playbook_repo = SqlDefensePlaybookRepo()
    match_repo = SqlMatchResultRepo()
    doctrine_repo = SqlDoctrineRepo()
    brain_repo = SqlBrainRepo()
    version_repo = SqlBrainVersionRepo()

    all_settings = settings_repo.list_all()
    print(f"[migrate-brains] found {len(all_settings)} settings")

    total_brains = 0
    total_versions = 0
    total_matches_linked = 0

    for settings in all_settings:
        playbooks = playbook_repo.list_by_settings(settings.settings_id)
        if not playbooks:
            print(
                f"[migrate-brains]   settings='{settings.name[:30]}' — "
                f"no playbooks, skipping"
            )
            continue

        playbooks.sort(key=lambda p: p.created_at)

        brain_id = _bf("brn", settings.settings_id)
        existing_brain = brain_repo.get(brain_id)
        if existing_brain is None:
            brain = Brain(
                brain_id=brain_id,
                settings_id=settings.settings_id,
                name="Legacy Brain",
                description=(
                    "Auto-created by migration — wraps pre-Brains playbooks "
                    "as versions in their order of creation. Rename/archive at will."
                ),
                active_version_id=None,
                status=BrainStatus.EMPTY,
                tags=["legacy", "auto-migrated"],
                created_at=datetime.now(timezone.utc).isoformat(),
            )
            brain_repo.save(brain)
            total_brains += 1
        else:
            brain = existing_brain

        # Approximation: snapshot currently-active doctrine onto every version.
        # We don't have per-time-period doctrine history.
        active_doctrine = doctrine_repo.list_active(settings.settings_id)
        doctrine_ids = [e.entry_id for e in active_doctrine]

        previous_version_id: str | None = None
        latest_version_id: str | None = None

        for i, pb in enumerate(playbooks, start=1):
            version_id = _bf("bvr", settings.settings_id, pb.playbook_id)
            existing_version = version_repo.get(version_id)
            if existing_version:
                previous_version_id = version_id
                latest_version_id = version_id
                continue

            matches = match_repo.list_by_playbook(pb.playbook_id)
            scorecard = build_scorecard(matches)

            v = BrainVersion(
                version_id=version_id,
                brain_id=brain.brain_id,
                settings_id=settings.settings_id,
                version_number=i,
                playbook_id=pb.playbook_id,
                doctrine_entry_ids=doctrine_ids,
                training_job_id=None,
                parent_version_id=previous_version_id,
                notes=f"Migrated from legacy playbook '{pb.name}'",
                scorecard=scorecard,
                created_at=pb.created_at,
            )
            version_repo.save(v)
            total_versions += 1
            previous_version_id = v.version_id
            latest_version_id = v.version_id

            # Link matches to this version
            for m in matches:
                if m.brain_version_id == v.version_id:
                    continue
                m.brain_version_id = v.version_id
                match_repo.upsert(m)
                total_matches_linked += 1

        if latest_version_id and brain.active_version_id != latest_version_id:
            brain_repo.set_active_version(brain.brain_id, latest_version_id)

        print(
            f"[migrate-brains]   settings='{settings.name[:30]:30s}' "
            f"brain={brain.brain_id} versions={len(playbooks)}"
        )

    print(
        f"[migrate-brains] done — brains+={total_brains} versions+={total_versions} "
        f"matches_linked+={total_matches_linked}"
    )


if __name__ == "__main__":
    main()
