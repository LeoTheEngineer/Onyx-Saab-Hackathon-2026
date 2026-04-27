"""
LiveArenaService — orchestrates parallel Live Arena matches.

A "batch" is N sessions running concurrently. Each session is one
deterministic-engine simulation augmented with:
  - LiveCommander (defender side, episodic LLM with action queue + temp
    triggers, sees doctrine + rules)
  - LiveAttacker  (attacker side, episodic LLM with action queue)
  - Observer      (post-sim, proposes new doctrine + rules)

Each session runs in its own thread via `asyncio.to_thread` so the
sync `run_simulation` loop can use `asyncio.run` per LLM-bridging tick
without nesting event loops on the orchestrator's main thread.

State is in-memory only — completed sessions persist their MatchResult
through the existing repository. The batch metadata stays ephemeral.
"""

from __future__ import annotations

import asyncio
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone

from src.domain.entities.simulation import SimulationState
from src.domain.ports.knowledge_base import KnowledgeBasePort
from src.domain.services.simulation_engine import run_simulation
from src.domain.value_objects.attack_plan import (
    AttackPlan,
    AttackPlanSource,
    AttackAction,
    AttackActionType,
)
from src.domain.value_objects.match_result import MatchResult
from src.domain.value_objects.settings import Settings

from src.infrastructure.ai.live_attacker import LiveAttacker, LiveAttackerState
from src.infrastructure.ai.live_attacker import (
    make_sim_callable as make_attacker_callable,
)
from src.infrastructure.ai.live_commander import (
    LiveCommander,
    LiveCommanderState,
    make_sim_callable as make_commander_callable,
)
from src.infrastructure.ai.observer import Observer


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class LiveSessionStatus:
    """One session in a Live Arena batch."""
    session_id: str
    batch_id: str
    sim_index: int                                # 0..N-1
    settings_id: str
    brain_id: str
    brain_version_id: str | None
    attack_plan_id: str | None                    # None = LLM-vs-LLM
    status: str = "pending"                       # pending|running|completed|failed
    started_at: str = ""
    completed_at: str | None = None
    error: str | None = None
    # Final outcomes — populated when status == completed.
    match_id: str | None = None
    outcome: str | None = None
    fitness_score: float | None = None
    casualties: int | None = None
    # LLM cost accounting per side.
    commander_cost_usd: float = 0.0
    attacker_cost_usd: float = 0.0
    commander_calls: int = 0
    attacker_calls: int = 0
    # Observer findings (post-sim).
    proposed_doctrine_count: int = 0
    proposed_rules_count: int = 0
    # Live progress (updated periodically by the running session thread).
    current_tick: int = 0
    max_ticks: int = 1000
    # Replay snapshot — set on completion. Frontend fetches it lazily via
    # the existing /evaluation/matches/{id}/replay endpoint by match_id.


@dataclass
class LiveBatchStatus:
    batch_id: str
    settings_id: str
    brain_id: str
    requested_sims: int
    status: str = "running"                       # running|completed|failed
    started_at: str = field(default_factory=_now)
    completed_at: str | None = None
    sessions: list[LiveSessionStatus] = field(default_factory=list)


