"""
BattleSessionService — manages slow real-time "Battle" sessions.

Each session runs ONE deterministic-engine simulation augmented with:
  - a wall-clock pacer (default: 1 real-second per simulated minute, so
    1 real-minute ≈ 1 simulated hour with the default tick_minutes=5)
  - a periodic LLM advisor that proposes 3 counter-actions for the human
    user to choose from (the user picks; the engine executes the pick)
  - a "drain queue" for user-chosen commands so that picks made via the
    Battle UI are turned into Commands at the next tick

Reuses the existing `live_commander` callable hook on `run_simulation`
(no engine changes). Each session lives entirely in-memory; persistence
happens only when the underlying MatchResult lands in the repo at end.

Three "rooms" share one session:
  - REALTIME  — map + clock + suggestions + execute
  - 24H plan  — current ATO + intel feed + simulate
  - 72H plan  — lessons / experience / recommendations

The shared-session model is intentional: an action picked in REALTIME
must immediately appear as new intel in 24H and as a new lesson in 72H.
"""

from __future__ import annotations

import asyncio
import json
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable

from src.domain.entities.simulation import SimulationState
from src.domain.ports.knowledge_base import KnowledgeBasePort
from src.domain.services.playbook_executor import Command
from src.domain.services.simulation_engine import run_simulation
from src.domain.value_objects.attack_plan import AttackPlan
from src.domain.value_objects.event import Event
from src.domain.value_objects.match_result import MatchResult
from src.domain.value_objects.position import Position
from src.domain.value_objects.settings import Settings

from src.infrastructure.ai.live_advisor import AdvisorContext, LiveAdvisor


# ===========================================================================
# Tunables (overridable per-session via /battle/start)
# ===========================================================================

DEFAULT_REAL_SECONDS_PER_TICK = 5.0      # with tick_minutes=5 → 1 real-min = 1 sim-hr
DEFAULT_ADVISOR_INTERVAL_SECONDS = 15.0  # LLM call cadence in real time
DEFAULT_MAX_TICKS = 240                  # cap sessions at ~20 real-min by default

# Significant event types that auto-feed the intel log (and the 72h lessons
# feed). Same shortlist used by LiveCommander, with a few extras.
_INTEL_EVENT_TYPES = {
    "aircraft_destroyed",
    "location_destroyed",
    "civilian_casualties",
    "launch_disabled",
    "weapons_delivered",
    "launch",
    "engagement",
}


# ===========================================================================
# Session state
# ===========================================================================

@dataclass
class BattleSuggestionSet:
    suggestion_id: str
    tick: int
    sim_time_minutes: float
    generated_at: str
    situation: str
    items: list[dict]              # [{title, rationale, urgency, command}]
    chosen_index: int | None = None
    chosen_at_tick: int | None = None


@dataclass
class BattleActionLogEntry:
    tick: int
    sim_time_minutes: float
    real_time: str
    source: str                    # "user_pick" | "intel_inject" | "system"
    title: str
    rationale: str
    command: dict                  # raw command dict (pre-instantiation)


@dataclass
class BattleIntelEntry:
    tick: int
    sim_time_minutes: float
    real_time: str
    kind: str                      # event type or custom kind
    summary: str
    payload: dict


@dataclass
class BattleLessonEntry:
    tick: int
    sim_time_minutes: float
    real_time: str
    kind: str                      # "auto" | "ai" | "user"
    summary: str


