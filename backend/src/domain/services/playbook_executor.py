"""
Playbook executor — Layer 3 defender. Reads a DefensePlaybook each tick,
enforces posture invariants, claims threats via the commitment ledger,
fires the highest-priority unclaimed rule per mutex group, and emits
unit-level commands for the simulation to apply.

Decision flow per tick:

  1. REAP COMMITMENTS — expire stale entries (threat gone, aircraft RTB,
     hard timeout). The reap pass re-opens those threats for new claims.
  2. MAINTAIN ZONE OWNERS — posture.zone_owners are kept on station as
     a persistent standing fact, before any reactive rule runs. This is
     the "stay put and defend" layer the brain previously lacked.
  3. FIRE TRIGGERS (priority order, mutex enforced) — for each trigger:
       a. honour cooldown
       b. enumerate matched entities
       c. drop entities already claimed in the ledger
       d. pick the highest-priority fresh entity
       e. cap action.count by per-asset commit budget
       f. enforce per-base aircraft floors (posture.base_floors)
       g. emit commands; CLAIM the threat so other rules can't double-fire
       h. mark the mutex group fired (one rule per group per tick)
  4. STANDING ORDERS (legacy) — kept for back-compat; these fill any
     remaining patrol gap not covered by zone_owners.

Compared to the old edge-trigger reset, the commitment ledger means
"rule X firing on entity E" doesn't reopen entities for every other
rule. Re-fires only happen when (a) E re-emerges or (b) the assigned
aircraft fall out of mission. That eliminates the rule-cascade thrash.

Vocabulary published to the LLM:

CONDITIONS:
  - "enemy_aircraft_detected" — params: type?, within_km_of_asset?, asset_types?
  - "force_ratio_below"       — params: ratio
  - "asset_health_below"      — params: asset_id?, archetype?, health_fraction
  - "airborne_friendly_count_below" — params: count

ACTIONS:
  - "scramble_intercept" — params: count, aircraft_type?, prioritize_types?
  - "commit_reserve"     — params: fraction
  - "assign_cap"         — params: count, aircraft_type, zone
  - "rtb_all_with_damage"
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field

from ..entities.aircraft import Aircraft, AircraftState, AircraftType
from ..entities.location import Location
from ..entities.simulation import SimulationState
from ..value_objects.commitment import Commitment, CommitmentLedger, HARD_TIMEOUT_TICKS
from ..value_objects.defense_playbook import (
    Constraints,
    DefensePlaybook,
    StandingOrder,
    Trigger,
)
from ..value_objects.event import Event, EventType
from ..value_objects.position import Position
from ..value_objects.posture import Posture, ZoneOwner


@dataclass
class Command:
    """A unit-level order produced by the playbook."""
    type: str                         # "launch" | "intercept" | "patrol" | "rtb" | "hold" | "relocate"
    aircraft_id: str
    target_id: str | None = None
    position: Position | None = None
    from_base: str | None = None


_GLOBAL_KEY = "__global__"


@dataclass
class ExecutorState:
    """Persistent per-simulation state for the executor.

    Holds the commitment ledger (which rule claimed which threat with which
    aircraft) plus mutex bookkeeping for the current tick. The old per-rule
    `fired_entities` history is gone — the ledger replaces it.
    """
    trigger_cooldowns: dict[str, int] = field(default_factory=dict)
    fired_triggers_this_tick: set[str] = field(default_factory=set)
    fired_mutex_groups_this_tick: set[str] = field(default_factory=set)
    ledger: CommitmentLedger = field(default_factory=CommitmentLedger)
    # Compact log retained for replay/debug. One row per rule fire.
    fire_log: list[dict] = field(default_factory=list)


def execute_playbook(
    playbook: DefensePlaybook,
    state: SimulationState,
    executor_state: ExecutorState,
    tick: int,
    already_tasked: set[str],
) -> tuple[list[Command], list[Event]]:
    """
    Run the playbook against current state.
    Returns (commands, events) for aircraft not already tasked by reflexes.
    """
    commands: list[Command] = []
    events: list[Event] = []
    executor_state.fired_triggers_this_tick.clear()
    executor_state.fired_mutex_groups_this_tick.clear()

    # Decrement cooldowns
    for name in list(executor_state.trigger_cooldowns.keys()):
        executor_state.trigger_cooldowns[name] -= 1
        if executor_state.trigger_cooldowns[name] <= 0:
            del executor_state.trigger_cooldowns[name]

    # =====================================================================
    # Step 1 — Reap stale commitments.
    # =====================================================================
    live_threat_ids = {t.id for t in state.detected_threats}
    live_aircraft_ids = {
        a.id for a in state.friendly_aircraft
        if a.is_alive and a.state in (
            AircraftState.AIRBORNE, AircraftState.ENGAGED, AircraftState.DAMAGED,
        )
    }
    expired = executor_state.ledger.reap(tick, live_threat_ids, live_aircraft_ids)
    for c in expired:
        events.append(Event(
            type=EventType.PLAYBOOK_TRIGGER_FIRED,    # reused — UI groups them
            tick=tick,
            payload={
                "trigger_name": c.rule_name,
                "commands_issued": 0,
                "triggering_entity_id": c.threat_id,
                "lifecycle": "commitment_expired",
                "rationale": c.rationale,
            },
        ))

    # =====================================================================
    # Step 2 — Maintain posture zone owners.
    # =====================================================================
    posture = playbook.posture
    zone_cmds = _maintain_zone_owners(
        posture, state, already_tasked, playbook.constraints, tick,
    )
    commands.extend(zone_cmds)
    for c in zone_cmds:
        already_tasked.add(c.aircraft_id)
    if zone_cmds:
        events.append(Event(
            type=EventType.STANDING_ORDER_MAINTAINED,
            tick=tick,
            payload={
                "order_name": "posture.zone_owners",
                "commands_issued": len(zone_cmds),
            },
        ))

    # =====================================================================
    # Step 3 — Triggers (priority order, mutex enforced, ledger-aware).
    # =====================================================================
    asset_lookup = {loc.id: loc for loc in state.friendly_locations}

    for trigger in sorted(playbook.triggers, key=lambda t: -t.priority):
        if trigger.name in executor_state.trigger_cooldowns:
            continue
        if (
            trigger.mutex_group
            and trigger.mutex_group in executor_state.fired_mutex_groups_this_tick
        ):
            continue

        matched_entities = _evaluate_condition_entities(trigger.when, state)
        if not matched_entities:
            continue

        # Drop entities already claimed by a live commitment. This is the
        # commitment-ledger semantic that replaces the old edge-trigger
        # reset — only orphaned entities are claimable.
        fresh = [
            eid for eid in matched_entities
            if eid == _GLOBAL_KEY or not executor_state.ledger.is_claimed(eid)
        ]
        if not fresh:
            continue

        triggering_entity_id = fresh[0]

        # Resolve which friendly asset this threat is closing on.
        # Used to budget commitments per asset (posture.commit_budgets).
        target_asset_id = _threat_target_asset(
            triggering_entity_id, state, asset_lookup,
        )
        budget = posture.commit_budgets.get(target_asset_id or "", 99)
        already_committed = executor_state.ledger.assigned_to_asset(target_asset_id or "")
        budget_remaining = max(0, budget - already_committed)
        if budget_remaining <= 0:
            # Budget exhausted for this asset — skip rule; record so the
            # replay shows WHY no scramble fired.
            events.append(Event(
                type=EventType.PLAYBOOK_TRIGGER_FIRED,
                tick=tick,
                payload={
                    "trigger_name": trigger.name,
                    "commands_issued": 0,
                    "triggering_entity_id": triggering_entity_id,
                    "lifecycle": "budget_exhausted",
                    "asset": target_asset_id,
                    "budget": budget,
                },
            ))
            continue

        trigger_commands, trigger_events = _execute_action(
            trigger.action, trigger.name, state, already_tasked,
            playbook.constraints, posture,
            triggering_entity_id=triggering_entity_id,
            budget_remaining=budget_remaining,
        )

        if not trigger_commands:
            # Nothing to do — possibly base floors fully depleted the pool.
            events.append(Event(
                type=EventType.PLAYBOOK_TRIGGER_FIRED,
                tick=tick,
                payload={
                    "trigger_name": trigger.name,
                    "commands_issued": 0,
                    "triggering_entity_id": triggering_entity_id,
                    "lifecycle": "no_aircraft_available",
                },
            ))
            continue

        commands.extend(trigger_commands)
        for c in trigger_commands:
            already_tasked.add(c.aircraft_id)

        # Claim the threat. Even GLOBAL claims are recorded so cooldown +
        # budget bookkeeping stays consistent.
        if triggering_entity_id != _GLOBAL_KEY:
            executor_state.ledger.claim(Commitment(
                threat_id=triggering_entity_id,
                rule_name=trigger.name,
                aircraft_ids=[c.aircraft_id for c in trigger_commands],
                target_asset_id=target_asset_id,
                created_tick=tick,
                expires_tick=tick + HARD_TIMEOUT_TICKS,
                rationale=(
                    f"rule '{trigger.name}' (pri={trigger.priority}) "
                    f"committed {len(trigger_commands)} aircraft to "
                    f"{triggering_entity_id} defending {target_asset_id or 'unspecified'}"
                ),
            ))

        events.append(Event(
            type=EventType.PLAYBOOK_TRIGGER_FIRED,
            tick=tick,
            payload={
                "trigger_name": trigger.name,
                "commands_issued": len(trigger_commands),
                "triggering_entity_id": triggering_entity_id,
                "target_asset_id": target_asset_id,
                "mutex_group": trigger.mutex_group,
            },
        ))
        events.extend(trigger_events)

        executor_state.fired_triggers_this_tick.add(trigger.name)
        if trigger.mutex_group:
            executor_state.fired_mutex_groups_this_tick.add(trigger.mutex_group)
        executor_state.fire_log.append({
            "tick": tick,
            "trigger": trigger.name,
            "entity": triggering_entity_id,
            "asset": target_asset_id,
            "commands": len(trigger_commands),
        })
        if trigger.cooldown_ticks > 0:
            executor_state.trigger_cooldowns[trigger.name] = trigger.cooldown_ticks

    # =====================================================================
    # Step 4 — Legacy standing orders (fill remaining gaps).
    # =====================================================================
    for order in sorted(playbook.standing_orders, key=lambda o: -o.priority):
        order_commands = _maintain_standing_order(
            order, state, already_tasked, playbook.constraints, posture,
        )
        commands.extend(order_commands)
        for c in order_commands:
            already_tasked.add(c.aircraft_id)
        if order_commands:
            events.append(Event(
                type=EventType.STANDING_ORDER_MAINTAINED,
                tick=tick,
                payload={
                    "order_name": order.name,
                    "commands_issued": len(order_commands),
                },
            ))

    return commands, events


# =======================================================================
# CONDITION HANDLERS
# =======================================================================

def _evaluate_condition(condition: dict, state: SimulationState) -> bool:
    """Boolean version, kept for callers that don't need entity granularity."""
    return bool(_evaluate_condition_entities(condition, state))


