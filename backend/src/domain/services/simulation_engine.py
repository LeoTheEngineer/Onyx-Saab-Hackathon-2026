"""
Main simulation engine. Deterministic given (attack_plan_id, defense_playbook_id,
settings_id) — RNG seeded from the triple. Pure Python, no external dependencies,
no LLM calls during the tick loop.

Tick phases (per Development/SIMULATION.md + revised architecture):

  1. DETECT       - enemy aircraft detected by defender sensors
  2. REFLEXES     - Layer 2 pilot autonomous decisions
  3. ATTACK CMD   - Attacker executes scheduled plan actions
  4. DEFENSE CMD  - Defender executes playbook (triggers + standing orders)
  5. APPLY CMDS   - Apply all commands (launch, intercept, RTB, patrol, hold, relocate)
  6. MOVE         - Aircraft physics (move, burn fuel, land)
  7. ENGAGE       - Multi-step BVR engagement resolution
  8. STRIKE       - Strikers empty magazines on targets at arrival
  9. KILL PARKED  - Destroy parked aircraft at damaged/destroyed bases
 10. SERVICE      - Refuel, rearm, repair, base resupply
 11. RECORD       - Snapshot for replay log
 12. CHECK        - Termination conditions
"""

from __future__ import annotations

import hashlib
import random
import uuid
from datetime import datetime, timezone

from ..entities.aircraft import (
    Aircraft,
    AircraftState,
    AircraftType,
    Side,
    create_aircraft,
)
from ..entities.location import Location
from ..entities.simulation import (
    SimulationConfig,
    SimulationState,
    SimulationStatus,
    SimulationTick,
)
from ..value_objects.attack_plan import AttackPlan
from ..value_objects.damage_model import LocationArchetype
from ..value_objects.defense_playbook import DefensePlaybook
from ..value_objects.engagement_result import DamageLevel, EngagementParams
from ..value_objects.event import Event, EventType
from ..value_objects.match_result import MatchResult, SimulationOutcome
from ..value_objects.metrics import SimulationMetrics
from ..value_objects.position import Position
from ..value_objects.settings import Settings
from .attack_plan_executor import execute_attack_plan
from .detection import detect_threats
from .engagement_engine import resolve_engagements
from .fitness import compute_fitness
from .movement import advance_aircraft, pick_rtb_base
from .pilot_reflexes import evaluate_reflexes_bulk
from .playbook_executor import Command, ExecutorState, execute_playbook
from .service_manager import kill_parked_aircraft, service_aircraft
from .strike_resolver import resolve_strikes


