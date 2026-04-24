# 01 — Data model

## Domain objects

Create `backend/src/domain/value_objects/brain.py`:

```python
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
import uuid


class BrainStatus(str, Enum):
    ACTIVE = "active"        # at least one version exists and is active
    EMPTY = "empty"          # no versions yet (just created)
    ARCHIVED = "archived"    # hidden from default listings


@dataclass
class Brain:
    """
    A named, versioned AI defender. Identity only \u2014 actual doctrine/playbook
    lives in BrainVersion rows.

    Invariants:
    - active_version_id is either None (empty brain) or a valid version_id
      belonging to this brain.
    - parent_brain_id is set when this brain was branched from another.
    """
    brain_id: str
    settings_id: str
    name: str
    description: str
    active_version_id: str | None = None
    parent_brain_id: str | None = None        # forked from this brain
    parent_version_id: str | None = None      # forked from this specific version
    status: BrainStatus = BrainStatus.EMPTY
    tags: list[str] = field(default_factory=list)
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

    @staticmethod
    def new(
        settings_id: str,
        name: str,
        description: str = "",
        parent_brain_id: str | None = None,
        parent_version_id: str | None = None,
    ) -> "Brain":
        return Brain(
            brain_id=f"brn-{uuid.uuid4().hex[:12]}",
            settings_id=settings_id,
            name=name,
            description=description,
            parent_brain_id=parent_brain_id,
            parent_version_id=parent_version_id,
        )

    def to_dict(self) -> dict:
        return {
            "brain_id": self.brain_id,
            "settings_id": self.settings_id,
            "name": self.name,
            "description": self.description,
            "active_version_id": self.active_version_id,
            "parent_brain_id": self.parent_brain_id,
            "parent_version_id": self.parent_version_id,
            "status": self.status.value,
            "tags": list(self.tags),
            "created_at": self.created_at,
        }

    @staticmethod
    def from_dict(d: dict) -> "Brain":
        return Brain(
            brain_id=d["brain_id"],
            settings_id=d["settings_id"],
            name=d["name"],
            description=d.get("description", ""),
            active_version_id=d.get("active_version_id"),
            parent_brain_id=d.get("parent_brain_id"),
            parent_version_id=d.get("parent_version_id"),
            status=BrainStatus(d.get("status", "empty")),
            tags=list(d.get("tags", [])),
            created_at=d["created_at"],
        )


@dataclass
class BrainVersion:
    """
    An immutable snapshot of a Brain at a moment in time.

    Contains:
    - playbook_id \u2014 the specific DefensePlaybook used at this version
    - doctrine_entry_ids \u2014 list of DoctrineEntry ids that were active when
      this version was frozen (snapshot, so we can show "what the brain
      knew at v3" even if doctrine later evolves)
    - scorecard \u2014 aggregate outcomes from matches played by this version
    - training_job_id \u2014 which training job produced it (if any; can be None
      for hand-authored versions or migrated legacy brains)
    """
    version_id: str
    brain_id: str
    settings_id: str
    version_number: int           # 1, 2, 3, ... per brain
    playbook_id: str
    doctrine_entry_ids: list[str]
    training_job_id: str | None   # the job that created this version
    parent_version_id: str | None  # previous version of the same brain
    notes: str                    # auto-generated summary: "+3 doctrine, +5% win rate"
    scorecard: dict              # {matches: 12, wins: 9, losses: 3, avg_fitness: 74.2, ...}
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

    @staticmethod
    def new(
        brain_id: str,
        settings_id: str,
        version_number: int,
        playbook_id: str,
        doctrine_entry_ids: list[str],
        training_job_id: str | None = None,
        parent_version_id: str | None = None,
        notes: str = "",
        scorecard: dict | None = None,
    ) -> "BrainVersion":
        return BrainVersion(
            version_id=f"bvr-{uuid.uuid4().hex[:12]}",
            brain_id=brain_id,
            settings_id=settings_id,
            version_number=version_number,
            playbook_id=playbook_id,
            doctrine_entry_ids=list(doctrine_entry_ids),
            training_job_id=training_job_id,
            parent_version_id=parent_version_id,
            notes=notes,
            scorecard=scorecard or {},
        )

    def to_dict(self) -> dict:
        return {
            "version_id": self.version_id,
            "brain_id": self.brain_id,
            "settings_id": self.settings_id,
            "version_number": self.version_number,
            "playbook_id": self.playbook_id,
            "doctrine_entry_ids": list(self.doctrine_entry_ids),
            "training_job_id": self.training_job_id,
            "parent_version_id": self.parent_version_id,
            "notes": self.notes,
            "scorecard": dict(self.scorecard),
            "created_at": self.created_at,
        }

    @staticmethod
    def from_dict(d: dict) -> "BrainVersion":
        return BrainVersion(
            version_id=d["version_id"],
            brain_id=d["brain_id"],
            settings_id=d["settings_id"],
            version_number=d["version_number"],
            playbook_id=d["playbook_id"],
            doctrine_entry_ids=list(d.get("doctrine_entry_ids", [])),
            training_job_id=d.get("training_job_id"),
            parent_version_id=d.get("parent_version_id"),
            notes=d.get("notes", ""),
            scorecard=dict(d.get("scorecard", {})),
            created_at=d["created_at"],
        )
```

