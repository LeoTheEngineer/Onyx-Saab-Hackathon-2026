"""
Live Commander — LLM-in-the-loop decision maker during Live Arena / eval.

Phase 3 design:
  - Episodic LLM invocation: call every N ticks OR on a significant event
    (aircraft destroyed, asset hit, launch disabled, casualty spike).
    Between calls the commander returns only dequeued commands, no API cost.
  - Action queue: LLM emits a short plan ("scramble 3 in 0 ticks, then 2
    more in 8 ticks"). Items fire deterministically on their scheduled tick.
  - Temp triggers: LLM can append a match-scoped trigger that is pushed
    onto the live playbook and evaluated by the normal executor until match
    end — deterministic behavior layered under episodic LLM guidance.
  - Full knowledge access: doctrine + rule library injected into the
    cached system prompt so the commander reasons from prior lessons.

Uses rolling conversation with prompt caching and periodic compaction so
long matches don't balloon input tokens.
"""

from __future__ import annotations

import asyncio
import json
import os
from dataclasses import dataclass, field
from typing import Any, Callable

from src.domain.entities.simulation import SimulationState
from src.domain.ports.llm_agent import LLMAgentPort, LLMMessage
from src.domain.services.playbook_executor import Command
from src.domain.value_objects.defense_playbook import DefensePlaybook, Trigger
from src.domain.value_objects.event import Event, EventType
from src.domain.value_objects.position import Position
from src.domain.value_objects.settings import Settings

from .prompts import LIVE_COMMANDER_SYSTEM


COMPACTION_EVERY_TICKS = 25

# Default invocation interval. Overridable via env so the UI can expose a
# "cadence" slider (50 / 25 / 10 ticks) without redeploys.
DEFAULT_DECIDE_INTERVAL_TICKS = int(
    os.environ.get("LIVE_COMMANDER_INTERVAL_TICKS", "50")
)

# Event types that force an LLM invocation regardless of the interval gate.
# These are match-critical moments where stale guidance is dangerous.
_SIGNIFICANT_EVENT_TYPES = {
    EventType.AIRCRAFT_DESTROYED,
    EventType.LOCATION_DESTROYED,
    EventType.CIVILIAN_CASUALTIES,
    EventType.LAUNCH_DISABLED,
    EventType.WEAPONS_DELIVERED,
}


@dataclass
class QueuedCommand:
    """One deferred command, materialised into a Command when its tick hits."""
    execute_at_tick: int
    raw: dict                              # original LLM command dict
    queued_at_tick: int
    source_call_id: int = 0                # nth LLM call that produced it


@dataclass
class LiveCommanderState:
    """Mutable state carried across one Live Arena session."""
    settings: Settings
    playbook: DefensePlaybook
    # Knowledge base snapshots at session start — injected into the cached
    # system prompt. The commander can reference these by number in its
    # rationale. Both are JSON-serialisable lists of compact dicts.
    doctrine: list[dict] = field(default_factory=list)
    rules: list[dict] = field(default_factory=list)
    conversation: list[LLMMessage] = field(default_factory=list)
    # Invocation cadence state.
    decide_interval_ticks: int = DEFAULT_DECIDE_INTERVAL_TICKS
    last_llm_call_tick: int = -10**6       # sentinel — guarantees 1st tick calls
    total_llm_calls: int = 0
    tick_count: int = 0
    last_tick_state: dict | None = None
    # Pending deferred commands and live-only triggers.
    action_queue: list[QueuedCommand] = field(default_factory=list)
    temp_triggers_added: list[str] = field(default_factory=list)  # names, for log/UI
    # Accounting.
    total_input_tokens: int = 0
    total_output_tokens: int = 0
    total_cached_tokens: int = 0
    total_cost_usd: float = 0.0
    commands_issued: list[dict] = field(default_factory=list)