def run_simulation(
    settings: Settings,
    attack_plan: AttackPlan,
    defense_playbook: DefensePlaybook,
    defender_side: Side = Side.NORTH,
    live_commander=None,                   # callable(tick, defender_state, tick_events) -> list[Command]
    live_attacker=None,                    # callable(tick, attacker_state,  tick_events) -> list[Command]
) -> MatchResult:
    """
    Run one full simulation deterministically.
    RNG seeded from (attack_plan_id, defense_playbook_id, settings_id).
    """
    seed = _compute_deterministic_seed(
        attack_plan.plan_id, defense_playbook.playbook_id, settings.settings_id,
    )
    rng = random.Random(seed)

    # ==== Build initial world state ====
    attacker_side = Side.SOUTH if defender_side == Side.NORTH else Side.NORTH
    friendly_bases, friendly_cities = _build_locations(settings, defender_side)
    enemy_bases, enemy_cities = _build_locations(settings, attacker_side)

    friendly_aircraft = _build_aircraft(
        settings, defender_side, friendly_bases,
    )
    enemy_aircraft = _build_aircraft(
        settings, attacker_side, enemy_bases,
    )

    max_ticks = settings.max_ticks
    tick_minutes = settings.tick_minutes

    # B2 — formation alignment. Returns a NEW AttackPlan with launch ticks
    # rewritten so every action sharing a `formation_id` arrives at its
    # target on the same tick (the latest member sets the arrival). Plans
    # without formations pass through unchanged. plan_id is preserved so
    # determinism / replay caching still hold.
    # Must happen AFTER `tick_minutes` is defined; the alignment math uses
    # it to convert km/h → ticks.
    attack_plan = _align_formations(
        attack_plan,
        enemy_bases,
        friendly_bases + friendly_cities + enemy_cities,
        tick_minutes,
    )

    executor_state = ExecutorState()
    engagement_params = _parse_engagement_params(settings)

    event_log: list[SimulationTick] = []
    all_events: list[Event] = []       # flat for fitness/analysis
    outcome = SimulationOutcome.UNDECIDED

    # Dead-tick watchdog: track the last tick where anything "meaningful"
    # happened. If DEAD_TICK_THRESHOLD ticks pass with nothing happening and
    # no scheduled attack actions remain, terminate early — saves wall-clock
    # on quiescent tails and keeps replays short.
    MEANINGFUL_EVENT_TYPES = {
        EventType.LAUNCH,
        EventType.ENGAGEMENT,
        EventType.AIRCRAFT_DESTROYED,
        EventType.WEAPONS_DELIVERED,
        EventType.LOCATION_DESTROYED,
        EventType.CIVILIAN_CASUALTIES,
        EventType.LAUNCH_DISABLED,
    }
    DEAD_TICK_THRESHOLD = 50
    last_meaningful_tick = 0

    # ==== Tick 0 snapshot ====
    all_ac = friendly_aircraft + enemy_aircraft
    all_locs = friendly_bases + enemy_bases + friendly_cities + enemy_cities
    t0_events = [Event(
        type=EventType.SIMULATION_STARTED,
        tick=0,
        payload={
            "defender_side": defender_side.value,
            "attack_plan_id": attack_plan.plan_id,
            "defense_playbook_id": defense_playbook.playbook_id,
            "settings_id": settings.settings_id,
        },
    )]
    event_log.append(_record(0, all_ac, all_locs, t0_events))

    # ==== Main loop ====
    for tick in range(1, max_ticks + 1):
        tick_events: list[Event] = []

        # 1. DETECT — defender sees attackers
        detected = detect_threats(
            own_aircraft=friendly_aircraft,
            own_bases=friendly_bases,
            enemy_aircraft=enemy_aircraft,
            base_detection_range_km=400.0,
            air_detection_range_km=150.0,
        )
        # Attacker also detects defenders (symmetric)
        detected_attacker = detect_threats(
            own_aircraft=enemy_aircraft,
            own_bases=enemy_bases,
            enemy_aircraft=friendly_aircraft,
            base_detection_range_km=400.0,
            air_detection_range_km=150.0,
        )

        friendly_state = SimulationState(
            tick=tick,
            friendly_aircraft=friendly_aircraft,
            enemy_aircraft=enemy_aircraft,
            friendly_bases=friendly_bases,
            enemy_bases=enemy_bases,
            friendly_cities=friendly_cities,
            enemy_cities=enemy_cities,
            detected_threats=detected,
        )
        attacker_state = SimulationState(
            tick=tick,
            friendly_aircraft=enemy_aircraft,
            enemy_aircraft=friendly_aircraft,
            friendly_bases=enemy_bases,
            enemy_bases=friendly_bases,
            friendly_cities=enemy_cities,
            enemy_cities=friendly_cities,
            detected_threats=detected_attacker,
        )

        # 2. REFLEXES — Layer 2 autonomous decisions for all airborne aircraft
        reflex_tasked: set[str] = set()
        reflex_commands: list[Command] = []
        ac_by_id = {a.id: a for a in friendly_aircraft + enemy_aircraft}

        # Bulk-evaluate reflexes in one pass (vectorized nearest-enemy lookups)
        friendly_reflexes = evaluate_reflexes_bulk(friendly_aircraft, friendly_state)
        enemy_reflexes = evaluate_reflexes_bulk(enemy_aircraft, attacker_state)

        for reflex in friendly_reflexes + enemy_reflexes:
            ac = ac_by_id.get(reflex.aircraft_id)
            if ac is None:
                continue
            reflex_tasked.add(reflex.aircraft_id)
            if reflex.action in ("RTB", "DISENGAGE_RTB", "JETTISON_WEAPONS_RTB"):
                if reflex.action == "JETTISON_WEAPONS_RTB":
                    ac.ammo_current = 0
                reflex_commands.append(Command(
                    type="rtb",
                    aircraft_id=ac.id,
                    target_id=reflex.target_base_id,
                ))
            tick_events.append(Event(
                type=EventType.PILOT_REFLEX,
                tick=tick,
                payload={
                    "aircraft_id": reflex.aircraft_id,
                    "aircraft_type": ac.type.value,
                    "side": ac.side.value,
                    "reflex": reflex.kind.value,
                    "action": reflex.action,
                    "p_success": reflex.p_success,
                    "threshold": reflex.threshold,
                    "rationale": reflex.rationale,
                },
            ))

        # 3. ATTACK COMMANDS — attacker's plan actions for this tick
        attacker_tasked: set[str] = set(reflex_tasked)
        attack_commands, attack_events = execute_attack_plan(
            plan=attack_plan,
            state=attacker_state,
            tick=tick,
            already_tasked=attacker_tasked,
        )
        tick_events.extend(attack_events)

        # Optional: live attacker can append additional commands.
        # Receives the attacker-POV state. Additive on top of the scripted
        # plan — LLM-vs-LLM mode passes an empty plan + relies entirely on
        # the live attacker.
        if live_attacker is not None:
            llm_attack_commands = live_attacker(tick, attacker_state, tick_events)
            if llm_attack_commands:
                attack_commands.extend(llm_attack_commands)
                tick_events.append(Event(
                    type=EventType.LLM_COMMAND,
                    tick=tick,
                    payload={"side": "attacker", "count": len(llm_attack_commands)},
                ))

        # 4. DEFENSE COMMANDS — playbook triggers + standing orders
        defender_tasked: set[str] = set(reflex_tasked)
        defense_commands, defense_events = execute_playbook(
            playbook=defense_playbook,
            state=friendly_state,
            executor_state=executor_state,
            tick=tick,
            already_tasked=defender_tasked,
        )
        tick_events.extend(defense_events)

        # Optional: live commander can add/override commands
        if live_commander is not None:
            llm_commands = live_commander(tick, friendly_state, tick_events)
            if llm_commands:
                defense_commands.extend(llm_commands)
                tick_events.append(Event(
                    type=EventType.LLM_COMMAND,
                    tick=tick,
                    payload={"count": len(llm_commands)},
                ))

        # 5. APPLY COMMANDS
        # Reflex commands always apply (safety-critical). Non-reflex commands
        # go through the anti-oscillation guard inside _apply_commands.
        # Apply commands and fold any safety-gate events into the tick log.
        # Reflex commands run first so e.g. a bingo-fuel RTB always wins
        # over a competing patrol order issued the same tick.
        tick_events.extend(_apply_commands(
            reflex_commands, friendly_aircraft, friendly_bases, tick, is_reflex=True,
        ))
        tick_events.extend(_apply_commands(
            defense_commands, friendly_aircraft, friendly_bases, tick, is_reflex=False,
        ))
        tick_events.extend(_apply_commands(
            attack_commands, enemy_aircraft, enemy_bases, tick, is_reflex=False,
        ))

        # 6. MOVE
        move_events = advance_aircraft(
            aircraft_list=friendly_aircraft + enemy_aircraft,
            friendly_bases=friendly_bases,
            enemy_bases=enemy_bases,
            tick_minutes=tick_minutes,
            tick=tick,
        )
        tick_events.extend(move_events)

        # 7. ENGAGE — multi-step BVR.
        # Range comes from an explicit parameter (km), independent of the Pk
        # probability used for damage rolls.
        _, eng_events = resolve_engagements(
            friendly=friendly_aircraft,
            enemy=enemy_aircraft,
            engagement_range_km=engagement_params.engagement_range_km,
            rng=rng,
            tick=tick,
            params=engagement_params,
        )
        tick_events.extend(eng_events)

        # 8. STRIKE — strikers that arrived at targets empty their magazines.
        # Pass own_bases so the striker can be redirected home after delivery.
        strike_events, parked_killed = resolve_strikes(
            attackers=enemy_aircraft,
            target_locations=friendly_bases + friendly_cities,
            own_bases=enemy_bases,
            tick=tick,
        )
        tick_events.extend(strike_events)
        strike_events_f, parked_killed_f = resolve_strikes(
            attackers=friendly_aircraft,
            target_locations=enemy_bases + enemy_cities,
            own_bases=friendly_bases,
            tick=tick,
        )
        tick_events.extend(strike_events_f)

        # 9. KILL PARKED
        parked_events = kill_parked_aircraft(
            parked_killed + parked_killed_f,
            friendly_aircraft + enemy_aircraft,
            tick,
        )
        tick_events.extend(parked_events)

        # 10. SERVICE
        svc_events_f = service_aircraft(
            bases=friendly_bases,
            aircraft_list=friendly_aircraft,
            tick_minutes=tick_minutes,
            tick=tick,
            params=engagement_params,
        )
        svc_events_e = service_aircraft(
            bases=enemy_bases,
            aircraft_list=enemy_aircraft,
            tick_minutes=tick_minutes,
            tick=tick,
            params=engagement_params,
        )
        tick_events.extend(svc_events_f)
        tick_events.extend(svc_events_e)

        # 11. RECORD
        all_events.extend(tick_events)
        event_log.append(_record(tick, all_ac, all_locs, tick_events))

        # Update dead-tick watchdog
        if any(ev.type in MEANINGFUL_EVENT_TYPES for ev in tick_events):
            last_meaningful_tick = tick

        # 12. CHECK termination
        term = _check_termination(
            friendly_cities, enemy_cities,
            friendly_aircraft, enemy_aircraft,
            tick, max_ticks,
        )
        if term is not None:
            outcome = term
            tick_events.append(Event(
                type=EventType.SIMULATION_ENDED,
                tick=tick,
                payload={"outcome": outcome.value},
            ))
            break

        # Dead-tick early termination: nothing meaningful for threshold ticks,
        # no aircraft airborne, no future scheduled attack actions.
        if (tick - last_meaningful_tick) >= DEAD_TICK_THRESHOLD:
            any_airborne = any(
                a.is_alive and a.state in (
                    AircraftState.AIRBORNE, AircraftState.DAMAGED, AircraftState.ENGAGED,
                )
                for a in friendly_aircraft + enemy_aircraft
            )
            future_actions = any(a.tick > tick for a in attack_plan.actions)
            if not any_airborne and not future_actions:
                outcome = SimulationOutcome.TIMEOUT
                tick_events.append(Event(
                    type=EventType.SIMULATION_ENDED,
                    tick=tick,
                    payload={"outcome": outcome.value, "reason": "quiescent_early_end"},
                ))
                break

    # ==== Compute metrics + result ====
    metrics = _compute_metrics(
        event_log=all_events,
        friendly_aircraft=friendly_aircraft,
        enemy_aircraft=enemy_aircraft,
        friendly_bases=friendly_bases,
        friendly_cities=friendly_cities,
    )
    fitness = compute_fitness(metrics, outcome)

    match_id = MatchResult.compute_id(
        attack_plan.plan_id, defense_playbook.playbook_id, settings.settings_id,
    )
    return MatchResult(
        match_id=match_id,
        settings_id=settings.settings_id,
        attack_plan_id=attack_plan.plan_id,
        pattern_id=attack_plan.pattern_id or "",
        defense_playbook_id=defense_playbook.playbook_id,
        outcome=outcome,
        fitness_score=fitness,
        metrics=metrics,
        event_log=[t.to_dict() for t in event_log],
        created_at=datetime.now(timezone.utc).isoformat(),
        is_live_augmented=(live_commander is not None or live_attacker is not None),
    )