@dataclass
class BattleSession:
    session_id: str
    settings_id: str
    brain_id: str
    brain_version_id: str
    attack_plan_id: str

    # Pacing
    real_seconds_per_tick: float
    advisor_interval_seconds: float
    max_ticks: int
    tick_minutes: float

    # Lifecycle
    status: str = "pending"        # pending|running|paused|completed|failed
    started_at: str = ""
    completed_at: str | None = None
    error: str | None = None
    outcome: str | None = None
    match_id: str | None = None

    # Live progress (updated by the sim thread under _lock)
    current_tick: int = 0
    last_state_snapshot: dict | None = None
    tick_history: list[dict] = field(default_factory=list)

    # LLM advisor
    last_advisor_real_time: float = 0.0      # monotonic
    current_suggestions: BattleSuggestionSet | None = None
    suggestions_history: list[BattleSuggestionSet] = field(default_factory=list)
    advisor_calls: int = 0
    advisor_cost_usd: float = 0.0
    advisor_input_tokens: int = 0
    advisor_output_tokens: int = 0

    # Cross-room shared logs (also feed 24h + 72h panels)
    action_log: list[BattleActionLogEntry] = field(default_factory=list)
    intel_log: list[BattleIntelEntry] = field(default_factory=list)
    lessons_log: list[BattleLessonEntry] = field(default_factory=list)

    # User-chosen command queue (drained on each tick by battle_commander)
    pending_commands: list[dict] = field(default_factory=list)

    # 24H/72H panel state
    ato_summary: dict | None = None         # {plan_name, total_actions, by_type, timeline_buckets}
    planning_assumptions: list[str] = field(default_factory=list)
    recommendations_24h: list[str] = field(default_factory=list)

    # Pause control: set => running, clear => paused
    pause_event: threading.Event = field(default_factory=lambda: _make_set_event())


def _make_set_event() -> threading.Event:
    e = threading.Event()
    e.set()
    return e


# ===========================================================================
# Service
# ===========================================================================

