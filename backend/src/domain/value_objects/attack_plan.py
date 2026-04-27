from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any


class AttackActionType(str, Enum):
    LAUNCH = "launch"
    RTB = "rtb"
    PATROL = "patrol"
    INTERCEPT_ZONE = "intercept_zone"
    REGROUP = "regroup"
    HOLD = "hold"
    # FEINT: launches like a strike but auto-aborts at `abort_distance_km`
    # from target. Forces the defender to commit interceptors that never
    # see real bombers. Engine wires the auto-abort into pilot reflexes.
    FEINT = "feint"


class AttackPlanSource(str, Enum):
    CUSTOM = "custom"
    RANDOM = "random"
    AI_GENERATED = "ai_generated"


@dataclass(frozen=True)
class AttackTarget:
    type: str                      # "city" | "base" | "position" | "nearest_base"
    id: str | None = None
    x_km: float | None = None
    y_km: float | None = None


@dataclass(frozen=True)
class AbortConditions:
    """Per-action tuning of pilot reflex abort behavior."""
    p_success_threshold: float = 0.35
    jettison_weapons_on_abort: bool = True


@dataclass(frozen=True)
class RepeatSpec:
    """
    Compact way for the LLM to express a cyclic attack pattern without
    enumerating every action. `AttackPlan.from_dict` expands each action
    with a repeat block into `cycles` concrete actions at ticks
    {tick, tick+interval, tick+2*interval, ...} (with optional jitter).
    """
    interval_ticks: int = 0       # 0 disables repeat
    cycles: int = 1               # total firings INCLUDING the initial action
    jitter_ticks: int = 0         # +/- random deviation around each fire tick


@dataclass(frozen=True)
class AttackAction:
    tick: int
    type: AttackActionType
    aircraft_type: str             # "bomber" | "combat_plane" | "uav" | "drone_swarm" | "all"
    count: int = 0                 # 0 means all available of this type
    from_base: str | None = None
    target: AttackTarget | None = None
    abort_conditions: AbortConditions = field(default_factory=AbortConditions)
    # ---- B2: synchronised arrivals ----------------------------------------
    # Actions sharing a `formation_id` will have their launch ticks adjusted
    # at sim setup so they arrive at the target within the same tick. The
    # latest arrival wins (slower aircraft launch first); faster launchers
    # get pushed BACK in time to match. See _align_formations in
    # simulation_engine.
    formation_id: str | None = None
    # ---- B3: feint distance ------------------------------------------------
    # For type=FEINT: launch as normal, but auto-issue RTB once the aircraft
    # gets within `abort_distance_km` of the target. Defender wastes
    # interceptors on a no-show.
    abort_distance_km: float | None = None
    # ---- B4: conditional execution ----------------------------------------
    # Optional gate evaluated each tick the action is scheduled. If the
    # condition is currently false, the action is skipped this tick. Keeps
    # determinism since conditions read sim state at evaluation time.
    # Supported keys (see attack_plan_executor._evaluate_action_condition):
    #   defender_aircraft_committed_above: int
    #   defender_aircraft_committed_below: int
    #   tick_after: int
    #   own_aircraft_alive_above: int
    #   own_aircraft_alive_below: int
    #   target_health_below: float    (0..1; e.g. 0.5 = ≤ 50% health)
    condition: dict | None = None