# =======================================================================
# Setup helpers
# =======================================================================

def _compute_deterministic_seed(
    attack_plan_id: str, defense_playbook_id: str, settings_id: str,
) -> int:
    key = f"{attack_plan_id}|{defense_playbook_id}|{settings_id}"
    hashed = hashlib.sha256(key.encode()).digest()
    return int.from_bytes(hashed[:8], "big")


def _build_locations(
    settings: Settings, side: Side,
) -> tuple[list[Location], list[Location]]:
    """Read scenario JSON to construct bases + cities for one side."""
    bases: list[Location] = []
    cities: list[Location] = []
    scenario = settings.scenario
    side_key = side.value

    for b in scenario.get("bases", {}).get(side_key, []):
        pos = b["position"]
        archetype_str = b.get("archetype", "air_base")
        archetype = LocationArchetype(archetype_str)
        fuel = b.get("fuel_storage", 5000)
        bases.append(Location(
            id=b["id"],
            name=b["name"],
            side=side,
            position=Position(pos[0], pos[1]),
            archetype=archetype,
            max_aircraft_capacity=b.get("max_aircraft_capacity", 12),
            fuel_storage=fuel,
            fuel_storage_max=fuel,
            fuel_resupply_rate=b.get("fuel_resupply_rate", 500),
        ))

    for c in scenario.get("cities", {}).get(side_key, []):
        pos = c["position"]
        archetype = (
            LocationArchetype.CAPITAL
            if c.get("is_capital", False)
            else LocationArchetype.MAJOR_CITY
        )
        cities.append(Location(
            id=c["id"],
            name=c["name"],
            side=side,
            position=Position(pos[0], pos[1]),
            archetype=archetype,
            population=c.get("population", 100000),
        ))

    return bases, cities