class BattleSessionService:
    """
    Single in-memory store of Battle sessions. Thread-safe via `_lock`.
    Each running session has one background asyncio task + one sim thread
    (run_simulation) — same pattern as LiveArenaService.
    """

    def __init__(
        self,
        kb: KnowledgeBasePort,
        advisor: LiveAdvisor,
    ) -> None:
        self._kb = kb
        self._advisor = advisor
        self._sessions: dict[str, BattleSession] = {}
        self._lock = threading.Lock()
        self._tasks: set[asyncio.Task] = set()

    # ---- public API --------------------------------------------------------

    def start_session(
        self,
        settings: Settings,
        brain_id: str,
        attack_plan_id: str,
        real_seconds_per_tick: float = DEFAULT_REAL_SECONDS_PER_TICK,
        advisor_interval_seconds: float = DEFAULT_ADVISOR_INTERVAL_SECONDS,
        max_ticks: int = DEFAULT_MAX_TICKS,
    ) -> str:
        brain = self._kb.brains.get(brain_id)
        if not brain:
            raise ValueError(f"brain {brain_id} not found")
        active_v = (
            self._kb.brain_versions.get(brain.active_version_id)
            if brain.active_version_id else None
        )
        if not active_v:
            raise ValueError(f"brain {brain_id} has no active version")
        playbook = self._kb.defense_playbooks.get(active_v.playbook_id)
        if not playbook:
            raise ValueError(f"playbook {active_v.playbook_id} missing")
        attack_plan = self._kb.attack_plans.get(attack_plan_id)
        if not attack_plan:
            raise ValueError(f"attack plan {attack_plan_id} not found")

        # Doctrine + rules snapshot for the advisor's system prompt.
        doctrine_objs = self._kb.doctrine.list_active(settings.settings_id)
        doctrine = [
            {
                "category": d.category,
                "principle_text": d.principle_text,
                "confidence_score": d.confidence_score,
            }
            for d in doctrine_objs
        ]
        rules = [
            {
                "name": r.name,
                "when": r.when,
                "action": r.action,
                "priority": r.priority,
                "source": r.source,
            }
            for r in active_v.rules
        ]

        session_id = f"battle-{uuid.uuid4().hex[:10]}"
        session = BattleSession(
            session_id=session_id,
            settings_id=settings.settings_id,
            brain_id=brain_id,
            brain_version_id=active_v.version_id,
            attack_plan_id=attack_plan_id,
            real_seconds_per_tick=max(0.5, real_seconds_per_tick),
            advisor_interval_seconds=max(5.0, advisor_interval_seconds),
            max_ticks=max(10, min(2000, max_ticks)),
            tick_minutes=settings.tick_minutes,
            started_at=_now(),
        )
        session.ato_summary = _summarize_ato(attack_plan)
        session.planning_assumptions = _initial_planning_assumptions(
            settings, attack_plan,
        )

        with self._lock:
            self._sessions[session_id] = session

        ctx = AdvisorContext(
            settings_name=settings.name,
            brain_name=brain.name,
            doctrine=doctrine,
            rules=rules,
        )
        run_settings = _settings_with_max_ticks(settings, session.max_ticks)

        # Caller is expected to be inside an async route handler so
        # `get_running_loop` resolves to the FastAPI event loop. This mirrors
        # LiveArenaService.start_batch.
        loop = asyncio.get_running_loop()
        task = loop.create_task(self._run_session(
            session=session,
            settings=run_settings,
            attack_plan=attack_plan,
            playbook=playbook,
            ctx=ctx,
        ))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

        return session_id

    def get_session(self, session_id: str, since_tick: int = -1) -> dict | None:
        with self._lock:
            s = self._sessions.get(session_id)
            if not s:
                return None
            return _session_to_dict(s, since_tick=since_tick)

    def list_sessions(self) -> list[dict]:
        with self._lock:
            return [_session_summary_dict(s) for s in self._sessions.values()]

    def pick_suggestion(
        self,
        session_id: str,
        suggestion_id: str,
        index: int,
    ) -> dict:
        """
        Record the user's pick, append the chosen command to the session's
        pending queue, and append to the action log. The next sim tick
        drains the queue.
        """
        with self._lock:
            s = self._sessions.get(session_id)
            if not s:
                raise KeyError(f"session {session_id} not found")
            if s.status not in ("running", "paused"):
                raise ValueError(f"session is {s.status}; cannot pick")
            cur = s.current_suggestions
            if not cur or cur.suggestion_id != suggestion_id:
                raise ValueError(
                    "stale suggestion_id — a newer set has been generated"
                )
            if index < 0 or index >= len(cur.items):
                raise ValueError(f"index out of range: {index}")
            chosen = cur.items[index]
            cmd = chosen.get("command") or {}
            s.pending_commands.append(cmd)
            cur.chosen_index = index
            cur.chosen_at_tick = s.current_tick
            entry = BattleActionLogEntry(
                tick=s.current_tick,
                sim_time_minutes=s.current_tick * s.tick_minutes,
                real_time=_now(),
                source="user_pick",
                title=chosen.get("title", "(unnamed)"),
                rationale=chosen.get("rationale", ""),
                command=cmd,
            )
            s.action_log.append(entry)
            # Cross-room: also surface as a "decision" lesson.
            s.lessons_log.append(BattleLessonEntry(
                tick=s.current_tick,
                sim_time_minutes=entry.sim_time_minutes,
                real_time=entry.real_time,
                kind="user",
                summary=f"Operator chose: {entry.title}",
            ))
            return {"ok": True, "queued_command": cmd, "current_tick": s.current_tick}

    def inject_intel(self, session_id: str, kind: str, summary: str) -> dict:
        with self._lock:
            s = self._sessions.get(session_id)
            if not s:
                raise KeyError(f"session {session_id} not found")
            entry = BattleIntelEntry(
                tick=s.current_tick,
                sim_time_minutes=s.current_tick * s.tick_minutes,
                real_time=_now(),
                kind=kind,
                summary=summary,
                payload={"source": "user_injected"},
            )
            s.intel_log.append(entry)
            # Append assumption so 24h reflects the new threat.
            s.planning_assumptions.append(f"[intel] {summary}")
            return {"ok": True, "current_tick": s.current_tick}

    def add_recommendation_24h(self, session_id: str, text: str) -> dict:
        with self._lock:
            s = self._sessions.get(session_id)
            if not s:
                raise KeyError(f"session {session_id} not found")
            s.recommendations_24h.append(text)
            return {"ok": True}

    def pause(self, session_id: str) -> dict:
        with self._lock:
            s = self._sessions.get(session_id)
            if not s:
                raise KeyError(f"session {session_id} not found")
            s.pause_event.clear()
            if s.status == "running":
                s.status = "paused"
            return {"ok": True, "status": s.status}

    def resume(self, session_id: str) -> dict:
        with self._lock:
            s = self._sessions.get(session_id)
            if not s:
                raise KeyError(f"session {session_id} not found")
            s.pause_event.set()
            if s.status == "paused":
                s.status = "running"
            return {"ok": True, "status": s.status}

    def stop(self, session_id: str) -> dict:
        """Mark a session as stopped — the sim loop will see max_ticks soon."""
        with self._lock:
            s = self._sessions.get(session_id)
            if not s:
                raise KeyError(f"session {session_id} not found")
            # Ensure pause is released so the loop can observe the cap.
            s.pause_event.set()
            # Hard cap: shrink max_ticks below current tick to force exit.
            if s.status not in ("completed", "failed"):
                s.max_ticks = s.current_tick
                s.status = "completed"
                s.completed_at = _now()
            return {"ok": True}

    # ---- internals ---------------------------------------------------------

    async def _run_session(
        self,
        session: BattleSession,
        settings: Settings,
        attack_plan: AttackPlan,
        playbook,
        ctx: AdvisorContext,
    ) -> None:
        with self._lock:
            session.status = "running"

        battle_callable = _make_battle_commander(
            session=session,
            advisor=self._advisor,
            ctx=ctx,
            lock=self._lock,
        )

        try:
            match: MatchResult = await asyncio.to_thread(
                run_simulation,
                settings,
                attack_plan,
                playbook,
                live_commander=battle_callable,
            )
            with self._lock:
                session.match_id = match.match_id
                session.outcome = match.outcome.value
                session.status = "completed"
                session.completed_at = _now()
                session.lessons_log.append(BattleLessonEntry(
                    tick=session.current_tick,
                    sim_time_minutes=session.current_tick * session.tick_minutes,
                    real_time=_now(),
                    kind="auto",
                    summary=(
                        f"Battle ended: {match.outcome.value}. "
                        f"Civilian casualties: {match.metrics.total_civilian_casualties}, "
                        f"Aircraft lost: {match.metrics.aircraft_lost}, "
                        f"Capital survived: {match.metrics.capital_survived}."
                    ),
                ))
        except Exception as e:
            with self._lock:
                session.status = "failed"
                session.error = str(e)
                session.completed_at = _now()
            print(f"[battle_session] {session.session_id} failed: {e}", flush=True)