def _evaluate_condition_entities(
    condition: dict, state: SimulationState,
) -> list[str]:
    """
    Return the list of entity IDs (or [_GLOBAL_KEY] for global conditions)
    that currently satisfy the condition. Empty list means not matched.

    For entity conditions (e.g. enemy_aircraft_detected), the order matters:
    the first ID is the one the trigger will fire against this tick.
    """
    cond_type = condition.get("condition", "")

    if cond_type == "enemy_aircraft_detected":
        return _enemy_detected_ids(condition, state)
    if cond_type == "force_ratio_below":
        return [_GLOBAL_KEY] if _check_force_ratio(condition, state) else []
    if cond_type == "asset_health_below":
        return _asset_health_ids(condition, state)
    if cond_type == "airborne_friendly_count_below":
        return [_GLOBAL_KEY] if _check_airborne_count(condition, state) else []
    return []


def _enemy_detected_ids(cond: dict, state: SimulationState) -> list[str]:
    """Return the enemy aircraft IDs that match the filter, closest-first."""
    filt = cond.get("filter", {})
    enemy_type = filt.get("type")
    within_km = filt.get("within_km_of_asset")
    asset_types = filt.get("asset_types", [])
    target_locations = (
        _assets_by_type(state.friendly_locations, asset_types) if within_km else []
    )

    matched: list[tuple[str, float]] = []
    for threat in state.detected_threats:
        if enemy_type and threat.type.value != enemy_type:
            continue
        if within_km:
            min_d = float("inf")
            for loc in target_locations:
                d = loc.position.distance_to(threat.position)
                if d < min_d:
                    min_d = d
            if min_d > within_km:
                continue
            matched.append((threat.id, min_d))
        else:
            matched.append((threat.id, 0.0))

    matched.sort(key=lambda t: t[1])
    return [t[0] for t in matched]