def _build_aircraft(
    settings: Settings, side: Side, bases: list[Location],
) -> list[Aircraft]:
    """Instantiate aircraft from settings resource allocation."""
    aircraft_list: list[Aircraft] = []
    resources = (
        settings.defender_resources if side == Side.NORTH
        else settings.attacker_resources
    )
    # resources shape: {"base_id": {"combat_plane": N, ...}, ...}
    # Or legacy list form: [{"type":"combat_plane","count":N,"base":"..."}]

    base_map = {b.id: b for b in bases}
    counters: dict[str, int] = {}

    if isinstance(resources, dict):
        for base_id, type_counts in resources.items():
            base = base_map.get(base_id)
            if not base:
                continue
            for ac_type_str, count in type_counts.items():
                ac_type = AircraftType(ac_type_str)
                for _ in range(count):
                    counters[ac_type_str] = counters.get(ac_type_str, 0) + 1
                    ac_id = f"{side.value[0]}-{ac_type_str[:2]}-{counters[ac_type_str]:02d}"
                    ac = create_aircraft(
                        ac_id, ac_type, side,
                        Position(base.position.x_km, base.position.y_km),
                        base_id,
                    )
                    aircraft_list.append(ac)
                    if ac.id not in base.current_aircraft:
                        base.current_aircraft.append(ac.id)
    elif isinstance(resources, list):
        for entry in resources:
            base = base_map.get(entry.get("base", ""))
            if not base:
                continue
            ac_type = AircraftType(entry["type"])
            for _ in range(entry.get("count", 1)):
                counters[entry["type"]] = counters.get(entry["type"], 0) + 1
                ac_id = f"{side.value[0]}-{entry['type'][:2]}-{counters[entry['type']]:02d}"
                ac = create_aircraft(
                    ac_id, ac_type, side,
                    Position(base.position.x_km, base.position.y_km),
                    entry["base"],
                )
                aircraft_list.append(ac)
                if ac.id not in base.current_aircraft:
                    base.current_aircraft.append(ac.id)

    return aircraft_list