## Ports

Append to `backend/src/domain/ports/knowledge_base.py`:

```python
class BrainRepositoryPort:
    def save(self, brain: "Brain") -> str: ...
    def get(self, brain_id: str) -> "Brain | None": ...
    def list_by_settings(self, settings_id: str, include_archived: bool = False) -> list["Brain"]: ...
    def count_by_settings(self, settings_id: str) -> int: ...
    def set_active_version(self, brain_id: str, version_id: str | None) -> bool: ...
    def delete(self, brain_id: str) -> bool: ...


class BrainVersionRepositoryPort:
    def save(self, version: "BrainVersion") -> str: ...
    def get(self, version_id: str) -> "BrainVersion | None": ...
    def list_by_brain(self, brain_id: str) -> list["BrainVersion"]:
        """Ordered by version_number ascending."""
        ...
    def latest_for_brain(self, brain_id: str) -> "BrainVersion | None": ...
    def next_version_number(self, brain_id: str) -> int:
        """1 if no versions exist, otherwise max(version_number) + 1."""
        ...
    def list_by_playbook(self, playbook_id: str) -> list["BrainVersion"]:
        """Used during migration to find which BrainVersion owns a legacy playbook."""
        ...
    def delete(self, version_id: str) -> bool: ...
```

Add both to `KnowledgeBasePort`'s exposed repos (`brains` and `brain_versions`).

## DB models

Append to `backend/src/infrastructure/persistence/models.py`:

```python
class BrainModel(DBBase):
    __tablename__ = "brains"
    brain_id = Column(String, primary_key=True)
    settings_id = Column(String, nullable=False, index=True)
    name = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    active_version_id = Column(String, nullable=True, index=True)
    parent_brain_id = Column(String, nullable=True)
    parent_version_id = Column(String, nullable=True)
    status = Column(String, nullable=False, default="empty", index=True)
    tags_json = Column(Text, nullable=True)
    created_at = Column(String, nullable=False)


class BrainVersionModel(DBBase):
    __tablename__ = "brain_versions"
    version_id = Column(String, primary_key=True)
    brain_id = Column(String, nullable=False, index=True)
    settings_id = Column(String, nullable=False, index=True)
    version_number = Column(Integer, nullable=False)
    playbook_id = Column(String, nullable=False, index=True)
    doctrine_entry_ids_json = Column(Text, nullable=False, default="[]")
    training_job_id = Column(String, nullable=True)
    parent_version_id = Column(String, nullable=True)
    notes = Column(Text, nullable=True)
    scorecard_json = Column(Text, nullable=True)
    created_at = Column(String, nullable=False)
```

### Match result change

Add one nullable column to `MatchResultModel` so a match can be associated with a brain version:

```python
class MatchResultModel(DBBase):
    __tablename__ = "match_results"
    # ... existing columns unchanged ...
    brain_version_id = Column(String, nullable=True, index=True)
```

**Why nullable?** Existing match rows don't have a brain. The migration backfills them where possible; anything unlinkable stays null. Nullable lets pre-migration data coexist with new data.

Update `MatchResult` value object (`backend/src/domain/value_objects/match_result.py`) to carry this field:

```python
@dataclass
class MatchResult:
    # ... existing fields ...
    brain_version_id: str | None = None
```

And update `SqlMatchResultRepo.upsert` and `_to_domain` to read/write it. Don't forget the `list_summary_by_settings` dict output \u2014 add `"brain_version_id": r.brain_version_id`.

## SQL repos

Add `SqlBrainRepo` and `SqlBrainVersionRepo` to `repos.py`. Pattern mirrors `SqlAttackSetRepo` from Feature 1.

Key method bodies:

