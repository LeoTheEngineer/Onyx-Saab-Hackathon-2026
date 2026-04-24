# 01 — Data model

## Domain object: `AttackSet`

Create `backend/src/domain/value_objects/attack_set.py`:

```python
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
import uuid


class AttackSetSource(str, Enum):
    MANUAL = "manual"
    RANDOM = "random"
    AI_GENERATED = "ai_generated"
    MIXED = "mixed"        # set contains plans from multiple generators
    BACKFILL = "backfill"  # migrated from tag-based batches


@dataclass
class AttackSet:
    """
    A named, ordered collection of attack plan ids.

    Membership is stored as a list of plan_ids (JSON column) rather than a
    join table. This is a deliberate tradeoff for hackathon velocity:
    - Pros: single-row reads, no joins, trivial to reorder, set-as-blob.
    - Cons: can't cheaply query "which sets contain plan X" \u2014 we'll
      scan the table when needed. Plan count is small enough that this
      is fine for now.

    If the cons start hurting, migrate to a `attack_set_plans(set_id, plan_id, order)`
    join table later.
    """
    set_id: str
    settings_id: str
    name: str
    description: str
    source: AttackSetSource
    plan_ids: list[str] = field(default_factory=list)
    tags: list[str] = field(default_factory=list)
    generator_prompt: str = ""   # for AI sets, the prompt that produced them
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

    @staticmethod
    def new(
        settings_id: str,
        name: str,
        description: str = "",
        source: AttackSetSource = AttackSetSource.MANUAL,
    ) -> "AttackSet":
        return AttackSet(
            set_id=f"set-{uuid.uuid4().hex[:12]}",
            settings_id=settings_id,
            name=name,
            description=description,
            source=source,
        )

    def to_dict(self) -> dict:
        return {
            "set_id": self.set_id,
            "settings_id": self.settings_id,
            "name": self.name,
            "description": self.description,
            "source": self.source.value,
            "plan_ids": list(self.plan_ids),
            "tags": list(self.tags),
            "generator_prompt": self.generator_prompt,
            "created_at": self.created_at,
        }

    @staticmethod
    def from_dict(d: dict) -> "AttackSet":
        return AttackSet(
            set_id=d["set_id"],
            settings_id=d["settings_id"],
            name=d["name"],
            description=d.get("description", ""),
            source=AttackSetSource(d.get("source", "manual")),
            plan_ids=list(d.get("plan_ids", [])),
            tags=list(d.get("tags", [])),
            generator_prompt=d.get("generator_prompt", ""),
            created_at=d["created_at"],
        )
```

**Domain rule**: the domain object only knows *ids*, not the full `AttackPlan` objects. Hydration is a use-case concern.

## Port: `AttackSetRepositoryPort`

Add to `backend/src/domain/ports/knowledge_base.py` alongside the other repo ports:

```python
class AttackSetRepositoryPort:
    def save(self, attack_set: "AttackSet") -> str: ...
    def get(self, set_id: str) -> "AttackSet | None": ...
    def list_by_settings(self, settings_id: str) -> list["AttackSet"]: ...
    def count_by_settings(self, settings_id: str) -> int: ...
    def delete(self, set_id: str) -> bool: ...
    def add_plan(self, set_id: str, plan_id: str) -> bool: ...
    def remove_plan(self, set_id: str, plan_id: str) -> bool: ...
```

Forward-reference the `AttackSet` type via a `TYPE_CHECKING` import block — follow the convention already in that file for other ports.

Expose it through `KnowledgeBasePort` the same way other repos are exposed. Check the existing aggregator and add `attack_sets: AttackSetRepositoryPort` to the protocol.

## DB model

Add to `backend/src/infrastructure/persistence/models.py`:

```python
class AttackSetModel(DBBase):
    __tablename__ = "attack_sets"
    set_id = Column(String, primary_key=True)
    settings_id = Column(String, nullable=False, index=True)
    name = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    source = Column(String, nullable=False)
    plan_ids_json = Column(Text, nullable=False, default="[]")
    tags_json = Column(Text, nullable=True)
    generator_prompt = Column(Text, nullable=True)
    created_at = Column(String, nullable=False)
```

## SQL repo

Add `SqlAttackSetRepo` to `backend/src/infrastructure/persistence/repos.py`. Pattern matches `SqlAttackPlanRepo` (lines 140-224). Key methods:

```python
class SqlAttackSetRepo(AttackSetRepositoryPort):
    def save(self, s: AttackSet) -> str:
        session = get_session()
        try:
            existing = session.query(AttackSetModel).get(s.set_id)
            if existing:
                existing.name = s.name
                existing.description = s.description
                existing.plan_ids_json = json.dumps(s.plan_ids)
                existing.tags_json = json.dumps(s.tags)
                existing.source = s.source.value
                existing.generator_prompt = s.generator_prompt
            else:
                session.add(AttackSetModel(
                    set_id=s.set_id,
                    settings_id=s.settings_id,
                    name=s.name,
                    description=s.description,
                    source=s.source.value,
                    plan_ids_json=json.dumps(s.plan_ids),
                    tags_json=json.dumps(s.tags),
                    generator_prompt=s.generator_prompt,
                    created_at=s.created_at,
                ))
            session.commit()
            return s.set_id
        finally:
            session.close()

    def add_plan(self, set_id: str, plan_id: str) -> bool:
        """Atomically append plan_id if not already present. Returns True if added."""
        session = get_session()
        try:
            m = session.query(AttackSetModel).get(set_id)
            if not m:
                return False
            ids = json.loads(m.plan_ids_json)
            if plan_id in ids:
                return False
            ids.append(plan_id)
            m.plan_ids_json = json.dumps(ids)
            session.commit()
            return True
        finally:
            session.close()

    def remove_plan(self, set_id: str, plan_id: str) -> bool:
        session = get_session()
        try:
            m = session.query(AttackSetModel).get(set_id)
            if not m:
                return False
            ids = json.loads(m.plan_ids_json)
            if plan_id not in ids:
                return False
            ids = [i for i in ids if i != plan_id]
            m.plan_ids_json = json.dumps(ids)
            session.commit()
            return True
        finally:
            session.close()

    # ... list_by_settings, get, count_by_settings, delete follow existing pattern
    # ... _to_domain mirrors other repos
```

Wire `attack_sets = SqlAttackSetRepo()` into `SqlKnowledgeBase.__init__` (last section of `repos.py`).

## DB schema creation

The project uses SQLAlchemy's `create_all` on startup (check `database.py` — verify before relying on this). Because we're adding a new table, the first boot will create it; no Alembic migration needed for hackathon scope.

If `create_all` is NOT called on startup, add it to the FastAPI lifespan hook in `backend/src/infrastructure/api/main.py`.

## Testing this layer

Before moving to the API, sanity-check the repo directly:

```bash
docker compose exec backend python -c "
from src.infrastructure.persistence.repos import SqlAttackSetRepo
from src.domain.value_objects.attack_set import AttackSet, AttackSetSource

repo = SqlAttackSetRepo()
s = AttackSet.new(settings_id='TESTSID', name='smoke test', source=AttackSetSource.MANUAL)
repo.save(s)
out = repo.get(s.set_id)
print(out.name, out.source.value, out.plan_ids)
repo.add_plan(s.set_id, 'plan-xyz')
print(repo.get(s.set_id).plan_ids)
repo.delete(s.set_id)
"
```

Expected output:
```
smoke test manual []
['plan-xyz']
```