def _align_formations(
    attack_plan: AttackPlan,
    attacker_bases: list[Location],
    target_locations: list[Location],
    tick_minutes: float,
) -> AttackPlan:
    """
    B2 — synchronised arrival.

    For each `formation_id` group: compute travel ticks per member based on
    their aircraft type's speed and distance from `from_base` to the action
    target. Determine the formation's arrival tick (the LATEST member's
    intended arrival), then rewrite every member's launch tick so all
    arrive together. Members without a formation_id, or whose travel time
    can't be computed, are passed through unchanged.

    Returns a NEW AttackPlan (frozen actions) to avoid mutating the caller's
    instance unexpectedly.
    """
    from ..entities.aircraft import AIRCRAFT_SPECS, AircraftType
    from ..value_objects.attack_plan import AttackAction

    base_pos: dict[str, Position] = {b.id: b.position for b in attacker_bases}
    loc_pos: dict[str, Position] = {l.id: l.position for l in target_locations}

    def _travel_ticks(action: AttackAction) -> float | None:
        if not action.from_base or action.from_base not in base_pos:
            return None
        # Resolve target position
        if action.target is None:
            return None
        if action.target.id and action.target.id in loc_pos:
            tp = loc_pos[action.target.id]
        elif action.target.x_km is not None and action.target.y_km is not None:
            tp = Position(action.target.x_km, action.target.y_km)
        else:
            return None
        # Resolve speed (km/h) per aircraft type. "all" defaults to bomber
        # speed — slowest realistic striker, conservative arrival estimate.
        try:
            ac_type = AircraftType(action.aircraft_type)
        except ValueError:
            ac_type = AircraftType.BOMBER
        speed_kmh = AIRCRAFT_SPECS[ac_type]["speed_kmh"]
        if speed_kmh <= 0:
            return None
        distance_km = base_pos[action.from_base].distance_to(tp)
        # ticks = (distance / speed_kmh) * 60 / tick_minutes
        return (distance_km / speed_kmh) * 60.0 / max(tick_minutes, 0.001)

    # Bucket actions by formation_id (skip the un-grouped ones).
    groups: dict[str, list[int]] = {}
    for i, a in enumerate(attack_plan.actions):
        if a.formation_id and a.type.value in ("launch", "feint"):
            groups.setdefault(a.formation_id, []).append(i)

    if not groups:
        return attack_plan   # nothing to align — short-circuit

    new_actions = list(attack_plan.actions)
    for fid, idxs in groups.items():
        members = [(i, attack_plan.actions[i]) for i in idxs]
        travels = [(i, _travel_ticks(a)) for i, a in members]
        if any(t is None for _, t in travels):
            # Mixed/unknown — skip this group rather than half-align.
            continue
        # Choose the formation's arrival tick = max of intended arrivals.
        intended = [a.tick + tt for (_, a), (_, tt) in zip(members, travels)]  # type: ignore[operator]
        arrival = max(intended)
        # Rewrite each member's launch tick = arrival - travel; clamp >= 0.
        for (i, a), (_, tt) in zip(members, travels):
            new_tick = max(0, int(round(arrival - (tt or 0.0))))
            new_actions[i] = AttackAction(
                tick=new_tick,
                type=a.type,
                aircraft_type=a.aircraft_type,
                count=a.count,
                from_base=a.from_base,
                target=a.target,
                abort_conditions=a.abort_conditions,
                formation_id=a.formation_id,
                abort_distance_km=a.abort_distance_km,
                condition=a.condition,
            )

    return AttackPlan(
        plan_id=attack_plan.plan_id,
        settings_id=attack_plan.settings_id,
        pattern_id=attack_plan.pattern_id,
        name=attack_plan.name,
        description=attack_plan.description,
        source=attack_plan.source,
        actions=sorted(new_actions, key=lambda x: x.tick),
        tags=list(attack_plan.tags),
        created_at=attack_plan.created_at,
    )