def _asset_health_ids(cond: dict, state: SimulationState) -> list[str]:
    """Return the friendly asset IDs whose health is below the threshold."""
    asset_id = cond.get("asset_id")
    archetype = cond.get("archetype")

    candidates = state.friendly_locations
    if asset_id:
        candidates = [loc for loc in candidates if loc.id == asset_id]
    if archetype:
        candidates = [loc for loc in candidates if loc.archetype.value == archetype]

    matched: list[str] = []
    for loc in candidates:
        if loc.is_destroyed or loc.casualty_multiplier > 1.5:
            matched.append(loc.id)
    return matched


def _check_force_ratio(cond: dict, state: SimulationState) -> bool:
    threshold = cond.get("ratio", 1.0)
    friendly = len([a for a in state.friendly_aircraft if a.is_alive and a.is_airborne])
    enemy = len([a for a in state.enemy_aircraft if a.is_alive and a.is_airborne])
    if enemy == 0:
        return False
    return (friendly / enemy) < threshold


def _check_airborne_count(cond: dict, state: SimulationState) -> bool:
    threshold = cond.get("count", 2)
    airborne = sum(1 for a in state.friendly_aircraft if a.is_alive and a.is_airborne)
    return airborne < threshold


def _assets_by_type(locations: list[Location], asset_types: list[str]) -> list[Location]:
    if not asset_types:
        return locations
    return [loc for loc in locations if loc.archetype.value in asset_types]