@dataclass
class AttackPlan:
    """
    Scripted adversary actions over time. Attacker controls tempo;
    plan is mostly a timeline. Abort conditions modulate Layer 2 reflexes.
    """
    plan_id: str
    settings_id: str
    pattern_id: str | None         # assigned after PatternExtractor runs
    name: str
    description: str
    source: AttackPlanSource
    actions: list[AttackAction]
    tags: list[str] = field(default_factory=list)
    created_at: str = ""

    def to_dict(self) -> dict:
        return {
            "plan_id": self.plan_id,
            "settings_id": self.settings_id,
            "pattern_id": self.pattern_id,
            "name": self.name,
            "description": self.description,
            "source": self.source.value,
            "created_at": self.created_at,
            "tags": self.tags,
            "actions": [
                {
                    "tick": a.tick,
                    "type": a.type.value,
                    "aircraft_type": a.aircraft_type,
                    "count": a.count,
                    "from_base": a.from_base,
                    "target": (
                        {
                            "type": a.target.type,
                            "id": a.target.id,
                            "x_km": a.target.x_km,
                            "y_km": a.target.y_km,
                        }
                        if a.target
                        else None
                    ),
                    "abort_conditions": {
                        "p_success_threshold": a.abort_conditions.p_success_threshold,
                        "jettison_weapons_on_abort": a.abort_conditions.jettison_weapons_on_abort,
                    },
                    # New optional fields — only emitted when set, to keep
                    # the JSON tidy for old/simple plans.
                    **({"formation_id": a.formation_id} if a.formation_id else {}),
                    **(
                        {"abort_distance_km": a.abort_distance_km}
                        if a.abort_distance_km is not None
                        else {}
                    ),
                    **({"condition": a.condition} if a.condition else {}),
                }
                for a in self.actions
            ],
        }

    @staticmethod
    def from_dict(data: dict) -> "AttackPlan":
        # Defensive: LLM responses can include explicit `null` for optional
        # dict/list fields (e.g. "abort_conditions": null). `dict.get(k, default)`
        # only returns `default` when the key is missing — if the value is
        # explicitly None, it returns None. So we coerce with `or {}` / `or []`.
        import hashlib as _hashlib

        # Deterministic jitter seed derived from plan_id so re-parse is stable.
        _seed_src = str(data.get("plan_id") or data.get("id") or "")
        _seed = int(_hashlib.sha256(_seed_src.encode()).hexdigest()[:8], 16) if _seed_src else 0

        actions: list[AttackAction] = []
        for a in (data.get("actions") or []):
            target = None
            target_raw = a.get("target")
            if target_raw:
                t = target_raw if isinstance(target_raw, dict) else {}
                target = AttackTarget(
                    type=t.get("type", "position"),
                    id=t.get("id"),
                    x_km=t.get("x_km"),
                    y_km=t.get("y_km"),
                )
            ab = a.get("abort_conditions") or {}
            # All numeric / scalar defaults use `... or default` so that an
            # explicit null from the LLM is coerced, not passed through as None.
            # Optional new fields (B2/B3/B4). All default to None — old
            # plans round-trip identically.
            formation_id = a.get("formation_id") or None
            abort_distance_km_raw = a.get("abort_distance_km")
            abort_distance_km = (
                float(abort_distance_km_raw)
                if abort_distance_km_raw is not None
                else None
            )
            condition_raw = a.get("condition")
            condition = (
                dict(condition_raw)
                if isinstance(condition_raw, dict) and condition_raw
                else None
            )

            base_action = AttackAction(
                tick=int(a.get("tick") or 0),
                type=AttackActionType(a.get("type") or "launch"),
                aircraft_type=a.get("aircraft_type") or "all",
                count=int(a.get("count") or 0),
                from_base=a.get("from_base"),
                target=target,
                abort_conditions=AbortConditions(
                    p_success_threshold=(
                        ab.get("p_success_threshold")
                        if ab.get("p_success_threshold") is not None
                        else 0.35
                    ),
                    jettison_weapons_on_abort=(
                        ab.get("jettison_weapons_on_abort")
                        if ab.get("jettison_weapons_on_abort") is not None
                        else True
                    ),
                ),
                formation_id=formation_id,
                abort_distance_km=abort_distance_km,
                condition=condition,
            )
            actions.append(base_action)

            # Expand repeat block into additional concrete actions.
            rep = a.get("repeat") or {}
            interval = int(rep.get("interval_ticks") or 0)
            cycles = max(1, int(rep.get("cycles") or 1))
            jitter = max(0, int(rep.get("jitter_ticks") or 0))
            if interval > 0 and cycles > 1:
                for k in range(1, cycles):
                    _seed = (_seed * 1103515245 + 12345) & 0x7FFFFFFF
                    off = 0 if jitter == 0 else (_seed % (2 * jitter + 1)) - jitter
                    next_tick = max(0, base_action.tick + interval * k + off)
                    actions.append(AttackAction(
                        tick=next_tick,
                        type=base_action.type,
                        aircraft_type=base_action.aircraft_type,
                        count=base_action.count,
                        from_base=base_action.from_base,
                        target=base_action.target,
                        abort_conditions=base_action.abort_conditions,
                    ))
        return AttackPlan(
            plan_id=data.get("plan_id") or data.get("id", ""),
            settings_id=data.get("settings_id", ""),
            pattern_id=data.get("pattern_id"),
            name=data.get("name", "Unnamed"),
            description=data.get("description") or "",
            source=AttackPlanSource(data.get("source") or "custom"),
            actions=sorted(actions, key=lambda x: x.tick),
            tags=data.get("tags") or [],
            created_at=data.get("created_at", ""),
        )