def _parse_engagement_params(settings: Settings) -> EngagementParams:
    ep = settings.engagement_params or {}
    return EngagementParams(
        engagement_range_km=ep.get("engagement_range_km", 95.0),
        wvr_range_km=ep.get("wvr_range_km", 25.0),
        pk_optimal_range=ep.get("pk_optimal_range", 0.45),
        pk_max_range=ep.get("pk_max_range", 0.15),
        pk_wvr=ep.get("pk_wvr", 0.65),
        missiles_per_salvo=ep.get("missiles_per_salvo", 2),
        max_rounds=ep.get("max_rounds", 3),
        max_engagements_per_tick=ep.get("max_engagements_per_tick", 2),
        cm_effectiveness=ep.get("cm_effectiveness", 0.15),
        ecm_effectiveness=ep.get("ecm_effectiveness", 0.20),
        maneuver_effectiveness=ep.get("maneuver_effectiveness", 0.10),
        p_hard_kill=ep.get("p_hard_kill", 0.25),
        p_mission_kill=ep.get("p_mission_kill", 0.35),
        p_damage_rtb=ep.get("p_damage_rtb", 0.30),
        p_light_damage=ep.get("p_light_damage", 0.10),
    )


# =======================================================================
# Command application
# =======================================================================

RECOMMAND_GUARD_TICKS = 3
# Safety margins for the pre-flight viability gate. The numbers come from
# real-world recovery doctrine: fighter/bomber sorties plan for ~20% fuel
# reserve on top of the round-trip; one-way kamikaze drones can run thin
# (10% margin is enough since they don't need to return).
LAUNCH_FUEL_RT_MARGIN = 1.20    # round-trip * margin
LAUNCH_FUEL_OW_MARGIN = 1.10    # one-way * margin (kamikaze)


def _launch_viable(
    ac: Aircraft,
    target_pos: Position | None,
    bases: list[Location],
) -> tuple[bool, str]:
    """
    Pre-flight feasibility check. Returns (ok, reason).

    For DRONE_SWARM (kamikaze): one-way fuel + 10% margin must reach the
    target. For everything else: 2× one-way + 20% margin so the aircraft
    can return to a friendly base after the mission.

    target_pos == None (e.g. patrol with no specific point) is treated
    as viable — those don't have a measurable distance to gate against.
    """
    if target_pos is None:
        return True, ""
    dist = ac.position.distance_to(target_pos)
    if dist <= 0.01:
        return True, ""

    # Round-trip estimate uses nearest friendly base from the TARGET
    # (post-strike recovery point). If no friendly base reachable, fall
    # back to the symmetric estimate (2× outbound).
    own_bases = [b for b in bases if b.side == ac.side and b.is_operational]
    if own_bases:
        nearest_to_target = min(
            own_bases, key=lambda b: b.position.distance_to(target_pos),
        )
        return_leg = target_pos.distance_to(nearest_to_target.position)
    else:
        return_leg = dist

    if ac.type == AircraftType.DRONE_SWARM:
        required = dist * ac.fuel_burn_rate * LAUNCH_FUEL_OW_MARGIN
    else:
        required = (dist + return_leg) * ac.fuel_burn_rate * LAUNCH_FUEL_RT_MARGIN

    if ac.fuel_current < required:
        return (
            False,
            f"insufficient fuel: have={ac.fuel_current:.0f}, "
            f"need={required:.0f} for {dist:.0f}km outbound + "
            f"{return_leg:.0f}km return",
        )
    return True, ""


