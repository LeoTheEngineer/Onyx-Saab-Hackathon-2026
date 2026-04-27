from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum

from ..value_objects.damage_model import AIRCRAFT_WEAPON_TYPE, WeaponType
from ..value_objects.engagement_result import DamageLevel
from ..value_objects.position import Position


class Side(str, Enum):
    NORTH = "north"
    SOUTH = "south"


class AircraftType(str, Enum):
    DRONE_SWARM = "drone_swarm"
    UAV = "uav"
    COMBAT_PLANE = "combat_plane"
    BOMBER = "bomber"


class AircraftState(str, Enum):
    GROUNDED = "grounded"
    AIRBORNE = "airborne"
    REFUELING = "refueling"
    REARMING = "rearming"
    MAINTENANCE = "maintenance"
    ENGAGED = "engaged"
    DAMAGED = "damaged"          # airborne but combat-reduced
    REPAIRING = "repairing"      # at base, battle damage repair
    DESTROYED = "destroyed"


# Research-backed defaults (see research/aircraft_performance.md)
#
# Range = fuel_capacity / fuel_burn_rate, in km. Numbers chosen to match
# real-world platform classes that map onto each archetype:
#
#   DRONE_SWARM  → Shahed-136 / Geran-2 loitering munition (~2000 km range,
#                  ~185 km/h cruise). Old fuel_capacity=200 gave a 200 km
#                  range, which made every drone strike fail outside a
#                  small bubble around the launching base. Bumped to a
#                  realistic 2000 km range; theater diagonal is ~1300 km
#                  so this comfortably covers any plausible target.
#   UAV          → MQ-9-class medium-altitude long-endurance (~1850 km
#                  combat radius, ~300 km/h). Game range is generous on
#                  purpose so UAVs can sustain orbits.
#   COMBAT_PLANE → Su-35 / F-16-class fighter (~600-1000 km combat radius,
#                  ~950 km/h cruise). Game range supports escort + return.
#   BOMBER       → Tu-95 / strategic bomber-class (~6000+ km, ~750 km/h).
#                  Game range capped at ~2400 km — beyond the 1300 km
#                  theater anyway.
#
# All speeds are sustained cruise (km/h), not burst. fuel_burn_rate is
# fuel-units per km of motion (see movement.py). Idle/loiter burn is a
# fixed ~5 fuel/tick handled separately when target_position is None.
#
AIRCRAFT_SPECS: dict[AircraftType, dict] = {
    AircraftType.DRONE_SWARM: {
        "speed_kmh": 185,             # Shahed-136 cruise
        "fuel_capacity": 2000,        # 2000 km one-way range (kamikaze)
        "fuel_burn_rate": 1.0,
        "refuel_time_minutes": 60,
        "ammo_capacity": 15,
        "rearm_time_minutes": 30,
        "maintenance_time_minutes": 20,
        "combat_matchups": {
            "drone_swarm": 0.50, "uav": 0.60,
            "combat_plane": 0.15, "bomber": 0.70,
        },
    },
    AircraftType.UAV: {
        "speed_kmh": 300,             # MQ-9-class cruise
        "fuel_capacity": 1500,        # 7500 km range (long-loiter design)
        "fuel_burn_rate": 0.20,
        "refuel_time_minutes": 30,
        "ammo_capacity": 4,
        "rearm_time_minutes": 20,
        "maintenance_time_minutes": 45,
        "combat_matchups": {
            "drone_swarm": 0.40, "uav": 0.50,
            "combat_plane": 0.10, "bomber": 0.55,
        },
    },
    AircraftType.COMBAT_PLANE: {
        "speed_kmh": 950,             # Su-35 / F-16 cruise
        "fuel_capacity": 3400,        # ~2700 km range (escort + return)
        "fuel_burn_rate": 1.26,
        "refuel_time_minutes": 10,
        "ammo_capacity": 6,
        "rearm_time_minutes": 15,
        "maintenance_time_minutes": 30,
        "combat_matchups": {
            "drone_swarm": 0.85, "uav": 0.90,
            "combat_plane": 0.50, "bomber": 0.75,
        },
    },
    AircraftType.BOMBER: {
        "speed_kmh": 750,             # Tu-95-class cruise
        "fuel_capacity": 9000,        # ~2400 km range
        "fuel_burn_rate": 3.73,
        "refuel_time_minutes": 30,
        "ammo_capacity": 8,
        "rearm_time_minutes": 45,
        "maintenance_time_minutes": 60,
        "combat_matchups": {
            "drone_swarm": 0.30, "uav": 0.45,
            "combat_plane": 0.25, "bomber": 0.50,
        },
    },
}