def _threat_target_asset(
    threat_id: str,
    state: SimulationState,
    asset_lookup: dict[str, Location],
) -> str | None:
    """
    Heuristic: a threat's "target asset" is the closest friendly location
    (capital > city > base) it is closing on. Used to bucket commitments
    by what they're defending so the per-asset commit_budget enforcer has
    something to count against.

    Returns None if the threat id is unknown or no friendly asset exists.
    """
    threat = next((t for t in state.detected_threats if t.id == threat_id), None)
    if threat is None:
        return None
    best: tuple[float, str] | None = None
    for loc in state.friendly_locations:
        if loc.is_destroyed:
            continue
        d = loc.position.distance_to(threat.position)
        if best is None or d < best[0]:
            best = (d, loc.id)
    return best[1] if best else None


# =======================================================================
# POSTURE — ZONE OWNER MAINTENANCE
# =======================================================================

def _maintain_zone_owners(
    posture: Posture,
    state: SimulationState,
    already_tasked: set[str],
    constraints: Constraints,
    tick: int,
) -> list[Command]:
    """
    Keep `count` aircraft on station around each owned asset, sourced
    from the named base. This is the persistent "stay and defend"
    behaviour the previous architecture lacked — independent of any
    rule firing.
    """
    if not posture.zone_owners:
        return []

    asset_by_id = {loc.id: loc for loc in state.friendly_locations}
    cmds: list[Command] = []

    for owner in sorted(posture.zone_owners, key=lambda z: -z.priority):
        asset = asset_by_id.get(owner.asset_id)
        if asset is None or asset.is_destroyed:
            continue
        zone_center = asset.position

        on_station = [
            a for a in state.friendly_aircraft
            if a.is_alive and a.is_airborne
            and a.position.distance_to(zone_center) < owner.radius_km
            and (owner.aircraft_type == "any" or a.type.value == owner.aircraft_type)
        ]
        gap = owner.count - len(on_station)
        if gap <= 0:
            continue

        ready = _grounded_at_base(
            state, owner.base_id, owner.aircraft_type, constraints,
            posture=posture, already_tasked=already_tasked,
        )
        ready.sort(key=lambda a: a.position.distance_to(zone_center))

        for ac in ready[:gap]:
            cmds.append(Command(
                type="launch",
                aircraft_id=ac.id,
                position=zone_center,
                from_base=ac.assigned_base,
            ))

    return cmds


