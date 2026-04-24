# 04 — Migration

## Goal

Every pre-existing `DefensePlaybook` and the historical matches it played need to be reachable through the new Brain abstraction. Otherwise the `/brains` page is empty on a fresh deploy against an existing DB and users think data was lost.

## Strategy

Group legacy data into a single **"Legacy Brain"** per settings. Each existing playbook becomes one `BrainVersion` inside that brain. The active version is the most recently created playbook (or the one with the best win rate \u2014 choose one rule and document it).

**Rule chosen**: the *most recent* existing playbook becomes the active version. Rationale \u2014 it's usually what the user was actively working with. Users can switch later.

## Backfill mapping

```
For each settings row:
    Create one Brain "Legacy Brain"   \u2190 deterministic brain_id = hash(settings_id)
    For each DefensePlaybook in that settings (sorted by created_at ascending):
        Create one BrainVersion
            version_number = 1, 2, 3, ... in order
            playbook_id = that playbook
            doctrine_entry_ids = snapshot of doctrine active at playbook.created_at
                                 (approximation: use currently-active doctrine,
                                  since we don't have a created-at filter on
                                  DoctrineEntry that matches playbook creation)
            training_job_id = None (we'd have to scan jobs to link; optional)
            scorecard = built from matches where match.defense_playbook_id == playbook.playbook_id
    Set Brain.active_version_id = last BrainVersion created

For each MatchResult for that settings:
    Find the BrainVersion whose playbook_id == match.defense_playbook_id
    Set match.brain_version_id = that version's version_id   # via kb.match_results.upsert
```

Idempotency: the deterministic brain_id (hash of settings_id) means reruns find the same brain. For versions, use `hash(settings_id + playbook_id)` so reruns don't duplicate.

## Script

Create `backend/scripts/migrate_to_brains.py`:

```python
"""
One-shot backfill: wrap every existing DefensePlaybook into a BrainVersion
attached to a per-settings "Legacy Brain".

Idempotent. Run after Feature 2 code is deployed.

Usage:
    docker compose exec backend python -m scripts.migrate_to_brains
"""
from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from datetime import datetime, timezone

from src.application.brain_service import build_scorecard
from src.domain.value_objects.brain import Brain, BrainStatus, BrainVersion
from src.infrastructure.persistence.database import get_session
from src.infrastructure.persistence.models import MatchResultModel
from src.infrastructure.persistence.repos import (
    SqlBrainRepo,
    SqlBrainVersionRepo,
    SqlDefensePlaybookRepo,
    SqlDoctrineRepo,
    SqlMatchResultRepo,
    SqlSettingsRepo,
)


def _deterministic(prefix: str, *parts: str) -> str:
    h = hashlib.sha256(":".join(parts).encode()).hexdigest()[:12]
    return f"{prefix}-bf-{h}"


def main() -> None:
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
            print(f"[migrate-brains]   settings='{settings.name[:30]}' \u2014 no playbooks, skipping")
            continue

        playbooks.sort(key=lambda p: p.created_at)

        brain_id = _deterministic("brn", settings.settings_id)
        existing_brain = brain_repo.get(brain_id)
        if existing_brain is None:
            brain = Brain(
                brain_id=brain_id,
                settings_id=settings.settings_id,
                name="Legacy Brain",
                description=(
                    "Auto-created by migration \u2014 wraps pre-Brains playbooks as "
                    "versions in their order of creation. Rename/archive at will."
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

        # Doctrine snapshot = currently active entries (approximation)
        active_doctrine = doctrine_repo.list_active(settings.settings_id)
        doctrine_ids = [e.entry_id for e in active_doctrine]

        previous_version_id: str | None = None
        latest_version_id: str | None = None

        for i, pb in enumerate(playbooks, start=1):
            version_id = _deterministic("bvr", settings.settings_id, pb.playbook_id)
            if version_repo.get(version_id):
                # Already migrated \u2014 still want to capture as the latest chain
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

            # Link matches to this brain version
            for m in matches:
                if m.brain_version_id == v.version_id:
                    continue
                m.brain_version_id = v.version_id
                match_repo.upsert(m)
                total_matches_linked += 1

        if latest_version_id and brain.active_version_id != latest_version_id:
            brain_repo.set_active_version(brain.brain_id, latest_version_id)

        print(f"[migrate-brains]   settings='{settings.name[:30]:30s}' "
              f"brain={brain.brain_id} versions={len(playbooks)}")

    print(f"[migrate-brains] done \u2014 brains={total_brains} versions={total_versions} "
          f"matches_linked={total_matches_linked}")


if __name__ == "__main__":
    main()
```

## Scorecard note

`build_scorecard` is the helper introduced in `01-data-model.md` \u2014 it lives in `backend/src/application/brain_service.py`. Make sure that file exists before running the script.

## Doctrine snapshot caveat

We snapshot **currently-active** doctrine entries onto every migrated version. This is inaccurate for historical versions (v1 of a legacy brain "knew" whatever doctrine existed in early runs, not today's) but it's the best we can do without tick-level doctrine history. Add a note in the version's `notes` field so users understand:

```
notes = f"Migrated from legacy playbook '{pb.name}'. Doctrine snapshot reflects " \
        f"active entries at migration time, not the entries that were active " \
        f"when the playbook was originally generated."
```

Actually, keep the note short for UI readability; document the caveat in `README.md` of this folder under "Known limitations" instead.

## Running

```bash
# After Feature 2 code is in place and backend has booted once (so tables exist):
docker compose exec backend python -m scripts.migrate_to_brains

# Verify
curl -s http://localhost:8000/api/v1/brains | jq '.brains[] | {name, total_versions, active_version_number, best_win_rate}'
curl -s http://localhost:8000/api/v1/brains | jq '.brains[0].brain_id' -r | \
  xargs -I{} curl -s "http://localhost:8000/api/v1/brains/{}" | jq '.versions | length'
```

Expected: at least one "Legacy Brain" with as many versions as you had playbooks, each with scorecard fields populated from historical matches.

## Recovery

If the migration produces wrong results:

```bash
docker compose exec backend python -c "
from src.infrastructure.persistence.database import get_session
from src.infrastructure.persistence.models import BrainModel, BrainVersionModel, MatchResultModel
s = get_session()
s.query(BrainVersionModel).delete()
s.query(BrainModel).delete()
s.query(MatchResultModel).update({MatchResultModel.brain_version_id: None})
s.commit()
s.close()
print('wiped brains + unlinked matches')
"
docker compose exec backend python -m scripts.migrate_to_brains
```

Playbooks, doctrine, and match results themselves are untouched \u2014 only the brain layer is rebuilt.