# Per-type pilot reflex parameters (see Development/Architecture/PILOT_REFLEXES.md)
REFLEX_PARAMS: dict[AircraftType, dict] = {
    AircraftType.COMBAT_PLANE: {
        "bingo_fuel_threshold": 0.18,
        "abort_p_success_threshold": 0.25,
        "bugout_ratio": 2.0,
        "abort_action": "DISENGAGE_RTB",
    },
    AircraftType.BOMBER: {
        "bingo_fuel_threshold": 0.22,
        "abort_p_success_threshold": 0.40,
        "bugout_ratio": 1.2,
        "abort_action": "JETTISON_WEAPONS_RTB",
    },
    AircraftType.UAV: {
        "bingo_fuel_threshold": 0.15,
        "abort_p_success_threshold": 0.35,
        "bugout_ratio": 1.5,
        "abort_action": "RTB",
    },
    AircraftType.DRONE_SWARM: {
        "bingo_fuel_threshold": 0.10,
        "abort_p_success_threshold": 0.15,
        "bugout_ratio": 1.0,
        "abort_action": "CONTINUE",
    },
}


@dataclass
class Aircraft:
    id: str
    type: AircraftType
    side: Side
    position: Position
    state: AircraftState
    fuel_current: float
    fuel_capacity: float
    fuel_burn_rate: float
    speed_kmh: float
    ammo_current: int
    ammo_capacity: int
    refuel_time_minutes: float
    rearm_time_minutes: float
    maintenance_time_minutes: float
    combat_matchups: dict[str, float]
    assigned_base: str

    # Runtime state
    service_ticks_remaining: int = 0
    target_position: Position | None = None
    target_id: str | None = None

    # Damage tracking
    damage_level: DamageLevel = DamageLevel.NONE
    speed_modifier: float = 1.0       # effective speed = speed_kmh * speed_modifier

    # Per-action abort threshold override (set by attack plan action)
    abort_threshold_override: float | None = None

    # B3 — feint distance: when set (km), the FEINT_ABORT pilot reflex
    # auto-issues an RTB once this aircraft gets within the threshold of
    # its current target_position. Cleared on landing.
    feint_abort_distance_km: float | None = None

    # Last tick a non-reflex command (launch/patrol/relocate) was applied.
    # Used to suppress oscillation: non-reflex re-commands within
    # RECOMMAND_GUARD_TICKS are ignored so aircraft don't thrash between
    # competing triggers each tick. Reflexes (RTB on bingo/damage) bypass.
    last_commanded_tick: int = -1000

    # What this aircraft's primary weapon is (for strike resolution)
    @property
    def primary_weapon(self) -> WeaponType:
        return AIRCRAFT_WEAPON_TYPE.get(self.type.value, WeaponType.MISSILES)

    @property
    def reflex_params(self) -> dict:
        return REFLEX_PARAMS[self.type]

    @property
    def is_available(self) -> bool:
        return self.state in (
            AircraftState.GROUNDED,
            AircraftState.AIRBORNE,
            AircraftState.DAMAGED,
        )

    @property
    def is_alive(self) -> bool:
        return self.state != AircraftState.DESTROYED

    @property
    def is_airborne(self) -> bool:
        return self.state in (AircraftState.AIRBORNE, AircraftState.DAMAGED, AircraftState.ENGAGED)

    @property
    def fuel_fraction(self) -> float:
        if self.fuel_capacity <= 0:
            return 0.0
        return self.fuel_current / self.fuel_capacity

    @property
    def effective_speed_kmh(self) -> float:
        return self.speed_kmh * self.speed_modifier

    def abort_threshold(self) -> float:
        if self.abort_threshold_override is not None:
            return self.abort_threshold_override
        return self.reflex_params["abort_p_success_threshold"]

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "type": self.type.value,
            "side": self.side.value,
            "position": [self.position.x_km, self.position.y_km],
            "state": self.state.value,
            "fuel": round(self.fuel_fraction, 2),
            "ammo": self.ammo_current,
            "damage_level": self.damage_level.value,
            "speed_modifier": round(self.speed_modifier, 2),
        }


def create_aircraft(
    aircraft_id: str,
    aircraft_type: AircraftType,
    side: Side,
    position: Position,
    assigned_base: str,
) -> Aircraft:
    specs = AIRCRAFT_SPECS[aircraft_type]
    return Aircraft(
        id=aircraft_id,
        type=aircraft_type,
        side=side,
        position=position,
        state=AircraftState.GROUNDED,
        fuel_current=specs["fuel_capacity"],
        fuel_capacity=specs["fuel_capacity"],
        fuel_burn_rate=specs["fuel_burn_rate"],
        speed_kmh=specs["speed_kmh"],
        ammo_current=specs["ammo_capacity"],
        ammo_capacity=specs["ammo_capacity"],
        refuel_time_minutes=specs["refuel_time_minutes"],
        rearm_time_minutes=specs["rearm_time_minutes"],
        maintenance_time_minutes=specs["maintenance_time_minutes"],
        combat_matchups=dict(specs["combat_matchups"]),
        assigned_base=assigned_base,
    )
