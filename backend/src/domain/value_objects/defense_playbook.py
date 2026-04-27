from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum

from .posture import Posture


class PlaybookSource(str, Enum):
    AI_GENERATED = "ai_generated"
    CUSTOM = "custom"
    COACHED = "coached"   # produced during a coach iteration after reflection


# ==== Standing Orders ====

@dataclass(frozen=True)
class StandingOrder:
    """
    A long-running assignment like 'keep 2-ship CAP over capital'.
    Runs every tick; simulation tries to maintain the specified posture.
    """
    name: str
    type: str                       # "patrol" | "ready_alert" | "defensive_line"
    aircraft_type: str              # "combat_plane" | "uav" | "any"
    count: int                      # number of aircraft to dedicate
    zone: dict                      # {"type":"circle","center":"arktholm","radius_km":80}
                                    # or {"type":"line","from":[x,y],"to":[x,y]}
                                    # or {"type":"point","position":[x,y]}
    base: str | None = None         # which base to draw from (optional)
    rotation_fuel_threshold: float = 0.35  # swap out at this fuel fraction
    priority: int = 0                       # higher = maintained first under scarcity


# ==== Triggers (reactive rules) ====

@dataclass(frozen=True)
class Trigger:
    """
    A conditional rule fired every tick based on state.
    Condition DSL is simple: string key with parameters.

    `mutex_group` (optional) names a coordination class — at most one
    trigger from any single group fires per tick. Use this to force
    "rules A, B, C are alternative responses to the same situation —
    pick one, not all."
    """
    name: str
    when: dict                      # {"condition": "bomber_detected_within_km_of_asset",
                                    #  "threshold_km": 400,
                                    #  "asset_type": ["capital", "city"]}
    action: dict                    # {"type":"scramble_intercept","count":3,"from":"nearest"}
    priority: int = 0               # higher fires first
    cooldown_ticks: int = 0         # min ticks between firings
    mutex_group: str = ""           # empty = independent; non-empty groups
                                    # are mutually exclusive per tick


# ==== Constraints (hard limits) ====

@dataclass(frozen=True)
class Constraints:
    reserve_fraction: float = 0.30              # always keep N% grounded
    never_leave_capital_uncovered: bool = True
    max_commit_from_base_fraction: float = 0.70 # don't drain one base
    min_fuel_to_launch_fraction: float = 0.40


# ==== Full Playbook ====

