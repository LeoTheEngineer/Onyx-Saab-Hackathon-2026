"""
Posture — structured standing constraints that the deterministic engine
enforces BEFORE evaluating any rule.

Where doctrine is free-form text the LLM consumes at playbook-generation
time, and rules are reactive trigger->action pairs, posture is a third
layer: invariants the executor honours every tick, regardless of which
rule fires.

Three invariant types:

1. **Base floors** — `{base_id: min_aircraft_to_keep_grounded}`.
   No rule may pull aircraft from base X if doing so would drop X's
   grounded count below the floor. Hard filter on the candidate pool
   inside scramble_intercept and commit_reserve actions.

2. **Zone owners** — list of `{asset_id, base_id, count, aircraft_type}`.
   The executor maintains a CAP over each owned asset using the named
   base. Functionally a beefed-up StandingOrder, but persistent and
   declarative. Survives across rule fires.

3. **Commit budgets** — `{asset_id: max_aircraft_committed}`.
   Sum of aircraft committed to defending one asset (across all rules
   firing this match) cannot exceed this number. Prevents 8 different
   rules from each scrambling 4 planes at the same drone swarm.

Posture lives on the playbook, not on the brain — it's regenerated each
training run alongside the triggers, but read by the executor as state.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class ZoneOwner:
    """A persistent CAP assignment over a defended asset."""
    asset_id: str                      # city or base id this owner protects
    base_id: str                       # which base provides the aircraft
    count: int                         # how many aircraft on station
    aircraft_type: str = "combat_plane"
    radius_km: float = 80.0            # patrol radius around the asset
    priority: int = 50                 # ordering when posture maintenance
                                       # competes for the same base pool


@dataclass(frozen=True)
class Posture:
    """
    Hard executor invariants. Read once per tick, before triggers fire.

    Defaults to "no posture" so an empty Posture is harmless and the
    executor degrades to pure trigger-based behaviour.
    """
    base_floors: dict[str, int] = field(default_factory=dict)
    zone_owners: tuple[ZoneOwner, ...] = field(default_factory=tuple)
    commit_budgets: dict[str, int] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "base_floors": dict(self.base_floors),
            "zone_owners": [
                {
                    "asset_id": z.asset_id,
                    "base_id": z.base_id,
                    "count": z.count,
                    "aircraft_type": z.aircraft_type,
                    "radius_km": z.radius_km,
                    "priority": z.priority,
                }
                for z in self.zone_owners
            ],
            "commit_budgets": dict(self.commit_budgets),
        }

    @staticmethod
    def from_dict(d: dict[str, Any] | None) -> "Posture":
        if not d:
            return Posture()
        owners = tuple(
            ZoneOwner(
                asset_id=z.get("asset_id", ""),
                base_id=z.get("base_id", ""),
                count=int(z.get("count", 2)),
                aircraft_type=z.get("aircraft_type", "combat_plane"),
                radius_km=float(z.get("radius_km", 80.0)),
                priority=int(z.get("priority", 50)),
            )
            for z in (d.get("zone_owners") or [])
            if isinstance(z, dict) and z.get("asset_id") and z.get("base_id")
        )
        floors = {
            str(k): int(v)
            for k, v in (d.get("base_floors") or {}).items()
            if isinstance(v, (int, float))
        }
        budgets = {
            str(k): int(v)
            for k, v in (d.get("commit_budgets") or {}).items()
            if isinstance(v, (int, float))
        }
        return Posture(
            base_floors=floors,
            zone_owners=owners,
            commit_budgets=budgets,
        )
