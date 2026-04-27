from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
import uuid

from .brain_rules import BrainRule


class BrainStatus(str, Enum):
    ACTIVE = "active"
    EMPTY = "empty"
    ARCHIVED = "archived"


@dataclass
class Brain:
    """
    Identity layer of an AI defender. Doctrine + playbook live in BrainVersion.

    Invariants:
    - active_version_id is None (empty brain) or a version_id belonging to this brain.
    - parent_brain_id / parent_version_id are set when this brain was branched.
    """
    brain_id: str
    settings_id: str
    name: str
    description: str
    active_version_id: str | None = None
    parent_brain_id: str | None = None
    parent_version_id: str | None = None
    status: BrainStatus = BrainStatus.EMPTY
    tags: list[str] = field(default_factory=list)
    created_at: str = field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )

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
    Immutable snapshot of a Brain at a moment in time.
    Contains a playbook, a doctrine snapshot (by id), a set of executable
    rules, training context, and a scorecard.
    """
    version_id: str
    brain_id: str
    settings_id: str
    version_number: int
    playbook_id: str
    doctrine_entry_ids: list[str]
    training_job_id: str | None
    parent_version_id: str | None
    notes: str
    scorecard: dict
    rules: list[BrainRule] = field(default_factory=list)
    created_at: str = field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )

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
        rules: list[BrainRule] | None = None,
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
            rules=list(rules or []),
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
            "rules": [r.to_dict() for r in self.rules],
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
            rules=[BrainRule.from_dict(r) for r in d.get("rules", [])],
            created_at=d["created_at"],
        )