class LiveArenaService:
    """
    Single in-memory store of Live Arena batches. Thread-safe: a single
    `_lock` guards reads/writes to `_batches`; each session thread updates
    its own LiveSessionStatus via `_with_lock`.
    """

    def __init__(
        self,
        kb: KnowledgeBasePort,
        commander: LiveCommander,
        attacker: LiveAttacker,
        observer: Observer,
    ) -> None:
        self._kb = kb
        self._commander = commander
        self._attacker = attacker
        self._observer = observer
        self._batches: dict[str, LiveBatchStatus] = {}
        self._lock = threading.Lock()
        # Strong refs so background tasks aren't GC'd.
        self._tasks: set[asyncio.Task] = set()

    # ---- Public API ----

    def start_batch(
        self,
        settings: Settings,
        brain_id: str,
        n_sims: int = 3,
        attack_plan_id: str | None = None,
        max_ticks: int = 600,
        decide_interval_ticks: int = 50,
        llm_vs_llm: bool = False,
    ) -> str:
        """
        Kick off a new Live Arena batch. Each session runs in its own
        thread via asyncio.to_thread. Returns batch_id immediately.

        Args:
          n_sims: number of parallel sessions (capped at 5 for safety)
          attack_plan_id: scripted plan to use as the deterministic spine.
            If None and llm_vs_llm=True, an empty plan is used and the
            attacker is purely LLM-driven.
          max_ticks: per-session tick cap (default 600 for live mode —
            shorter than training to keep wall-clock bounded)
          decide_interval_ticks: gate on commander/attacker LLM calls
          llm_vs_llm: if True, no scripted plan; LLM attacker drives.
        """
        if n_sims < 1 or n_sims > 5:
            raise ValueError("n_sims must be between 1 and 5")

        brain = self._kb.brains.get(brain_id)
        if not brain:
            raise ValueError(f"brain {brain_id} not found")

        active_v = self._kb.brain_versions.get(brain.active_version_id) if brain.active_version_id else None
        if not active_v:
            raise ValueError(f"brain {brain_id} has no active version")

        playbook = self._kb.defense_playbooks.get(active_v.playbook_id)
        if not playbook:
            raise ValueError(f"playbook {active_v.playbook_id} missing")

        # Resolve the deterministic spine.
        if llm_vs_llm or not attack_plan_id:
            spine_plan = _empty_attack_plan(settings.settings_id)
        else:
            ap = self._kb.attack_plans.get(attack_plan_id)
            if not ap:
                raise ValueError(f"attack plan {attack_plan_id} not found")
            spine_plan = ap

        # Doctrine + rules snapshot for the commander.
        doctrine = self._kb.doctrine.list_active(settings.settings_id)
        rules = list(active_v.rules)

        batch_id = f"arena-{uuid.uuid4().hex[:10]}"
        batch = LiveBatchStatus(
            batch_id=batch_id,
            settings_id=settings.settings_id,
            brain_id=brain_id,
            requested_sims=n_sims,
        )
        for i in range(n_sims):
            batch.sessions.append(LiveSessionStatus(
                session_id=f"{batch_id}-s{i}",
                batch_id=batch_id,
                sim_index=i,
                settings_id=settings.settings_id,
                brain_id=brain_id,
                brain_version_id=active_v.version_id,
                attack_plan_id=spine_plan.plan_id,
                status="pending",
                started_at=_now(),
                max_ticks=max_ticks,
            ))
        with self._lock:
            self._batches[batch_id] = batch

        # Cap settings.max_ticks just for this run by passing a derived Settings.
        run_settings = _settings_with_max_ticks(settings, max_ticks)

        # Spawn one background task per session. Each task offloads the
        # sync run_simulation call to a thread, so the event loop stays free.
        loop = asyncio.get_event_loop()
        for i, sess in enumerate(batch.sessions):
            task = loop.create_task(self._run_session(
                sess=sess,
                settings=run_settings,
                spine_plan=spine_plan,
                playbook=playbook,
                doctrine=doctrine,
                rules=rules,
                decide_interval_ticks=decide_interval_ticks,
                llm_vs_llm=llm_vs_llm,
            ))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)

        return batch_id

    def get_batch(self, batch_id: str) -> dict | None:
        with self._lock:
            b = self._batches.get(batch_id)
            if not b:
                return None
            return _batch_to_dict(b)

    def list_batches(self) -> list[dict]:
        with self._lock:
            return [_batch_to_dict(b) for b in self._batches.values()]

    def get_session(self, batch_id: str, sim_index: int) -> dict | None:
        with self._lock:
            b = self._batches.get(batch_id)
            if not b or sim_index < 0 or sim_index >= len(b.sessions):
                return None
            return _session_to_dict(b.sessions[sim_index])

    # ---- Internals ----

    async def _run_session(
        self,
        sess: LiveSessionStatus,
        settings: Settings,
        spine_plan: AttackPlan,
        playbook,
        doctrine,
        rules,
        decide_interval_ticks: int,
        llm_vs_llm: bool,
    ) -> None:
        """
        Run one session: build commander+attacker states, kick off the
        sync run_simulation in a thread, persist the MatchResult, and run
        the observer for proposed doctrine + rules.
        """
        with self._lock:
            sess.status = "running"

        try:
            commander_state = self._commander.initialize(
                settings=settings,
                playbook=playbook,
                doctrine=doctrine,
                rules=rules,
                decide_interval_ticks=decide_interval_ticks,
            )
            attacker_state: LiveAttackerState | None = None
            attacker_callable = None
            if llm_vs_llm:
                attacker_state = self._attacker.initialize(
                    settings=settings,
                    decide_interval_ticks=decide_interval_ticks,
                )
                attacker_callable = make_attacker_callable(
                    self._attacker, attacker_state, _build_attacker_view,
                )

            raw_commander = make_commander_callable(self._commander, commander_state)

            # Wrap the commander callable so every tick stamps the session's
            # current_tick — gives the UI a live progress signal without
            # changing the sim engine API. Lock contention is negligible at
            # 5min/tick wall-clock budget.
            def commander_with_progress(tick, sim_state, tick_events):
                with self._lock:
                    sess.current_tick = tick
                return raw_commander(tick, sim_state, tick_events)

            # Run the sim in a thread so the asyncio.run inside our adapters
            # doesn't conflict with the orchestrator's event loop.
            match: MatchResult = await asyncio.to_thread(
                run_simulation,
                settings,
                spine_plan,
                playbook,
                live_commander=commander_with_progress,
                live_attacker=attacker_callable,
            )

            # Stamp brain version + persist.
            match.brain_version_id = sess.brain_version_id
            self._kb.match_results.upsert(match)

            # Observer pass — gather doctrine + rule candidates.
            try:
                report = await self._observer.observe(
                    match,
                    attack_plan_dict=spine_plan.to_dict(),
                    playbook_dict=playbook.to_dict(),
                )
                sess.proposed_doctrine_count = len(report.get("proposed_doctrine") or [])
                sess.proposed_rules_count = len(report.get("proposed_rules") or [])
            except Exception as oe:
                print(f"[live_arena] observer failed for {sess.session_id}: {oe}", flush=True)

            with self._lock:
                sess.status = "completed"
                sess.completed_at = _now()
                sess.match_id = match.match_id
                sess.outcome = match.outcome.value
                sess.fitness_score = match.fitness_score
                sess.casualties = match.metrics.total_civilian_casualties
                sess.commander_cost_usd = commander_state.total_cost_usd
                sess.commander_calls = commander_state.total_llm_calls
                if attacker_state:
                    sess.attacker_cost_usd = attacker_state.total_cost_usd
                    sess.attacker_calls = attacker_state.total_llm_calls
                # Mark batch completion if all sessions done.
                self._maybe_close_batch(sess.batch_id)

        except Exception as e:
            print(f"[live_arena] session {sess.session_id} failed: {e}", flush=True)
            with self._lock:
                sess.status = "failed"
                sess.completed_at = _now()
                sess.error = str(e)
                self._maybe_close_batch(sess.batch_id)

    def _maybe_close_batch(self, batch_id: str) -> None:
        """Caller must already hold _lock."""
        b = self._batches.get(batch_id)
        if not b:
            return
        if all(s.status in ("completed", "failed") for s in b.sessions):
            b.status = (
                "completed"
                if all(s.status == "completed" for s in b.sessions)
                else "failed"
            )
            b.completed_at = _now()