# ===========================================================================
# Battle commander adapter (the live_commander callable)
# ===========================================================================

def _make_battle_commander(
    session: BattleSession,
    advisor: LiveAdvisor,
    ctx: AdvisorContext,
    lock: threading.Lock,
) -> Callable[[int, SimulationState, list[Event]], list[Command]]:
    """
    Returns a sync callable matching `run_simulation`'s `live_commander`
    parameter shape: callable(tick, defender_state, tick_events) -> list[Command].

    Per-tick behaviour:
      1. Block on `pause_event` (instant if running, indefinite if paused).
      2. Sleep `real_seconds_per_tick` (wall-clock pacing).
      3. Snapshot state into the session, append intel for significant events.
      4. If the advisor real-time interval has elapsed, call the LLM and
         store the new suggestion set.
      5. Drain `pending_commands` and instantiate them as Commands for the
         engine to apply this tick.
    """
    def call(
        tick: int,
        sim_state: SimulationState,
        tick_events: list[Event],
    ) -> list[Command]:
        # 1. wait for unpause + 2. wall-clock pace
        session.pause_event.wait()
        time.sleep(session.real_seconds_per_tick)

        # 3. snapshot + intel
        with lock:
            session.current_tick = tick
            snapshot = _snapshot_tick(sim_state, tick_events)
            session.tick_history.append(snapshot)
            session.last_state_snapshot = snapshot
            for ev in tick_events:
                if ev.type.value in _INTEL_EVENT_TYPES:
                    summary = _summarize_event(ev)
                    if summary:
                        session.intel_log.append(BattleIntelEntry(
                            tick=tick,
                            sim_time_minutes=tick * session.tick_minutes,
                            real_time=_now(),
                            kind=ev.type.value,
                            summary=summary,
                            payload=dict(ev.payload),
                        ))
                        # Promote a few high-impact events to lessons too.
                        if ev.type.value in (
                            "civilian_casualties",
                            "location_destroyed",
                            "launch_disabled",
                        ):
                            session.lessons_log.append(BattleLessonEntry(
                                tick=tick,
                                sim_time_minutes=tick * session.tick_minutes,
                                real_time=_now(),
                                kind="auto",
                                summary=summary,
                            ))

        # 4. maybe call advisor (async)
        now_mono = time.monotonic()
        due = (now_mono - session.last_advisor_real_time) >= session.advisor_interval_seconds
        first_call = session.advisor_calls == 0
        if due or first_call:
            try:
                with lock:
                    recent_events = [e.to_dict() for e in tick_events][-10:]
                    recent_actions = [
                        {"tick": a.tick, "title": a.title, "rationale": a.rationale}
                        for a in session.action_log[-5:]
                    ]
                cleaned, cost = asyncio.run(
                    advisor.suggest(ctx, sim_state, recent_events, recent_actions)
                )
                with lock:
                    session.last_advisor_real_time = now_mono
                    session.advisor_calls += 1
                    session.advisor_cost_usd += float(cost.get("cost_usd", 0.0))
                    session.advisor_input_tokens += int(cost.get("input_tokens", 0))
                    session.advisor_output_tokens += int(cost.get("output_tokens", 0))
                    items = cleaned.get("suggestions") or []
                    if items:
                        sset = BattleSuggestionSet(
                            suggestion_id=uuid.uuid4().hex[:10],
                            tick=tick,
                            sim_time_minutes=tick * session.tick_minutes,
                            generated_at=_now(),
                            situation=cleaned.get("situation", ""),
                            items=items,
                        )
                        session.current_suggestions = sset
                        session.suggestions_history.append(sset)
            except Exception as e:
                print(f"[battle_commander] advisor call failed at tick {tick}: {e}", flush=True)

        # 5. drain user-chosen command queue
        with lock:
            chosen = list(session.pending_commands)
            session.pending_commands = []

        commands: list[Command] = []
        for raw in chosen:
            commands.extend(_instantiate_command(raw, sim_state))
        return commands

    return call


