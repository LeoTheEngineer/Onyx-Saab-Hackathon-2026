"""
BrainRule — concrete, deterministic trigger/action rules owned by a Brain
version (in addition to its natural-language doctrine).

Rules are the executable complement to doctrine:
- Doctrine is text, consumed by LLMs at playbook-generation time.
- Rules are structured, consumed directly by the deterministic sim engine
  during a match (via the playbook executor).

A BrainVersion carries an inline list of rules so that a match is
reproducible against the exact rule set that was active when the brain
version was created. No cross-version sharing, no migration headaches.

Rules are initially auto-derived from the playbook's triggers when a new
brain version is saved. Over time, the Observer LLM proposes new rules
from match observations, and the BrainCompressor prunes duplicates.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class BrainRule:
    """
    One executable trigger->action rule. Mirrors the Trigger schema in
    DefensePlaybook but lives on the brain, not the playbook, so it can
    accumulate across training sessions without regenerating the playbook.

    Edge-triggered: the playbook executor will fire this rule at most once
    per unique (rule.name, triggering_entity_id) during a match. See
    playbook_executor.execute_playbook for the exact semantics.
    """
    name: str                          # stable id within a brain version
    when: dict                         # {"condition": "...", "filter": {...}}
    action: dict                       # {"type": "...", "count": N, ...}
    priority: int = 0                  # higher fires first; ties broken by name
    cooldown_ticks: int = 0            # secondary cooldown (rarely needed with edge-trigger)
    confidence: float = 0.5            # how confident the observer was (0..1)
    applicable_patterns: list[str] = field(default_factory=list)
    supporting_match_ids: list[str] = field(default_factory=list)
    source: str = "playbook_derived"   # "playbook_derived" | "observer_proposed" | "human"
    created_at: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "when": dict(self.when),
            "action": dict(self.action),
            "priority": self.priority,
            "cooldown_ticks": self.cooldown_ticks,
            "confidence": self.confidence,
            "applicable_patterns": list(self.applicable_patterns),
            "supporting_match_ids": list(self.supporting_match_ids),
            "source": self.source,
            "created_at": self.created_at,
        }

    @staticmethod
    def from_dict(d: dict[str, Any]) -> "BrainRule":
        return BrainRule(
            name=d.get("name", ""),
            when=dict(d.get("when", {})),
            action=dict(d.get("action", {})),
            priority=int(d.get("priority", 0)),
            cooldown_ticks=int(d.get("cooldown_ticks", 0)),
            confidence=float(d.get("confidence", 0.5)),
            applicable_patterns=list(d.get("applicable_patterns", [])),
            supporting_match_ids=list(d.get("supporting_match_ids", [])),
            source=d.get("source", "playbook_derived"),
            created_at=d.get("created_at", ""),
        )