class LiveCommander:
    def __init__(self, agent: LLMAgentPort) -> None:
        self._agent = agent

    def initialize(
        self,
        settings: Settings,
        playbook: DefensePlaybook,
        doctrine: list | None = None,
        rules: list | None = None,
        decide_interval_ticks: int | None = None,
    ) -> LiveCommanderState:
        """
        Begin a new Live Arena session.

        Pass `rules` (BrainRule list or raw dicts) for rule-aware reasoning —
        the commander will see them in its system prompt and can extend them
        with match-scoped temp triggers.
        """
        doctrine_list: list[dict] = []
        for d in (doctrine or []):
            dd = d.to_dict() if hasattr(d, "to_dict") else dict(d)
            doctrine_list.append({
                "category": dd.get("category", "general"),
                "principle_text": dd.get("principle_text", ""),
                "confidence_score": dd.get("confidence_score", 0.0),
            })

        rules_list: list[dict] = []
        for r in (rules or []):
            dd = r.to_dict() if hasattr(r, "to_dict") else dict(r)
            rules_list.append({
                "name": dd.get("name", ""),
                "when": dd.get("when", {}),
                "action": dd.get("action", {}),
                "priority": dd.get("priority", 0),
                "source": dd.get("source", ""),
            })

        return LiveCommanderState(
            settings=settings,
            playbook=playbook,
            doctrine=doctrine_list,
            rules=rules_list,
            decide_interval_ticks=(
                decide_interval_ticks or DEFAULT_DECIDE_INTERVAL_TICKS
            ),
        )

    async def decide(
        self,
        state: LiveCommanderState,
        sim_state: SimulationState,
        tick_events: list[Event] | None = None,
    ) -> tuple[list[Command], dict]:
        """
        Called once per tick by the sim engine. Fast path:
          1. Dequeue any action_queue items scheduled for this tick.
          2. If no LLM call is due (interval not elapsed AND no significant
             event happened this tick), return the dequeued commands as-is.
          3. Otherwise, compute delta, call the LLM, parse its response,
             enqueue any in_ticks>0 items, push temp triggers onto the
             live playbook, return immediate (in_ticks=0) commands plus any
             previously-queued commands whose tick just fired.
        """
        state.tick_count += 1

        # Always recompute the snapshot/delta for free — it's cheap and we
        # need it ready when the LLM does get called.
        current_snapshot = _snapshot(sim_state)
        delta = _compute_delta(state.last_tick_state, current_snapshot)
        state.last_tick_state = current_snapshot

        # --- 1. Dequeue previously-scheduled items whose tick has arrived.
        dequeued: list[Command] = _drain_queue_for_tick(state, sim_state)

        # --- 2. Decide whether to call the LLM this tick.
        sig_event = _has_significant_event(tick_events or [], sim_state.tick)
        due_by_interval = (
            sim_state.tick - state.last_llm_call_tick
        ) >= state.decide_interval_ticks
        first_call = state.total_llm_calls == 0
        call_llm = first_call or due_by_interval or sig_event

        if not call_llm:
            # Nothing to ask the LLM about — just return any dequeued items.
            return dequeued, {"action": "skipped", "tick": sim_state.tick}

        # Periodic compaction (only when we're about to call the LLM anyway).
        if state.total_llm_calls > 0 and state.total_llm_calls % (COMPACTION_EVERY_TICKS // 5) == 0:
            await self._compact(state)

        # --- 3. LLM call.
        call_id = state.total_llm_calls + 1
        user_content = json.dumps({
            "tick": sim_state.tick,
            "reason": "significant_event" if sig_event else ("first_tick" if first_call else "interval"),
            "delta": delta,
            "detected_threats_count": len(sim_state.detected_threats),
            "friendly_airborne_count": sum(
                1 for a in sim_state.friendly_aircraft if a.is_airborne
            ),
            "action_queue_pending": [
                {"execute_at_tick": q.execute_at_tick, "type": q.raw.get("type")}
                for q in state.action_queue
            ],
        })
        state.conversation.append(LLMMessage(role="user", content=user_content))
        system = _build_system_prompt(
            state.settings, state.playbook, state.doctrine, state.rules,
        )

        try:
            parsed, resp = await self._agent.call_json(
                system_prompt=system,
                messages=state.conversation,
                max_tokens=700,          # more room for queue + trigger JSON
                temperature=0.5,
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

        # --- 4. Translate the response into immediate commands + deferred queue items.
        immediate = self._translate_action(parsed, sim_state, state, call_id)
        if parsed.get("action") not in ("continue", "skipped"):
            state.commands_issued.append({
                "tick": sim_state.tick,
                "call_id": call_id,
                "response": parsed,
            })

        return dequeued + immediate, parsed

    async def _compact(self, state: LiveCommanderState) -> None:
        """Summarize conversation history into a single memo message."""
        if len(state.conversation) < 4:
            return

        compaction_request = LLMMessage(
            role="user",
            content=(
                "Summarize the evaluation so far in ~200 tokens: key decisions you made, "
                "enemy intent as you understand it, current tactical state, and any running "
                "concerns. Respond with plain text, not JSON."
            ),
        )
        messages = list(state.conversation) + [compaction_request]
        system = _build_system_prompt(
            state.settings, state.playbook, state.doctrine, state.rules,
        )

        try:
            resp = await self._agent.call(
                system_prompt=system,
                messages=messages,
                max_tokens=400,
                temperature=0.4,
                use_cache=False,
            )
            state.total_input_tokens += resp.input_tokens
            state.total_output_tokens += resp.output_tokens
            state.total_cost_usd += resp.cost_usd

            # Replace conversation with memo
            memo = LLMMessage(
                role="user",
                content=f"[Session memory so far]\n{resp.content}",
                cacheable=True,
            )
            state.conversation = [memo]
        except Exception:
            # If compaction fails, keep the last 10 messages and drop the rest
            state.conversation = state.conversation[-10:]

    def _translate_action(
        self,
        parsed: dict,
        sim_state: SimulationState,
        state: LiveCommanderState,
        call_id: int,
    ) -> list[Command]:
        """
        Apply the LLM response to state and return any commands that should
        execute THIS tick (in_ticks=0 items).

        Supported actions:
          - "continue"      → []
          - "queue"         → stage items; return in_ticks=0 ones as commands
          - "temp_trigger"  → append to live playbook; []
          - "escalate"      → [] (logged only)
          - "command"       → legacy immediate commands (kept for compat)
        """
        action = parsed.get("action", "continue")
        if action in ("continue", "skipped"):
            return []

        if action == "queue":
            return _handle_queue(parsed.get("queue") or [], sim_state, state, call_id)

        if action == "temp_trigger":
            _handle_temp_trigger(parsed.get("trigger") or {}, state)
            return []

        if action == "escalate":
            # Nothing for the sim to execute — the UI can surface this later.
            return []

        if action == "command":
            # Legacy single-shot command format — still honour it.
            return _parse_legacy_commands(parsed.get("commands") or [], sim_state)

        return []


def _build_system_prompt(
    settings: Settings,
    playbook: DefensePlaybook,
    doctrine: list[dict] | None = None,
    rules: list[dict] | None = None,
) -> str:
    # Doctrine list — numbered for explicit reference in the LLM's rationale.
    doctrine = doctrine or []
    if doctrine:
        doctrine_block = "\n".join(
            f"  {i+1}. [{d['category']}] {d['principle_text']}  (conf {d['confidence_score']:.2f})"
            for i, d in enumerate(doctrine[:40])
        )
    else:
        doctrine_block = "  (no doctrine accumulated yet)"

    rules = rules or []
    if rules:
        rules_block = "\n".join(
            f"  {i+1}. {r['name']} [pri={r['priority']}, src={r['source']}]\n"
            f"      when: {json.dumps(r['when'])}\n"
            f"      action: {json.dumps(r['action'])}"
            for i, r in enumerate(rules[:30])
        )
    else:
        rules_block = "  (no structured rules yet — playbook triggers handle everything)"

    return f"""{LIVE_COMMANDER_SYSTEM}

== SETTINGS ==
{settings.name}
Defender resources: {json.dumps(settings.defender_resources)}
Attacker resources: {json.dumps(settings.attacker_resources)}

== CURRENT PLAYBOOK ==
{playbook.name}: {playbook.description}
{playbook.doctrine_notes}

Standing orders count: {len(playbook.standing_orders)}
Triggers count: {len(playbook.triggers)}

== DOCTRINE (active principles, highest-confidence first) ==
{doctrine_block}

== RULE LIBRARY (executable triggers the brain has accumulated) ==
{rules_block}
"""


# =======================================================================
# Significant-event detection + queue plumbing
# =======================================================================

def _has_significant_event(tick_events: list[Event], tick: int) -> bool:
    """Return True if anything this tick warrants an LLM re-plan."""
    for ev in tick_events:
        if ev.type in _SIGNIFICANT_EVENT_TYPES:
            # For friendly-side attribution, we accept both sides — a big
            # casualty on enemy side is also a signal (rare, but valid).
            return True
    return False


def _drain_queue_for_tick(
    state: LiveCommanderState, sim_state: SimulationState,
) -> list[Command]:
    """Pop + instantiate action_queue items whose tick is <= current tick."""
    if not state.action_queue:
        return []
    now = sim_state.tick
    keep: list[QueuedCommand] = []
    fire: list[QueuedCommand] = []
    for q in state.action_queue:
        (fire if q.execute_at_tick <= now else keep).append(q)
    state.action_queue = keep

    commands: list[Command] = []
    for q in fire:
        commands.extend(_instantiate_command(q.raw, sim_state))
    return commands


def _handle_queue(
    items: list[dict],
    sim_state: SimulationState,
    state: LiveCommanderState,
    call_id: int,
) -> list[Command]:
    """
    Stage deferred items; return in_ticks=0 items as immediate Commands.
    Hard cap: a single response may schedule at most 6 items, to keep the
    LLM honest about planning horizon.
    """
    immediate: list[Command] = []
    for raw in items[:6]:
        in_ticks = max(0, int(raw.get("in_ticks") or 0))
        if in_ticks == 0:
            immediate.extend(_instantiate_command(raw, sim_state))
        else:
            state.action_queue.append(QueuedCommand(
                execute_at_tick=sim_state.tick + in_ticks,
                raw=dict(raw),
                queued_at_tick=sim_state.tick,
                source_call_id=call_id,
            ))
    return immediate


def _handle_temp_trigger(raw: dict, state: LiveCommanderState) -> None:
    """
    Append a match-scoped trigger to the live playbook's trigger list.
    The edge-triggered playbook executor picks it up on the next tick.
    Temp triggers are DIFFERENTIATED in the log by an "temp-" prefix on
    the name, so replay consumers can filter.
    """
    raw_name = (raw.get("name") or "").strip() or "temp_rule"
    name = raw_name if raw_name.startswith("temp-") else f"temp-{raw_name}"
    existing = {t.name for t in state.playbook.triggers}
    suffix = 0
    final = name
    while final in existing:
        suffix += 1
        final = f"{name}-{suffix}"

    trig = Trigger(
        name=final,
        when=dict(raw.get("when") or {}),
        action=dict(raw.get("action") or {}),
        priority=int(raw.get("priority", 15)),
        cooldown_ticks=int(raw.get("cooldown_ticks", 3)),
    )
    # DefensePlaybook.triggers is a plain list on a plain dataclass —
    # append is a safe in-place mutation scoped to this session's playbook
    # instance (each match gets its own playbook object).
    state.playbook.triggers.append(trig)
    state.temp_triggers_added.append(final)


def _instantiate_command(raw: dict, sim_state: SimulationState) -> list[Command]:
    """
    Turn a raw LLM command dict into one or more concrete Command objects.
    Supports: scramble/launch/intercept, rtb, patrol.

    Filters aircraft by state + type + base, respects `count`. Unknown
    types are silently dropped.
    """
    ctype = (raw.get("type") or "").lower()

    if ctype in ("scramble", "launch", "intercept"):
        count = int(raw.get("count", 1))
        aircraft_type = raw.get("aircraft_type") or "combat_plane"
        from_base = raw.get("from_base")
        intercept_target = raw.get("intercept_target") or raw.get("target_id")

        ready = [
            a for a in sim_state.friendly_aircraft
            if a.state.value == "grounded"
            and a.is_alive
            and (aircraft_type == "any" or a.type.value == aircraft_type)
            and (from_base is None or a.assigned_base == from_base)
        ]
        target_pos = None
        target_id = None
        if intercept_target:
            for t in sim_state.detected_threats:
                if t.id == intercept_target:
                    target_pos = t.position
                    target_id = t.id
                    break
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

    if ctype == "patrol":
        aid = raw.get("aircraft_id")
        if not aid:
            return []
        pos_raw = raw.get("position") or []
        pos = (
            Position(pos_raw[0], pos_raw[1])
            if isinstance(pos_raw, list) and len(pos_raw) >= 2
            else None
        )
        return [Command(type="patrol", aircraft_id=aid, position=pos)]

    return []


def _parse_legacy_commands(
    commands_data: list[dict], sim_state: SimulationState,
) -> list[Command]:
    """Backward-compat for any caller still emitting the old command shape."""
    out: list[Command] = []
    for cmd in commands_data:
        out.extend(_instantiate_command(cmd, sim_state))
    return out


# =======================================================================
# Sim-engine adapter
# =======================================================================

def make_sim_callable(
    commander: "LiveCommander",
    state: LiveCommanderState,
) -> Callable[[int, SimulationState, list[Event]], list[Command]]:
    """
    Bridge the async Live Commander into the synchronous `live_commander`
    callable that `run_simulation` accepts.

    Uses `asyncio.run` per call so each tick bridges cleanly without a
    long-lived loop. Intended for Live Arena / eval mode, NOT for batch
    training — training sims run in a ProcessPool and must stay LLM-free.
    """
    def call(
        tick: int,
        sim_state: SimulationState,
        tick_events: list[Event],
    ) -> list[Command]:
        try:
            commands, _ = asyncio.run(
                commander.decide(state, sim_state, tick_events)
            )
            return commands
        except Exception as e:
            # Never let the commander kill the sim. Log + return empty.
            print(f"[live_commander] tick {tick} failed: {e}", flush=True)
            return []

    return call


# =======================================================================
# Delta computation
# =======================================================================

def _snapshot(sim_state: SimulationState) -> dict:
    return {
        "friendly_aircraft_states": {
            a.id: {"state": a.state.value, "fuel": round(a.fuel_fraction, 2),
                   "ammo": a.ammo_current, "pos": [round(a.position.x_km), round(a.position.y_km)]}
            for a in sim_state.friendly_aircraft
        },
        "enemy_aircraft_states": {
            a.id: {"state": a.state.value, "pos": [round(a.position.x_km), round(a.position.y_km)]}
            for a in sim_state.enemy_aircraft if a.is_airborne
        },
        "locations_health": {
            loc.id: {
                "destroyed": loc.is_destroyed,
                "launch_disabled": loc.is_launch_disabled,
                "casualties": loc.casualties,
            }
            for loc in sim_state.friendly_locations
        },
    }


def _compute_delta(prev: dict | None, curr: dict) -> dict:
    if prev is None:
        return {"initial_state": curr}

    delta: dict = {
        "friendly_changes": [],
        "enemy_new": [],
        "enemy_gone": [],
        "asset_changes": [],
    }

    prev_fa = prev.get("friendly_aircraft_states", {})
    curr_fa = curr.get("friendly_aircraft_states", {})
    for aid, cur in curr_fa.items():
        prev_state = prev_fa.get(aid, {})
        if prev_state.get("state") != cur["state"]:
            delta["friendly_changes"].append({"id": aid, "new_state": cur["state"]})

    prev_ea = set(prev.get("enemy_aircraft_states", {}).keys())
    curr_ea = set(curr.get("enemy_aircraft_states", {}).keys())
    for aid in curr_ea - prev_ea:
        delta["enemy_new"].append({
            "id": aid,
            "pos": curr["enemy_aircraft_states"][aid]["pos"],
        })
    for aid in prev_ea - curr_ea:
        delta["enemy_gone"].append(aid)

    prev_loc = prev.get("locations_health", {})
    curr_loc = curr.get("locations_health", {})
    for lid, cur in curr_loc.items():
        p = prev_loc.get(lid, {})
        if (
            p.get("destroyed") != cur["destroyed"]
            or p.get("launch_disabled") != cur["launch_disabled"]
            or cur["casualties"] > p.get("casualties", 0)
        ):
            delta["asset_changes"].append({"id": lid, **cur})

    return delta
