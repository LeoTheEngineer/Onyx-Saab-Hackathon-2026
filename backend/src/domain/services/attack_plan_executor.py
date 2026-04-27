"""
Attack plan executor — Layer 3 attacker. Reads an AttackPlan (timeline of
actions) and emits Commands for the current tick.

Attackers control tempo, so their plan is mostly scheduled. Abort conditions
per action modulate Layer 2 pilot reflexes.
"""

from __future__ import annotations

from ..entities.aircraft import Aircraft, AircraftState, AircraftType
from ..entities.location import Location
from ..entities.simulation import SimulationState
from ..value_objects.attack_plan import (
    AttackAction,
    AttackActionType,
    AttackPlan,
    AttackTarget,
)
from ..value_objects.event import Event, EventType
from ..value_objects.position import Position
from .playbook_executor import Command


def execute_attack_plan(
    plan: AttackPlan,
    state: SimulationState,
    tick: int,
    already_tasked: set[str],
) -> tuple[list[Command], list[Event]]:
    """Execute any actions scheduled for this tick."""
    commands: list[Command] = []
    events: list[Event] = []

    tick_actions = [a for a in plan.actions if a.tick == tick]
    if not tick_actions:
        return commands, events

    for action in tick_actions:
        # B4 — conditional gate. If a condition is set and currently fails,
        # the action is skipped this tick (it doesn't get rescheduled —
        # consistent with the rest of the timeline model).
        if action.condition and not _evaluate_action_condition(
            action.condition, state, tick,
        ):
            continue

        target_pos = _resolve_target_position(action.target, state)
        candidates = _select_candidates(action, state, already_tasked)

        count = action.count if action.count > 0 else len(candidates)
        selected = candidates[:count]

        for ac in selected:
            # Apply per-action abort threshold override to aircraft
            ac.abort_threshold_override = action.abort_conditions.p_success_threshold

            # B3 — feint flag. Set the per-aircraft abort distance so the
            # FEINT_ABORT pilot reflex picks up and self-RTBs near the
            # target. We always launch (FEINT acts like LAUNCH at issue
            # time); the reflex layer takes care of the abort.
            if action.type == AttackActionType.FEINT:
                ac.feint_abort_distance_km = (
                    action.abort_distance_km if action.abort_distance_km is not None
                    else 250.0   # sensible default — well outside engagement range
                )
            else:
                ac.feint_abort_distance_km = None

            if action.type in (AttackActionType.LAUNCH, AttackActionType.FEINT):
                commands.append(Command(
                    type="launch",
                    aircraft_id=ac.id,
                    position=target_pos,
                    from_base=ac.assigned_base,
                ))
            elif action.type == AttackActionType.PATROL:
                commands.append(Command(
                    type="patrol",
                    aircraft_id=ac.id,
                    position=target_pos,
                    from_base=ac.assigned_base,
                ))
            elif action.type == AttackActionType.RTB:
                commands.append(Command(
                    type="rtb",
                    aircraft_id=ac.id,
                    target_id=_resolve_rtb_base(action.target, ac, state),
                ))
            elif action.type == AttackActionType.INTERCEPT_ZONE:
                commands.append(Command(
                    type="patrol",
                    aircraft_id=ac.id,
                    position=target_pos,
                ))
            elif action.type == AttackActionType.REGROUP:
                commands.append(Command(
                    type="rtb",
                    aircraft_id=ac.id,
                    target_id=ac.assigned_base,
                ))
            elif action.type == AttackActionType.HOLD:
                commands.append(Command(
                    type="hold",
                    aircraft_id=ac.id,
                ))

            already_tasked.add(ac.id)

        events.append(Event(
            type=EventType.PLAYBOOK_TRIGGER_FIRED,  # attacker-side scheduled action
            tick=tick,
            payload={
                "source": "attack_plan",
                "action_type": action.type.value,
                "aircraft_type": action.aircraft_type,
                "count": len(selected),
                "from_base": action.from_base,
                "target": action.target.id if action.target else None,
                **({"formation_id": action.formation_id} if action.formation_id else {}),
                **(
                    {"abort_distance_km": action.abort_distance_km}
                    if action.abort_distance_km is not None
                    else {}
                ),
            },
        ))

    return commands, events