# ===========================================================================
# Command instantiation (mirrors live_commander._instantiate_command)
# ===========================================================================

def _instantiate_command(raw: dict, sim_state: SimulationState) -> list[Command]:
    """
    Turn an advisor-suggested raw command dict into one or more Commands.
    Supported types: scramble/launch/intercept, rtb, patrol, hold.
    """
    ctype = (raw.get("type") or "").lower()

    if ctype in ("scramble", "launch", "intercept"):
        count = max(1, int(raw.get("count", 1)))
        aircraft_type = (raw.get("aircraft_type") or "any").lower()
        from_base = raw.get("from_base")
        intercept_target = raw.get("intercept_target") or raw.get("target_id")

        ready = [
            a for a in sim_state.friendly_aircraft
            if a.state.value == "grounded"
            and a.is_alive
            and (aircraft_type in ("any", "all") or a.type.value == aircraft_type)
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
            # Fallback: RTB the lowest-fuel airborne friendly.
            airborne = [a for a in sim_state.friendly_aircraft if a.is_airborne and a.is_alive]
            if not airborne:
                return []
            airborne.sort(key=lambda a: a.fuel_fraction)
            aid = airborne[0].id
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

    if ctype == "hold":
        aid = raw.get("aircraft_id")
        if not aid:
            return []
        return [Command(type="hold", aircraft_id=aid)]

    return []


# ===========================================================================
# Snapshot / serialization helpers
# ===========================================================================

def _snapshot_tick(sim_state: SimulationState, tick_events: list[Event]) -> dict:
    """
    Build a SimulationTick-shaped dict (matching the existing Replay.ticks
    items) so the frontend's TacticalMap can render the live state without
    a custom adapter.
    """
    aircraft_dicts = [a.to_dict() for a in sim_state.all_aircraft]
    location_dicts = [
        loc.to_dict()
        for loc in (
            sim_state.friendly_bases + sim_state.enemy_bases
            + sim_state.friendly_cities + sim_state.enemy_cities
        )
    ]
    event_dicts = [e.to_dict() for e in tick_events]
    return {
        "tick": sim_state.tick,
        "aircraft": aircraft_dicts,
        "locations": location_dicts,
        "events": event_dicts,
    }


def _summarize_event(ev: Event) -> str:
    p = ev.payload or {}
    t = ev.type.value
    if t == "civilian_casualties":
        return (
            f"Civilian casualties at {p.get('location_name', '?')}: "
            f"+{p.get('casualties', 0)} (cumulative {p.get('cumulative_casualties', 0)})"
        )
    if t == "location_destroyed":
        return f"{p.get('location_name', 'asset')} destroyed ({p.get('archetype', '?')})"
    if t == "launch_disabled":
        return f"{p.get('location_name', 'base')} launch capability disabled"
    if t == "weapons_delivered":
        return (
            f"Weapons delivered against {p.get('target_name', p.get('target_id', '?'))} "
            f"by {p.get('attacker_side', '?')} aircraft"
        )
    if t == "aircraft_destroyed":
        return f"Aircraft destroyed: {p.get('aircraft_id', '?')} ({p.get('side', '?')})"
    if t == "launch":
        return (
            f"Launch: {p.get('count', 1)}x {p.get('aircraft_type', '?')} "
            f"from {p.get('from_base', '?')} ({p.get('side', '?')})"
        )
    if t == "engagement":
        return f"BVR engagement at tick {ev.tick}"
    return ""


def _summarize_ato(plan: AttackPlan) -> dict:
    by_type: dict[str, int] = {}
    by_action_type: dict[str, int] = {}
    timeline_buckets = {"early": 0, "mid": 0, "late": 0}
    last_tick = max((a.tick for a in plan.actions), default=1)
    for a in plan.actions:
        by_type[a.aircraft_type] = by_type.get(a.aircraft_type, 0) + 1
        by_action_type[a.type.value] = by_action_type.get(a.type.value, 0) + 1
        frac = a.tick / max(last_tick, 1)
        if frac < 0.33:
            timeline_buckets["early"] += 1
        elif frac < 0.66:
            timeline_buckets["mid"] += 1
        else:
            timeline_buckets["late"] += 1
    return {
        "plan_id": plan.plan_id,
        "plan_name": plan.name,
        "description": plan.description,
        "total_actions": len(plan.actions),
        "by_aircraft_type": by_type,
        "by_action_type": by_action_type,
        "timeline_buckets": timeline_buckets,
        "last_action_tick": last_tick,
    }


def _initial_planning_assumptions(settings: Settings, plan: AttackPlan) -> list[str]:
    assumptions = [
        f"Scenario: {settings.name}.",
        f"Tick = {settings.tick_minutes} simulated minutes.",
        f"ATO covers {plan.name}: {plan.description or '(no description)'}.",
    ]
    if plan.tags:
        assumptions.append(f"Tags: {', '.join(plan.tags)}.")
    return assumptions


# ===========================================================================
# Settings helper (mirror of LiveArenaService._settings_with_max_ticks)
# ===========================================================================

def _settings_with_max_ticks(settings: Settings, max_ticks: int) -> Settings:
    return Settings(
        settings_id=settings.settings_id,
        name=settings.name,
        scenario=settings.scenario,
        defender_resources=settings.defender_resources,
        attacker_resources=settings.attacker_resources,
        engagement_params=settings.engagement_params,
        tick_minutes=settings.tick_minutes,
        max_ticks=max_ticks,
        created_at=getattr(settings, "created_at", ""),
        notes=getattr(settings, "notes", ""),
    )


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ===========================================================================
# Response shaping
# ===========================================================================

def _suggestion_set_to_dict(s: BattleSuggestionSet) -> dict:
    return {
        "suggestion_id": s.suggestion_id,
        "tick": s.tick,
        "sim_time_minutes": s.sim_time_minutes,
        "generated_at": s.generated_at,
        "situation": s.situation,
        "items": s.items,
        "chosen_index": s.chosen_index,
        "chosen_at_tick": s.chosen_at_tick,
    }


def _action_to_dict(a: BattleActionLogEntry) -> dict:
    return {
        "tick": a.tick,
        "sim_time_minutes": a.sim_time_minutes,
        "real_time": a.real_time,
        "source": a.source,
        "title": a.title,
        "rationale": a.rationale,
        "command": a.command,
    }


def _intel_to_dict(i: BattleIntelEntry) -> dict:
    return {
        "tick": i.tick,
        "sim_time_minutes": i.sim_time_minutes,
        "real_time": i.real_time,
        "kind": i.kind,
        "summary": i.summary,
        "payload": i.payload,
    }


def _lesson_to_dict(l: BattleLessonEntry) -> dict:
    return {
        "tick": l.tick,
        "sim_time_minutes": l.sim_time_minutes,
        "real_time": l.real_time,
        "kind": l.kind,
        "summary": l.summary,
    }


def _session_summary_dict(s: BattleSession) -> dict:
    return {
        "session_id": s.session_id,
        "settings_id": s.settings_id,
        "brain_id": s.brain_id,
        "brain_version_id": s.brain_version_id,
        "attack_plan_id": s.attack_plan_id,
        "status": s.status,
        "current_tick": s.current_tick,
        "max_ticks": s.max_ticks,
        "started_at": s.started_at,
        "completed_at": s.completed_at,
        "outcome": s.outcome,
    }


def _session_to_dict(s: BattleSession, since_tick: int = -1) -> dict:
    """
    Full session payload for the polling endpoint.

    `since_tick`: if >= 0, only ticks with tick > since_tick are returned in
    `tick_history` (incremental updates so the wire payload stays small as
    the run accumulates).
    """
    if since_tick >= 0:
        tick_slice = [t for t in s.tick_history if t.get("tick", -1) > since_tick]
    else:
        tick_slice = list(s.tick_history)

    return {
        "session_id": s.session_id,
        "settings_id": s.settings_id,
        "brain_id": s.brain_id,
        "brain_version_id": s.brain_version_id,
        "attack_plan_id": s.attack_plan_id,
        "status": s.status,
        "is_paused": not s.pause_event.is_set(),
        "started_at": s.started_at,
        "completed_at": s.completed_at,
        "outcome": s.outcome,
        "match_id": s.match_id,
        "error": s.error,

        "tick_minutes": s.tick_minutes,
        "real_seconds_per_tick": s.real_seconds_per_tick,
        "advisor_interval_seconds": s.advisor_interval_seconds,
        "current_tick": s.current_tick,
        "max_ticks": s.max_ticks,
        "sim_time_minutes": s.current_tick * s.tick_minutes,

        "tick_history": tick_slice,
        "tick_history_total": len(s.tick_history),

        "current_suggestions": (
            _suggestion_set_to_dict(s.current_suggestions)
            if s.current_suggestions else None
        ),
        "suggestions_history": [
            _suggestion_set_to_dict(x) for x in s.suggestions_history
        ],

        "action_log": [_action_to_dict(a) for a in s.action_log],
        "intel_log": [_intel_to_dict(i) for i in s.intel_log],
        "lessons_log": [_lesson_to_dict(l) for l in s.lessons_log],

        "ato_summary": s.ato_summary,
        "planning_assumptions": list(s.planning_assumptions),
        "recommendations_24h": list(s.recommendations_24h),

        "advisor_calls": s.advisor_calls,
        "advisor_cost_usd": round(s.advisor_cost_usd, 6),
        "advisor_input_tokens": s.advisor_input_tokens,
        "advisor_output_tokens": s.advisor_output_tokens,
    }
