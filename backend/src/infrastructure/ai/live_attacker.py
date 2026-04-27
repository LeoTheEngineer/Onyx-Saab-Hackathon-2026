"""
Live Attacker — episodic LLM-driven attacker for Live Arena matches.

Mirror of `LiveCommander` (defender side). Same gating model:
  - Invoked once per tick by the sim engine via a sync adapter.
  - Drains its action_queue first; then either skips (interval not elapsed
    AND no significant event) or calls the LLM.
  - LLM emits an action queue: launches/feints scheduled across the next
    few dozen ticks. Emitted commands run deterministically tick-by-tick.

Differs from LiveCommander on three points:
  - No "temp triggers" — attacker is purely scheduled, not reactive.
  - Significant events from the attacker's POV: their OWN losses, weapons
    delivered (success), defender mobilising en-masse, capital health
    crossings.
  - Uses LIVE_ATTACKER_SYSTEM (already shipped in prompts.py).
"""

from __future__ import annotations

import asyncio
import json
import os
from dataclasses import dataclass, field
from typing import Callable

from src.domain.entities.simulation import SimulationState
from src.domain.ports.llm_agent import LLMAgentPort, LLMMessage
from src.domain.services.playbook_executor import Command
from src.domain.value_objects.event import Event, EventType
from src.domain.value_objects.position import Position
from src.domain.value_objects.settings import Settings

from .prompts import LIVE_ATTACKER_SYSTEM


DEFAULT_DECIDE_INTERVAL_TICKS = int(
    os.environ.get("LIVE_ATTACKER_INTERVAL_TICKS", "50")
)

# Significant events from the attacker's perspective — anything that
# changes the cost/benefit of the next push.
_SIGNIFICANT_EVENT_TYPES = {
    EventType.AIRCRAFT_DESTROYED,        # any aircraft died — re-evaluate
    EventType.WEAPONS_DELIVERED,         # confirmed strike, may shift target
    EventType.LAUNCH_DISABLED,           # base damage on either side
    EventType.LOCATION_DESTROYED,        # city/base fell
}


@dataclass
class QueuedAttackerCommand:
    execute_at_tick: int
    raw: dict
    queued_at_tick: int
    source_call_id: int = 0


@dataclass
class LiveAttackerState:
    settings: Settings
    decide_interval_ticks: int = DEFAULT_DECIDE_INTERVAL_TICKS
    last_llm_call_tick: int = -10**6
    total_llm_calls: int = 0
    tick_count: int = 0
    last_tick_state: dict | None = None
    action_queue: list[QueuedAttackerCommand] = field(default_factory=list)
    conversation: list[LLMMessage] = field(default_factory=list)
    total_input_tokens: int = 0
    total_output_tokens: int = 0
    total_cached_tokens: int = 0
    total_cost_usd: float = 0.0
    commands_issued: list[dict] = field(default_factory=list)