# =======================================================================
# B4 — condition evaluation
# =======================================================================

def _evaluate_action_condition(
    cond: dict, state: SimulationState, tick: int,
) -> bool:
    """
    Evaluate a B4 conditional gate. Conditions are AND-joined: every key
    must pass. Unknown keys are ignored (treated as no constraint), so
    forward-compat extensions don't blow up old engines.

    From the attacker's POV (this is run inside `execute_attack_plan` whose
    `state` is already attacker-POV), `state.friendly_aircraft` are the
    attacker's aircraft and `state.enemy_aircraft` are the defenders.
    """
    # Tick gate
    after = cond.get("tick_after")
    if isinstance(after, (int, float)) and tick < int(after):
        return False

    # Defender airborne count thresholds — `committed` ≈ airborne defenders.
    enemy_airborne = sum(
        1 for a in state.enemy_aircraft if a.is_alive and a.is_airborne
    )
    above = cond.get("defender_aircraft_committed_above")
    if isinstance(above, (int, float)) and enemy_airborne <= int(above):
        return False
    below = cond.get("defender_aircraft_committed_below")
    if isinstance(below, (int, float)) and enemy_airborne >= int(below):
        return False

    # Own (attacker) alive thresholds
    own_alive = sum(1 for a in state.friendly_aircraft if a.is_alive)
    own_above = cond.get("own_aircraft_alive_above")
    if isinstance(own_above, (int, float)) and own_alive <= int(own_above):
        return False
    own_below = cond.get("own_aircraft_alive_below")
    if isinstance(own_below, (int, float)) and own_alive >= int(own_below):
        return False

    # Target health gate (defender side asset). 1.0 = full health.
    target_health_below = cond.get("target_health_below")
    target_id = cond.get("target_id")
    if isinstance(target_health_below, (int, float)) and target_id:
        for loc in state.enemy_locations:
            if loc.id == target_id:
                health = 0.0 if loc.is_destroyed else (
                    1.0 / max(1.0, loc.casualty_multiplier)
                )
                if health >= float(target_health_below):
                    return False
                break

    return True


def _select_candidates(
    action: AttackAction, state: SimulationState, already_tasked: set[str],
) -> list[Aircraft]:
    """Pick aircraft matching action filters (type, base, state requirement)."""
    candidates: list[Aircraft] = []
    for ac in state.friendly_aircraft:   # NB: from attacker's perspective "friendly"
        if ac.id in already_tasked or not ac.is_alive:
            continue
        if action.aircraft_type != "all" and ac.type.value != action.aircraft_type:
            continue
        if action.from_base and ac.assigned_base != action.from_base:
            continue

        if action.type == AttackActionType.LAUNCH:
            if ac.state != AircraftState.GROUNDED:
                continue
        else:
            if ac.state not in (AircraftState.GROUNDED, AircraftState.AIRBORNE, AircraftState.DAMAGED):
                continue

        candidates.append(ac)
    return candidates


def _resolve_target_position(
    target: AttackTarget | None, state: SimulationState,
) -> Position | None:
    if target is None:
        return None
    if target.x_km is not None and target.y_km is not None:
        return Position(target.x_km, target.y_km)

    if target.id:
        # Look across all locations on the defending side
        for loc in state.enemy_locations + state.friendly_locations:
            if loc.id == target.id:
                return loc.position
    return None


def _resolve_rtb_base(
    target: AttackTarget | None, aircraft: Aircraft, state: SimulationState,
) -> str | None:
    # Pick the most preferred candidate, then let pick_rtb_base verify capacity
    # and redirect to a nearby alternative if the preferred base is full or
    # destroyed. This prevents commanding an RTB to a base that cannot land
    # the aircraft.
    from .movement import pick_rtb_base

    preferred: str | None
    if target and target.type == "nearest_base":
        preferred = None  # let the helper pick by distance
    elif target and target.id:
        preferred = target.id
    else:
        preferred = aircraft.assigned_base

    chosen = pick_rtb_base(
        aircraft,
        state.friendly_bases,
        preferred_base_id=preferred,
    )
    return chosen.id if chosen else (preferred or aircraft.assigned_base)