def _apply_commands(
    commands: list[Command],
    aircraft_list: list[Aircraft],
    bases: list[Location],
    tick: int,
    is_reflex: bool = False,
) -> list[Event]:
    """
    Apply a batch of commands to the world. Returns any safety-gate events
    (e.g. COMMAND_REFUSED) so the caller can fold them into the tick log.
    """
    lookup = {a.id: a for a in aircraft_list}
    base_map = {b.id: b for b in bases}
    events_out: list[Event] = []

    def _refuse(cmd: Command, ac: Aircraft, reason: str) -> None:
        """Emit a COMMAND_REFUSED event with enough context to debug from the replay."""
        events_out.append(Event(
            type=EventType.COMMAND_REFUSED,
            tick=tick,
            payload={
                "aircraft_id": ac.id,
                "aircraft_type": ac.type.value,
                "side": ac.side.value,
                "command_type": cmd.type,
                "is_reflex": is_reflex,
                "reason": reason,
            },
        ))

    for cmd in commands:
        ac = lookup.get(cmd.aircraft_id)
        if ac is None or not ac.is_alive:
            continue

        # Anti-oscillation guard: refuse non-reflex redirects to airborne
        # aircraft within RECOMMAND_GUARD_TICKS of their last commanded tick.
        # Launches from ground and RTB commands always apply.
        if (
            not is_reflex
            and cmd.type in ("patrol", "relocate")
            and ac.state in (AircraftState.AIRBORNE, AircraftState.DAMAGED, AircraftState.ENGAGED)
            and (tick - ac.last_commanded_tick) < RECOMMAND_GUARD_TICKS
        ):
            continue

        if cmd.type == "launch":
            if ac.state != AircraftState.GROUNDED:
                continue
            # Check base launch capacity (damage-based)
            base = base_map.get(ac.assigned_base)
            if base and (not base.is_operational or base.launch_capacity_multiplier <= 0.05):
                _refuse(cmd, ac, "base inoperable or launch capacity ~0")
                continue

            # Pre-flight fuel viability gate. Refuse self-defeating orders
            # (would run out of fuel mid-mission) BEFORE launch so the LLM
            # layer doesn't have to reason about basic feasibility. The
            # in-flight bingo-fuel reflex is still the safety net for any
            # aircraft that does get airborne and runs into surprises.
            ok, reason = _launch_viable(ac, cmd.position, bases)
            if not ok:
                _refuse(cmd, ac, reason)
                continue

            if base and ac.id in base.current_aircraft:
                base.current_aircraft.remove(ac.id)
            ac.state = AircraftState.AIRBORNE
            ac.target_position = cmd.position
            ac.target_id = cmd.target_id

        elif cmd.type == "rtb":
            # Honor the commanded base only if it's actually receiving aircraft;
            # otherwise redirect to the nearest operational base with capacity.
            # This prevents "ghost hover" bugs where an aircraft is ordered home
            # to a full/destroyed base, arrives, fails to land, and loiters at
            # distance≈0 forever.
            preferred = cmd.target_id or ac.assigned_base
            chosen = pick_rtb_base(ac, bases, preferred_base_id=preferred)
            if chosen:
                ac.target_position = chosen.position
                ac.target_id = None
                ac.assigned_base = chosen.id

        elif cmd.type == "patrol":
            if ac.state == AircraftState.GROUNDED:
                base = base_map.get(ac.assigned_base)
                if base and base.is_operational and ac.id in base.current_aircraft:
                    base.current_aircraft.remove(ac.id)
                ac.state = AircraftState.AIRBORNE
            ac.target_position = cmd.position
            ac.target_id = None

        elif cmd.type == "hold":
            ac.target_position = None
            ac.target_id = None

        elif cmd.type == "relocate":
            target_base_id = cmd.target_id
            if not target_base_id:
                _refuse(cmd, ac, "relocate command missing target_id")
                continue
            base = base_map.get(target_base_id)
            if base is None:
                _refuse(cmd, ac, f"unknown base {target_base_id}")
                continue
            if not base.is_operational:
                _refuse(cmd, ac, f"base {target_base_id} not operational")
                continue
            if base.available_capacity <= 0:
                _refuse(cmd, ac, f"base {target_base_id} at capacity")
                continue
            # Also check fuel — relocating to a far base while low on fuel
            # is the same self-defeating order class as a bad launch.
            ok, reason = _launch_viable(ac, base.position, bases)
            if not ok:
                _refuse(cmd, ac, reason)
                continue
            ac.target_position = base.position
            ac.assigned_base = target_base_id

        # Stamp for anti-oscillation guard. RTB and hold don't count — those
        # are safe to re-issue repeatedly (pilot reflex needs that freedom).
        if cmd.type in ("launch", "patrol", "relocate"):
            ac.last_commanded_tick = tick

    return events_out


# =======================================================================
# Recording & termination
# =======================================================================

def _record(
    tick: int,
    aircraft_list: list[Aircraft],
    locations: list[Location],
    events: list[Event],
) -> SimulationTick:
    return SimulationTick(
        tick=tick,
        aircraft_states=[a.to_dict() for a in aircraft_list],
        location_states=[loc.to_dict() for loc in locations],
        events=[e.to_dict() for e in events],
    )


def _check_termination(
    friendly_cities: list[Location],
    enemy_cities: list[Location],
    friendly_aircraft: list[Aircraft],
    enemy_aircraft: list[Aircraft],
    current_tick: int,
    max_ticks: int,
) -> SimulationOutcome | None:
    # Capital loss = game over
    for c in friendly_cities:
        if c.is_capital and c.is_destroyed:
            return SimulationOutcome.LOSS
    for c in enemy_cities:
        if c.is_capital and c.is_destroyed:
            return SimulationOutcome.WIN

    if not any(a.is_alive for a in friendly_aircraft):
        return SimulationOutcome.LOSS
    if not any(a.is_alive for a in enemy_aircraft):
        return SimulationOutcome.WIN

    if current_tick >= max_ticks:
        return SimulationOutcome.TIMEOUT

    return None