class LiveAttacker:
    def __init__(self, agent: LLMAgentPort) -> None:
        self._agent = agent

    def initialize(
        self,
        settings: Settings,
        decide_interval_ticks: int | None = None,
    ) -> LiveAttackerState:
        return LiveAttackerState(
            settings=settings,
            decide_interval_ticks=(
                decide_interval_ticks or DEFAULT_DECIDE_INTERVAL_TICKS
            ),
        )

    async def decide(
        self,
        state: LiveAttackerState,
        sim_state: SimulationState,
        tick_events: list[Event] | None = None,
    ) -> tuple[list[Command], dict]:
        """
        Note: for the attacker, sim_state is constructed from the attacker's
        side perspective by the caller — i.e. attacker aircraft live in
        `sim_state.friendly_aircraft`. The caller (sim adapter) is
        responsible for that POV swap.
        """
        state.tick_count += 1

        snapshot = _snapshot(sim_state)
        delta = _compute_delta(state.last_tick_state, snapshot)
        state.last_tick_state = snapshot

        dequeued = _drain_queue_for_tick(state, sim_state)

        sig = any(
            ev.type in _SIGNIFICANT_EVENT_TYPES for ev in (tick_events or [])
        )
        first = state.total_llm_calls == 0
        due = (sim_state.tick - state.last_llm_call_tick) >= state.decide_interval_ticks
        if not (first or due or sig):
            return dequeued, {"action": "skipped", "tick": sim_state.tick}

        call_id = state.total_llm_calls + 1

        # Compact roster summary — attacker view of own resources.
        friendly_summary = {
            t: sum(
                1 for a in sim_state.friendly_aircraft
                if a.is_alive and a.type.value == t
            )
            for t in ("bomber", "combat_plane", "uav", "drone_swarm")
        }
        ground = sum(
            1 for a in sim_state.friendly_aircraft
            if a.is_alive and a.state.value == "grounded"
        )

        user_content = json.dumps({
            "tick": sim_state.tick,
            "reason": "significant_event" if sig else ("first_tick" if first else "interval"),
            "delta": delta,
            "own_alive_by_type": friendly_summary,
            "own_grounded": ground,
            "detected_defender_count": len(sim_state.detected_threats),
            "queue_pending": [
                {"execute_at_tick": q.execute_at_tick, "type": q.raw.get("type")}
                for q in state.action_queue
            ],
        })
        state.conversation.append(LLMMessage(role="user", content=user_content))

        system = _build_system_prompt(state.settings)

        try:
            parsed, resp = await self._agent.call_json(
                system_prompt=system,
                messages=state.conversation,
                max_tokens=600,
                temperature=0.6,
                use_cache=True,
            )
        except Exception as e:
            parsed = {"action": "continue", "error": str(e)}
            state.conversation.append(
                LLMMessage(role="assistant", content=json.dumps(parsed))
            )
            return dequeued, parsed

        state.total_llm_calls += 1
        state.last_llm_call_tick = sim_state.tick
        state.total_input_tokens += resp.input_tokens
        state.total_output_tokens += resp.output_tokens
        state.total_cached_tokens += resp.cached_tokens
        state.total_cost_usd += resp.cost_usd
        state.conversation.append(LLMMessage(role="assistant", content=resp.content))

        immediate = _translate(parsed, sim_state, state, call_id)
        if parsed.get("action") not in ("continue", "skipped"):
            state.commands_issued.append({
                "tick": sim_state.tick,
                "call_id": call_id,
                "response": parsed,
            })
        return dequeued + immediate, parsed


# =======================================================================
# Internals
# =======================================================================

def _drain_queue_for_tick(
    state: LiveAttackerState, sim_state: SimulationState,
) -> list[Command]:
    if not state.action_queue:
        return []
    now = sim_state.tick
    keep: list[QueuedAttackerCommand] = []
    fire: list[QueuedAttackerCommand] = []
    for q in state.action_queue:
        (fire if q.execute_at_tick <= now else keep).append(q)
    state.action_queue = keep

    commands: list[Command] = []
    for q in fire:
        commands.extend(_instantiate(q.raw, sim_state))
    return commands


def _translate(
    parsed: dict,
    sim_state: SimulationState,
    state: LiveAttackerState,
    call_id: int,
) -> list[Command]:
    action = parsed.get("action", "continue")
    if action in ("continue", "skipped"):
        return []
    if action == "queue":
        return _handle_queue(parsed.get("queue") or [], sim_state, state, call_id)
    return []


def _handle_queue(
    items: list[dict],
    sim_state: SimulationState,
    state: LiveAttackerState,
    call_id: int,
) -> list[Command]:
    immediate: list[Command] = []
    for raw in items[:6]:
        in_ticks = max(0, int(raw.get("in_ticks") or 0))
        if in_ticks == 0:
            immediate.extend(_instantiate(raw, sim_state))
        else:
            state.action_queue.append(QueuedAttackerCommand(
                execute_at_tick=sim_state.tick + in_ticks,
                raw=dict(raw),
                queued_at_tick=sim_state.tick,
                source_call_id=call_id,
            ))
    return immediate