# ===========================================================================
# Helpers
# ===========================================================================

def _empty_attack_plan(settings_id: str) -> AttackPlan:
    return AttackPlan(
        plan_id=f"empty-{uuid.uuid4().hex[:8]}",
        settings_id=settings_id,
        pattern_id=None,
        name="LLM-vs-LLM (empty spine)",
        description="No scripted actions; live LLM attacker drives.",
        source=AttackPlanSource.CUSTOM,
        actions=[],
        created_at=_now(),
    )


def _settings_with_max_ticks(settings: Settings, max_ticks: int) -> Settings:
    """Return a shallow copy of Settings with overridden max_ticks."""
    s = Settings(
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
        is_active=getattr(settings, "is_active", True),
    )
    return s


def _build_attacker_view(defender_view: SimulationState) -> SimulationState:
    """
    Swap POV: the sim engine constructs the defender_state with friendly =
    defender. The attacker callable expects friendly = attacker. Build the
    flipped view here.
    """
    return SimulationState(
        tick=defender_view.tick,
        friendly_aircraft=defender_view.enemy_aircraft,
        enemy_aircraft=defender_view.friendly_aircraft,
        friendly_bases=defender_view.enemy_bases,
        enemy_bases=defender_view.friendly_bases,
        friendly_cities=defender_view.enemy_cities,
        enemy_cities=defender_view.friendly_cities,
        detected_threats=[
            t for t in defender_view.friendly_aircraft if t.is_alive
        ],
    )


def _session_to_dict(s: LiveSessionStatus) -> dict:
    return {
        "session_id": s.session_id,
        "batch_id": s.batch_id,
        "sim_index": s.sim_index,
        "settings_id": s.settings_id,
        "brain_id": s.brain_id,
        "brain_version_id": s.brain_version_id,
        "attack_plan_id": s.attack_plan_id,
        "status": s.status,
        "started_at": s.started_at,
        "completed_at": s.completed_at,
        "error": s.error,
        "match_id": s.match_id,
        "outcome": s.outcome,
        "fitness_score": s.fitness_score,
        "casualties": s.casualties,
        "commander_cost_usd": round(s.commander_cost_usd, 4),
        "attacker_cost_usd": round(s.attacker_cost_usd, 4),
        "commander_calls": s.commander_calls,
        "attacker_calls": s.attacker_calls,
        "proposed_doctrine_count": s.proposed_doctrine_count,
        "proposed_rules_count": s.proposed_rules_count,
        "current_tick": s.current_tick,
        "max_ticks": s.max_ticks,
    }


def _batch_to_dict(b: LiveBatchStatus) -> dict:
    return {
        "batch_id": b.batch_id,
        "settings_id": b.settings_id,
        "brain_id": b.brain_id,
        "requested_sims": b.requested_sims,
        "status": b.status,
        "started_at": b.started_at,
        "completed_at": b.completed_at,
        "sessions": [_session_to_dict(s) for s in b.sessions],
    }