# =======================================================================
# ACTION HANDLERS
# =======================================================================

def _execute_action(
    action: dict,
    trigger_name: str,
    state: SimulationState,
    already_tasked: set[str],
    constraints: Constraints,
    posture: Posture,
    triggering_entity_id: str | None = None,
    budget_remaining: int = 99,
) -> tuple[list[Command], list[Event]]:
    atype = action.get("type", "")

    if atype == "scramble_intercept":
        return _action_scramble_intercept(
            action, state, already_tasked, constraints, posture,
            triggering_entity_id=triggering_entity_id,
            budget_remaining=budget_remaining,
        ), []
    if atype == "commit_reserve":
        return _action_commit_reserve(
            action, state, already_tasked, constraints, posture,
            budget_remaining=budget_remaining,
        ), []
    if atype == "assign_cap":
        return _action_assign_cap(
            action, state, already_tasked, constraints, posture,
            budget_remaining=budget_remaining,
        ), []
    if atype == "rtb_all_with_damage":
        return _action_rtb_damaged(action, state, already_tasked), []
    return [], []


def _action_scramble_intercept(
    action: dict,
    state: SimulationState,
    already_tasked: set[str],
    constraints: Constraints,
    posture: Posture,
    triggering_entity_id: str | None = None,
    budget_remaining: int = 99,
) -> list[Command]:
    requested = int(action.get("count", 1))
    count = max(0, min(requested, budget_remaining))
    if count <= 0:
        return []

    aircraft_type = action.get("aircraft_type", "combat_plane")
    prioritize_types: list[str] = action.get("prioritize_types", [])
    commands: list[Command] = []

    ready = _grounded_filtered(
        state, aircraft_type, constraints, posture, already_tasked,
    )
    airborne_free = [
        a for a in state.friendly_aircraft
        if a.state == AircraftState.AIRBORNE
        and a.id not in already_tasked
        and a.is_alive
        and a.ammo_current > 0
        and (aircraft_type == "any" or a.type.value == aircraft_type)
    ]

    threats = list(state.detected_threats)
    if not threats:
        return []

    if triggering_entity_id and triggering_entity_id != _GLOBAL_KEY:
        threats.sort(key=lambda t: 0 if t.id == triggering_entity_id else 1)

    def _asset_proximity(t):
        min_d = float("inf")
        for loc in state.friendly_locations:
            if loc.is_destroyed:
                continue
            d = loc.position.distance_to(t.position)
            if d < min_d:
                min_d = d
        return min_d

    def _type_priority(t):
        if not prioritize_types:
            return 0
        try:
            return -(len(prioritize_types) - prioritize_types.index(t.type.value))
        except ValueError:
            return 1

    threats.sort(key=lambda t: (_type_priority(t), _asset_proximity(t)))

    assigned_here: set[str] = set()
    for threat in threats[:count]:
        candidates = [a for a in ready if a.id not in assigned_here] + \
                     [a for a in airborne_free if a.id not in assigned_here]
        if not candidates:
            break
        nearest = min(candidates, key=lambda a: a.position.distance_to(threat.position))
        assigned_here.add(nearest.id)
        commands.append(Command(
            type="launch" if nearest.state == AircraftState.GROUNDED else "patrol",
            aircraft_id=nearest.id,
            target_id=threat.id,
            position=threat.position,
            from_base=nearest.assigned_base,
        ))

    return commands


