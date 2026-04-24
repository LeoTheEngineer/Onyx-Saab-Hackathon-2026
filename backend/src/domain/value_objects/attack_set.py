from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
import uuid


class AttackSetSource(str, Enum):
    MANUAL = "manual"
    RANDOM = "random"
    AI_GENERATED = "ai_generated"
    MIXED = "mixed"
    BACKFILL = "backfill"


@dataclass
class AttackSet:
    """
    A named, ordered collection of attack plan ids. Membership is stored as
    a JSON list on the row (no join table) for hackathon velocity.
    """
    set_id: str
    settings_id: str
    name: str
    description: str
    source: AttackSetSource
    plan_ids: list[str] = field(default_factory=list)
    tags: list[str] = field(default_factory=list)
    generator_prompt: str = ""
    created_at: str = field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )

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