def _instantiate(raw: dict, sim_state: SimulationState) -> list[Command]:
    """
    Materialise an attacker command. Supports launch (= scramble striker)
    and feint (= scripted abort-at-distance launch). Unknown types drop.
    Aircraft are picked from sim_state.friendly_aircraft because the sim
    adapter swaps POV for the attacker callable.
    """
    ctype = (raw.get("type") or "").lower()

    if ctype in ("launch", "scramble", "strike", "feint"):
        count = int(raw.get("count", 1))
        ac_type = raw.get("aircraft_type") or "bomber"
        from_base = raw.get("from_base")

        ready = [
            a for a in sim_state.friendly_aircraft
            if a.state.value == "grounded"
            and a.is_alive
            and (ac_type == "any" or a.type.value == ac_type)
            and (from_base is None or a.assigned_base == from_base)
        ]

        # Resolve target. Attacker targets are typically defender locations
        # (= sim_state.enemy_locations from this POV).
        tgt = raw.get("target") or {}
        target_pos: Position | None = None
        target_id: str | None = None
        tid = tgt.get("id") if isinstance(tgt, dict) else None
        if tid:
            for loc in sim_state.enemy_locations:
                if loc.id == tid:
                    target_pos = loc.position
                    target_id = loc.id
                    break
        elif isinstance(tgt, dict) and "x_km" in tgt and "y_km" in tgt:
            target_pos = Position(float(tgt["x_km"]), float(tgt["y_km"]))

        return [
            Command(
                type="launch",
                aircraft_id=ac.id,
                target_id=target_id,
                position=target_pos,
                from_base=ac.assigned_base,
            )
            for ac in ready[:count]
        ]

    if ctype == "rtb":
        aid = raw.get("aircraft_id")
        if not aid:
            return []
        return [Command(type="rtb", aircraft_id=aid, target_id=raw.get("base_id"))]

    return []


def _build_system_prompt(settings: Settings) -> str:
    return f"""{LIVE_ATTACKER_SYSTEM}

== SETTINGS ==
{settings.name}
Attacker resources: {json.dumps(settings.attacker_resources)}
Defender resources (you only see what your sensors detect): {json.dumps(settings.defender_resources)}
"""


def _snapshot(sim_state: SimulationState) -> dict:
    """Compact attacker-POV state snapshot for delta computation."""
    return {
        "own_aircraft": {
            a.id: {"state": a.state.value, "fuel": round(a.fuel_fraction, 2),
                   "ammo": a.ammo_current, "pos": [round(a.position.x_km), round(a.position.y_km)]}
            for a in sim_state.friendly_aircraft if a.is_alive
        },
        "detected_enemy": {
            a.id: {"type": a.type.value, "pos": [round(a.position.x_km), round(a.position.y_km)]}
            for a in sim_state.enemy_aircraft if a.is_airborne
        },
        "own_locations": {
            loc.id: {
                "destroyed": loc.is_destroyed,
                "launch_disabled": loc.is_launch_disabled,
            }
            for loc in sim_state.friendly_locations
        },
    }


def _compute_delta(prev: dict | None, curr: dict) -> dict:
    if prev is None:
        return {"initial_state": curr}
    delta: dict = {"own_lost": [], "enemy_new": [], "enemy_gone": [], "base_changes": []}
    prev_own = set(prev.get("own_aircraft", {}).keys())
    curr_own = set(curr.get("own_aircraft", {}).keys())
    delta["own_lost"] = list(prev_own - curr_own)

    prev_en = set(prev.get("detected_enemy", {}).keys())
    curr_en = set(curr.get("detected_enemy", {}).keys())
    delta["enemy_new"] = [
        {"id": aid, **curr["detected_enemy"][aid]}
        for aid in curr_en - prev_en
    ]
    delta["enemy_gone"] = list(prev_en - curr_en)

    prev_loc = prev.get("own_locations", {})
    for lid, c in curr.get("own_locations", {}).items():
        p = prev_loc.get(lid, {})
        if p.get("destroyed") != c["destroyed"] or p.get("launch_disabled") != c["launch_disabled"]:
            delta["base_changes"].append({"id": lid, **c})
    return delta


# =======================================================================
# Sim-engine adapter
# =======================================================================

def make_sim_callable(
    attacker: LiveAttacker,
    state: LiveAttackerState,
    attacker_state_view: Callable[[SimulationState], SimulationState],
) -> Callable[[int, SimulationState, list[Event]], list[Command]]:
    """
    Turn the async LiveAttacker into the sync callable run_simulation
    expects. The third argument `attacker_state_view` is a function that
    swaps a defender-POV SimulationState into an attacker-POV one — the
    sim engine builds the defender view by default; we need attacker view
    here so `friendly_aircraft` actually means "the attacker's aircraft".
    """
    def call(
        tick: int,
        sim_state: SimulationState,
        tick_events: list[Event],
    ) -> list[Command]:
        try:
            attacker_view = attacker_state_view(sim_state)
            commands, _ = asyncio.run(
                attacker.decide(state, attacker_view, tick_events)
            )
            return commands
        except Exception as e:
            print(f"[live_attacker] tick {tick} failed: {e}", flush=True)
            return []

    return call