@dataclass
class DefensePlaybook:
    """
    The defender's 'brain'. Not a timeline — a reactive ruleset wrapped
    around a structured Posture invariant.

    Executed deterministically by PlaybookExecutor each tick. The executor
    enforces this ordering:
      1. Posture invariants (base floors, commit budgets) constrain the
         candidate aircraft pool BEFORE rules see it.
      2. Zone-owner CAP is maintained as a standing fact, regardless of
         which trigger is firing.
      3. Triggers compete on priority; mutex_group enforces "pick one
         not many" within a coordination class.
      4. Standing orders fill remaining gaps.

    Compared to the previous ruleset-only design, the explicit Posture +
    mutex_groups give the LLM a direct vocabulary for "these decisions
    need to be coordinated, not independent."
    """
    playbook_id: str
    settings_id: str
    name: str
    description: str
    source: PlaybookSource
    standing_orders: list[StandingOrder]
    triggers: list[Trigger]
    constraints: Constraints
    doctrine_notes: str = ""
    parent_playbook_id: str | None = None       # lineage for coached versions
    created_at: str = ""
    # Coordinated-decision extensions (recommendations #1, #4, #5).
    posture: Posture = field(default_factory=Posture)
    mutex_groups: list[list[str]] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "playbook_id": self.playbook_id,
            "settings_id": self.settings_id,
            "name": self.name,
            "description": self.description,
            "source": self.source.value,
            "standing_orders": [
                {
                    "name": o.name,
                    "type": o.type,
                    "aircraft_type": o.aircraft_type,
                    "count": o.count,
                    "zone": o.zone,
                    "base": o.base,
                    "rotation_fuel_threshold": o.rotation_fuel_threshold,
                    "priority": o.priority,
                }
                for o in self.standing_orders
            ],
            "triggers": [
                {
                    "name": t.name,
                    "when": t.when,
                    "action": t.action,
                    "priority": t.priority,
                    "cooldown_ticks": t.cooldown_ticks,
                    "mutex_group": t.mutex_group,
                }
                for t in self.triggers
            ],
            "constraints": {
                "reserve_fraction": self.constraints.reserve_fraction,
                "never_leave_capital_uncovered": self.constraints.never_leave_capital_uncovered,
                "max_commit_from_base_fraction": self.constraints.max_commit_from_base_fraction,
                "min_fuel_to_launch_fraction": self.constraints.min_fuel_to_launch_fraction,
            },
            "doctrine_notes": self.doctrine_notes,
            "parent_playbook_id": self.parent_playbook_id,
            "created_at": self.created_at,
            "posture": self.posture.to_dict(),
            "mutex_groups": [list(g) for g in self.mutex_groups],
        }

    @staticmethod
    def from_dict(data: dict) -> "DefensePlaybook":
        # Defensive parsing — the LLM occasionally drops `name`/`type` on
        # individual orders or triggers. Skip malformed entries instead of
        # raising so the entire training run survives one bad emission.
        orders: list[StandingOrder] = []
        for o in data.get("standing_orders") or []:
            if not isinstance(o, dict):
                continue
            name = (o.get("name") or "").strip()
            otype = (o.get("type") or "").strip()
            if not name or not otype:
                continue
            orders.append(StandingOrder(
                name=name,
                type=otype,
                aircraft_type=o.get("aircraft_type", "any"),
                count=int(o.get("count", 2)),
                zone=o.get("zone") or {},
                base=o.get("base"),
                rotation_fuel_threshold=float(o.get("rotation_fuel_threshold", 0.35)),
                priority=int(o.get("priority", 0)),
            ))

        triggers: list[Trigger] = []
        for t in data.get("triggers") or []:
            if not isinstance(t, dict):
                continue
            name = (t.get("name") or "").strip()
            if not name:
                continue
            triggers.append(Trigger(
                name=name,
                when=t.get("when") or {},
                action=t.get("action") or {},
                priority=int(t.get("priority", 0)),
                cooldown_ticks=int(t.get("cooldown_ticks", 0)),
                mutex_group=t.get("mutex_group", ""),
            ))
        c = data.get("constraints", {})
        constraints = Constraints(
            reserve_fraction=c.get("reserve_fraction", 0.30),
            never_leave_capital_uncovered=c.get("never_leave_capital_uncovered", True),
            max_commit_from_base_fraction=c.get("max_commit_from_base_fraction", 0.70),
            min_fuel_to_launch_fraction=c.get("min_fuel_to_launch_fraction", 0.40),
        )
        # Mutex groups arrive as list[list[str]]; defensively normalise
        # any malformed entries (None, single strings, dicts) to dropped.
        raw_groups = data.get("mutex_groups") or []
        groups: list[list[str]] = []
        for g in raw_groups:
            if isinstance(g, list):
                names = [str(x) for x in g if isinstance(x, str) and x]
                if len(names) >= 2:
                    groups.append(names)

        return DefensePlaybook(
            playbook_id=data.get("playbook_id") or data.get("id", ""),
            settings_id=data.get("settings_id", ""),
            name=data.get("name", "Unnamed"),
            description=data.get("description", ""),
            source=PlaybookSource(data.get("source", "custom")),
            standing_orders=orders,
            triggers=triggers,
            constraints=constraints,
            doctrine_notes=data.get("doctrine_notes", ""),
            parent_playbook_id=data.get("parent_playbook_id"),
            created_at=data.get("created_at", ""),
            posture=Posture.from_dict(data.get("posture")),
            mutex_groups=groups,
        )