def _action_commit_reserve(
    action: dict,
    state: SimulationState,
    already_tasked: set[str],
    constraints: Constraints,
    posture: Posture,
    budget_remaining: int = 99,
) -> list[Command]:
    fraction = float(action.get("fraction", 0.5))
    commands: list[Command] = []

    ready = _grounded_filtered(
        state, "any", constraints, posture, already_tasked,
    )
    n = min(int(len(ready) * fraction), budget_remaining)
    threats = list(state.detected_threats)

    for i in range(min(n, len(ready))):
        ac = ready[i]
        if threats:
            threat = threats[i % len(threats)]
            commands.append(Command(
                type="launch",
                aircraft_id=ac.id,
                target_id=threat.id,
                position=threat.position,
                from_base=ac.assigned_base,
            ))
        else:
            capitals = [c for c in state.friendly_cities if c.is_capital]
            patrol_pos = capitals[0].position if capitals else (
                state.friendly_bases[0].position if state.friendly_bases else None
            )
            if patrol_pos:
                commands.append(Command(
                    type="patrol",
                    aircraft_id=ac.id,
                    position=patrol_pos,
                    from_base=ac.assigned_base,
                ))

    return commands


def _action_assign_cap(
    action: dict,
    state: SimulationState,
    already_tasked: set[str],
    constraints: Constraints,
    posture: Posture,
    budget_remaining: int = 99,
) -> list[Command]:
    requested = int(action.get("count", 2))
    count = max(0, min(requested, budget_remaining))
    if count <= 0:
        return []

    aircraft_type = action.get("aircraft_type", "combat_plane")
    zone = action.get("zone", {})

    patrol_pos = _resolve_zone_center(zone, state)
    if patrol_pos is None:
        return []

    candidates = [
        a for a in state.friendly_aircraft
        if a.is_alive
        and a.id not in already_tasked
        and (aircraft_type == "any" or a.type.value == aircraft_type)
        and a.state in (AircraftState.GROUNDED, AircraftState.AIRBORNE)
    ]
    candidates = _strip_floor_violations(candidates, state, posture)
    candidates.sort(key=lambda a: a.position.distance_to(patrol_pos))
    chosen = candidates[:count]

    return [
        Command(
            type="patrol" if a.state == AircraftState.AIRBORNE else "launch",
            aircraft_id=a.id,
            position=patrol_pos,
            from_base=a.assigned_base,
        )
        for a in chosen
    ]


def _action_rtb_damaged(
    action: dict,
    state: SimulationState,
    already_tasked: set[str],
) -> list[Command]:
    # Pilot reflexes already handle this; no-op kept as valid vocabulary.
    return []


# =======================================================================
# READY-POOL HELPERS (apply posture.base_floors)
# =======================================================================

def _grounded_filtered(
    state: SimulationState,
    aircraft_type: str,
    constraints: Constraints,
    posture: Posture,
    already_tasked: set[str],
) -> list[Aircraft]:
    """
    Build the launchable pool, then apply posture.base_floors per base —
    no rule may pull aircraft from base X if doing so would drop X's
    grounded count below floor[X].
    """
    candidates = [
        a for a in state.friendly_aircraft
        if a.state == AircraftState.GROUNDED
        and a.id not in already_tasked
        and a.is_alive
        and a.fuel_fraction >= constraints.min_fuel_to_launch_fraction
        and (aircraft_type == "any" or a.type.value == aircraft_type)
    ]
    return _strip_floor_violations(candidates, state, posture)


def _strip_floor_violations(
    candidates: list[Aircraft],
    state: SimulationState,
    posture: Posture,
) -> list[Aircraft]:
    """
    Walk per-base buckets. For each base with a floor F: the bucket may
    contribute at most (currently_grounded - F) aircraft. Excess (lowest
    fuel first) is dropped.
    """
    if not posture.base_floors:
        return candidates

    grounded_by_base: dict[str, int] = defaultdict(int)
    for a in state.friendly_aircraft:
        if a.is_alive and a.state == AircraftState.GROUNDED:
            grounded_by_base[a.assigned_base] += 1

    bucketed: dict[str, list[Aircraft]] = defaultdict(list)
    for a in candidates:
        bucketed[a.assigned_base].append(a)

    out: list[Aircraft] = []
    for base_id, bucket in bucketed.items():
        floor = posture.base_floors.get(base_id, 0)
        spendable = max(0, grounded_by_base[base_id] - floor)
        bucket.sort(key=lambda a: -a.fuel_fraction)   # send freshest first
        out.extend(bucket[:spendable])
    return out