```python
class SqlBrainRepo(BrainRepositoryPort):
    def set_active_version(self, brain_id: str, version_id: str | None) -> bool:
        session = get_session()
        try:
            m = session.query(BrainModel).get(brain_id)
            if not m:
                return False
            if version_id:
                # Sanity: version must belong to this brain
                v = session.query(BrainVersionModel).get(version_id)
                if not v or v.brain_id != brain_id:
                    return False
            m.active_version_id = version_id
            m.status = "active" if version_id else "empty"
            session.commit()
            return True
        finally:
            session.close()

    # ... other methods follow the pattern established in earlier repos


class SqlBrainVersionRepo(BrainVersionRepositoryPort):
    def next_version_number(self, brain_id: str) -> int:
        session = get_session()
        try:
            from sqlalchemy import func
            row = (
                session.query(func.max(BrainVersionModel.version_number))
                .filter_by(brain_id=brain_id)
                .scalar()
            )
            return (row or 0) + 1
        finally:
            session.close()

    def latest_for_brain(self, brain_id: str) -> BrainVersion | None:
        session = get_session()
        try:
            m = (
                session.query(BrainVersionModel)
                .filter_by(brain_id=brain_id)
                .order_by(BrainVersionModel.version_number.desc())
                .first()
            )
            return self._to_domain(m) if m else None
        finally:
            session.close()

    # ... list_by_brain sorted ascending, get, save, delete, list_by_playbook
```

Wire both into `SqlKnowledgeBase.__init__`:

```python
self.brains = SqlBrainRepo()
self.brain_versions = SqlBrainVersionRepo()
```

## Scorecard: where does it come from?

The `scorecard` dict on a `BrainVersion` is computed at **version freeze time** from the matches that were played during the training job that produced it. Skeleton:

```python
def build_scorecard(matches: list[MatchResult]) -> dict:
    if not matches:
        return {"matches": 0, "wins": 0, "losses": 0, "timeouts": 0, "avg_fitness": 0.0}
    wins = sum(1 for m in matches if m.outcome.value == "WIN")
    losses = sum(1 for m in matches if m.outcome.value == "LOSS")
    timeouts = sum(1 for m in matches if m.outcome.value == "TIMEOUT")
    return {
        "matches": len(matches),
        "wins": wins,
        "losses": losses,
        "timeouts": timeouts,
        "win_rate": wins / len(matches),
        "avg_fitness": sum(m.fitness_score for m in matches) / len(matches),
        "avg_casualties": sum(m.metrics.total_civilian_casualties for m in matches) / len(matches),
        "capital_survival_rate": sum(1 for m in matches if m.metrics.capital_survived) / len(matches),
    }
```

Put this helper in `backend/src/application/brain_service.py` (new file). It's consumed by the training orchestrator (Feature 3) and by the migration (Feature 2 `04-migration.md`).

## Doctrine snapshot semantics

When a `BrainVersion` freezes, it stores `doctrine_entry_ids = [all currently-active doctrine entries]`. This is a *pointer snapshot*, not a deep copy \u2014 doctrine entries are already versioned on their own (`DoctrineEntry.version`, `parent_entry_id`), so the ids remain stable identifiers even after supersession.

Consequence: viewing a version from 3 weeks ago shows exactly the doctrine set that was active when it was frozen, without duplicating text.

## Test this layer

```bash
docker compose exec backend python -c "
from src.infrastructure.persistence.repos import (
    SqlBrainRepo, SqlBrainVersionRepo, SqlSettingsRepo
)
from src.domain.value_objects.brain import Brain, BrainVersion

settings_id = SqlSettingsRepo().get_active().settings_id
brain_repo = SqlBrainRepo()
version_repo = SqlBrainVersionRepo()

b = Brain.new(settings_id=settings_id, name='round-trip brain')
brain_repo.save(b)

v1 = BrainVersion.new(
    brain_id=b.brain_id, settings_id=settings_id,
    version_number=version_repo.next_version_number(b.brain_id),
    playbook_id='fake-playbook-1', doctrine_entry_ids=['d1', 'd2'],
    notes='initial', scorecard={'wins': 0, 'matches': 0},
)
version_repo.save(v1)

v2 = BrainVersion.new(
    brain_id=b.brain_id, settings_id=settings_id,
    version_number=version_repo.next_version_number(b.brain_id),
    playbook_id='fake-playbook-2', doctrine_entry_ids=['d1', 'd2', 'd3'],
    parent_version_id=v1.version_id, notes='+1 doctrine',
    scorecard={'wins': 8, 'matches': 10, 'win_rate': 0.8},
)
version_repo.save(v2)

brain_repo.set_active_version(b.brain_id, v2.version_id)

latest = version_repo.latest_for_brain(b.brain_id)
versions = version_repo.list_by_brain(b.brain_id)
assert latest.version_number == 2
assert len(versions) == 2 and versions[0].version_number == 1
assert brain_repo.get(b.brain_id).active_version_id == v2.version_id
print('brain/version round-trip OK')

# Cleanup
for v in versions:
    version_repo.delete(v.version_id)
brain_repo.delete(b.brain_id)
"
```