# =======================================================================
# Metrics computation
# =======================================================================

def _compute_metrics(
    event_log: list[Event],
    friendly_aircraft: list[Aircraft],
    enemy_aircraft: list[Aircraft],
    friendly_bases: list[Location],
    friendly_cities: list[Location],
) -> SimulationMetrics:
    total_casualties = sum(c.casualties for c in friendly_cities)
    capital_survived = all(
        not c.is_destroyed for c in friendly_cities if c.is_capital
    )
    cities_defended = sum(
        1 for c in friendly_cities if not c.is_destroyed and c.casualty_multiplier < 1.5
    )
    bases_lost = sum(1 for b in friendly_bases if b.is_destroyed)
    bases_remaining = sum(1 for b in friendly_bases if not b.is_destroyed)

    aircraft_lost = sum(1 for a in friendly_aircraft if not a.is_alive)
    aircraft_remaining = sum(1 for a in friendly_aircraft if a.is_alive)
    aircraft_damaged_in_repair = sum(
        1 for a in friendly_aircraft
        if a.state == AircraftState.REPAIRING and a.is_alive
    )

    # Derive from event log
    time_to_first_casualty: int | None = None
    missiles_fired = 0
    missiles_hit = 0
    engagements = 0
    engagements_won = 0
    sorties_flown = 0
    deterred = 0
    weapons_jettisoned = 0
    mission_kills = 0
    parked_destroyed = 0
    strike_attempts_by_enemy = 0
    strikes_delivered_by_enemy = 0

    for ev in event_log:
        p = ev.payload
        if ev.type == EventType.CIVILIAN_CASUALTIES and time_to_first_casualty is None:
            time_to_first_casualty = ev.tick
        if ev.type == EventType.ENGAGEMENT:
            engagements += 1
            missiles_fired += (
                p["missiles_fired"]["attacker"] + p["missiles_fired"]["defender"]
            )
            # "attacker" here is whoever initiated; determine friendly side from payload
            # Winning = enemy outcome is HARD_KILL or MISSION_KILL
            if p["outcomes"]["defender"] in ("hard_kill", "mission_kill"):
                if p["attacker_side"] in ("north",):  # friendly is defender side
                    engagements_won += 1
        if ev.type == EventType.LAUNCH:
            sorties_flown += 1
        if ev.type == EventType.PILOT_REFLEX:
            if p.get("reflex") in ("mission_viability_abort", "deterrence_break_off"):
                if p.get("side") != "north":  # enemy was deterred
                    deterred += 1
                if p.get("action") == "JETTISON_WEAPONS_RTB":
                    weapons_jettisoned += 1
        if ev.type == EventType.WEAPONS_DELIVERED:
            if p.get("attacker_side") != "north":
                strikes_delivered_by_enemy += 1
        if ev.type == EventType.AIRCRAFT_DESTROYED and p.get("cause") == "parked_at_struck_base":
            if p.get("side") == "north":
                parked_destroyed += 1

    # Air denial score: enemy strike sorties that didn't deliver
    strike_attempts_by_enemy = strikes_delivered_by_enemy + deterred
    air_denial_score = (
        deterred / strike_attempts_by_enemy if strike_attempts_by_enemy > 0 else 1.0
    )

    fuel_efficiency = (
        sum(a.fuel_current for a in friendly_aircraft if a.is_alive)
        / max(sum(a.fuel_capacity for a in friendly_aircraft if a.is_alive), 1.0)
    )
    engagement_win_rate = engagements_won / max(engagements, 1)

    return SimulationMetrics(
        total_civilian_casualties=total_casualties,
        time_to_first_casualty=time_to_first_casualty,
        cities_defended=cities_defended,
        capital_survived=capital_survived,
        aircraft_lost=aircraft_lost,
        aircraft_remaining=aircraft_remaining,
        aircraft_damaged_in_repair=aircraft_damaged_in_repair,
        bases_lost=bases_lost,
        bases_remaining=bases_remaining,
        parked_aircraft_destroyed=parked_destroyed,
        total_engagements=engagements,
        engagements_won=engagements_won,
        engagement_win_rate=engagement_win_rate,
        missiles_fired=missiles_fired,
        missiles_hit=missiles_hit,
        enemy_sorties_deterred=deterred,
        enemy_weapons_jettisoned=weapons_jettisoned,
        enemy_mission_kills=mission_kills,
        air_denial_score=air_denial_score,
        sorties_flown=sorties_flown,
        fuel_efficiency=fuel_efficiency,
        response_time_avg=0.0,
        total_ticks=len(event_log),
    )