def _grounded_at_base(
    state: SimulationState,
    base_id: str,
    aircraft_type: str,
    constraints: Constraints,
    posture: Posture,
    already_tasked: set[str],
) -> list[Aircraft]:
    """Variant for zone-owner maintenance: only pulls from a specific base."""
    candidates = [
        a for a in state.friendly_aircraft
        if a.assigned_base == base_id
        and a.state == AircraftState.GROUNDED
        and a.id not in already_tasked
        and a.is_alive
        and a.fuel_fraction >= constraints.min_fuel_to_launch_fraction
        and (aircraft_type == "any" or a.type.value == aircraft_type)
    ]
    return _strip_floor_violations(candidates, state, posture)


# =======================================================================
# STANDING ORDER MAINTENANCE (legacy, kept for back-compat)
# =======================================================================

def _maintain_standing_order(
    order: StandingOrder,
    state: SimulationState,
    already_tasked: set[str],
    constraints: Constraints,
    posture: Posture,
) -> list[Command]:
    """Keep `count` aircraft of `aircraft_type` active in `zone`."""
    if order.type not in ("patrol", "ready_alert"):
        return []

    zone_center = _resolve_zone_center(order.zone, state)
    if zone_center is None:
        return []

    ZONE_RADIUS = order.zone.get("radius_km", 120) if order.zone.get("type") == "circle" else 100
    on_station = [
        a for a in state.friendly_aircraft
        if a.is_airborne and a.is_alive
        and a.position.distance_to(zone_center) < ZONE_RADIUS
        and (order.aircraft_type == "any" or a.type.value == order.aircraft_type)
    ]
    gap = order.count - len(on_station)
    if gap <= 0:
        return []

    ready = [
        a for a in state.friendly_aircraft
        if a.state == AircraftState.GROUNDED
        and a.id not in already_tasked
        and a.is_alive
        and a.fuel_fraction >= constraints.min_fuel_to_launch_fraction
        and (order.aircraft_type == "any" or a.type.value == order.aircraft_type)
        and (order.base is None or a.assigned_base == order.base)
    ]
    ready = _strip_floor_violations(ready, state, posture)
    ready.sort(key=lambda a: a.position.distance_to(zone_center))

    return [
        Command(
            type="launch",
            aircraft_id=a.id,
            position=zone_center,
            from_base=a.assigned_base,
        )
        for a in ready[:gap]
    ]


# =======================================================================
# ZONE RESOLUTION (free-form JSON with type discriminator)
# =======================================================================

def _resolve_zone_center(zone: dict, state: SimulationState) -> Position | None:
    if not zone:
        return None
    ztype = zone.get("type", "")

    if ztype == "circle":
        center = zone.get("center")
        if isinstance(center, str):
            loc = _find_location_by_id(center, state)
            return loc.position if loc else None
        if isinstance(center, list) and len(center) >= 2:
            return Position(center[0], center[1])
        center_xy = zone.get("center_xy")
        if isinstance(center_xy, list) and len(center_xy) >= 2:
            return Position(center_xy[0], center_xy[1])

    if ztype == "point":
        pos = zone.get("position")
        if isinstance(pos, list) and len(pos) >= 2:
            return Position(pos[0], pos[1])

    if ztype == "line":
        frm = zone.get("from", [])
        to = zone.get("to", [])
        if len(frm) >= 2 and len(to) >= 2:
            return Position((frm[0] + to[0]) / 2, (frm[1] + to[1]) / 2)

    if ztype == "base_defense":
        base_id = zone.get("base", "")
        loc = _find_location_by_id(base_id, state)
        return loc.position if loc else None

    return None


def _find_location_by_id(asset_id: str, state: SimulationState) -> Location | None:
    for loc in state.friendly_locations + state.enemy_locations:
        if loc.id == asset_id:
            return loc
    return None
