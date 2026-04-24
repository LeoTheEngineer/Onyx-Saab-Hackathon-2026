"""
Training orchestrator. Generates (or reuses) a defense playbook, runs it
against a batch of attack plans, analyzes each match, synthesizes doctrine.

Designed to run as a background asyncio task; progress reported via callback.
"""

from __future__ import annotations

import asyncio
import json
import os
import uuid
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone

from src.application.brain_service import build_scorecard
from src.domain.ports.knowledge_base import KnowledgeBasePort
from src.domain.services.simulation_engine import run_simulation
from src.domain.value_objects.brain import Brain, BrainStatus, BrainVersion
from src.domain.value_objects.doctrine_entry import DoctrineEntry
from src.domain.value_objects.match_result import AITakeaway, MatchResult
from src.domain.value_objects.settings import Settings

from src.infrastructure.ai.generators import (
    DefensePlaybookGenerator,
    DoctrineSynthesizer,
    MatchAnalyzer,
)
from src.infrastructure.persistence.database import get_session
from src.infrastructure.persistence.models import TrainingJobModel


from enum import Enum


class TrainingSaveMode(str, Enum):
    NEW_VERSION = "new_version"
    OVERWRITE = "overwrite"
    FORK_BRAIN = "fork_brain"


class TrainingPhase(str, Enum):
    SIMULATING = "simulating"     # progress_current/total = sims completed
    ANALYZING = "analyzing"       # progress_current/total = analyses completed
    SYNTHESIZING = "synthesizing" # no numeric progress (single LLM call)
    FINALIZING = "finalizing"     # DB writes + brain version creation
    DONE = "done"                 # only persisted right before status="completed"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# Keep strong references so background tasks aren't garbage-collected.
_ACTIVE_TASKS: set[asyncio.Task] = set()


def _run_one_sim(args: tuple) -> MatchResult:
    """Module-level worker for ProcessPoolExecutor. Must be picklable.

    Runs a single deterministic simulation. Pure — no DB, no LLM, no I/O.
    """
    settings, attack_plan, defense_playbook = args
    return run_simulation(
        settings=settings,
        attack_plan=attack_plan,
        defense_playbook=defense_playbook,
    )


@dataclass
class TrainingJobStatus:
    job_id: str
    settings_id: str
    status: str                       # "running" | "completed" | "failed"
    progress_current: int
    progress_total: int
    matches_created: list[str] = field(default_factory=list)
    playbook_id: str | None = None
    doctrine_updates: dict = field(default_factory=dict)
    error: str | None = None
    started_at: str = ""
    completed_at: str | None = None


class TrainingOrchestrator:
    def __init__(
        self,
        kb: KnowledgeBasePort,
        playbook_generator: DefensePlaybookGenerator,
        match_analyzer: MatchAnalyzer,
        doctrine_synthesizer: DoctrineSynthesizer,
    ) -> None:
        self._kb = kb
        self._pb_gen = playbook_generator
        self._analyzer = match_analyzer
        self._synth = doctrine_synthesizer

    def start_legacy_job(
        self,
        settings: Settings,
        attack_plan_ids: list[str],
        defense_playbook_id: str | None = None,
        extra_playbook_prompt: str = "",
    ) -> str:
        """
        DEPRECATED: pre-Brains training entry point.
        Kept so the older Training UI path (a flat list of plan ids + an optional
        playbook id) still works. Does NOT create a BrainVersion; the resulting
        playbook is unowned.
        """
        job_id = f"job-{uuid.uuid4().hex[:8]}"
        config = {
            "settings_id": settings.settings_id,
            "attack_plan_ids": attack_plan_ids,
            "defense_playbook_id": defense_playbook_id,
            "extra_playbook_prompt": extra_playbook_prompt,
        }
        session = get_session()
        try:
            session.add(TrainingJobModel(
                job_id=job_id,
                settings_id=settings.settings_id,
                status="pending",
                progress_current=0,
                progress_total=len(attack_plan_ids),
                config_json=json.dumps(config),
                started_at=_now(),
            ))
            session.commit()
        finally:
            session.close()

        task = asyncio.create_task(self._run_job(job_id, settings, config))
        _ACTIVE_TASKS.add(task)
        task.add_done_callback(_ACTIVE_TASKS.discard)
        return job_id

    def start_job(
        self,
        settings: Settings,
        brain_id: str,
        attack_set_id: str | None = None,
        *,
        attack_set_ids: list[str] | None = None,
        save_mode: TrainingSaveMode = TrainingSaveMode.NEW_VERSION,
        source_version_id: str | None = None,
        new_brain_name: str | None = None,
        extra_playbook_prompt: str = "",
    ) -> str:
        """
        Brain/Set-aware entry point. Validates inputs, persists a job row, and
        schedules background execution.

        Accepts either:
          - attack_set_id (single set — legacy single-set training), OR
          - attack_set_ids (one or more sets — plan ids are unioned)
        """
        brain = self._kb.brains.get(brain_id)
        if not brain:
            raise ValueError(f"brain {brain_id} not found")

        # Normalize to a list of set ids
        set_ids: list[str]
        if attack_set_ids:
            set_ids = list(attack_set_ids)
        elif attack_set_id:
            set_ids = [attack_set_id]
        else:
            raise ValueError("must provide attack_set_id or attack_set_ids")

        if not set_ids:
            raise ValueError("at least one attack set is required")

        # Resolve and union plan ids, dedup preserving order
        seen: set[str] = set()
        plan_ids: list[str] = []
        resolved_sets = []
        for sid in set_ids:
            s = self._kb.attack_sets.get(sid)
            if not s:
                raise ValueError(f"attack set {sid} not found")
            resolved_sets.append(s)
            for pid in s.plan_ids:
                if pid not in seen:
                    seen.add(pid)
                    plan_ids.append(pid)

        if not plan_ids:
            raise ValueError(
                f"no plans across selected set(s): {', '.join(set_ids)}"
            )

        if save_mode == TrainingSaveMode.OVERWRITE:
            if not source_version_id and not brain.active_version_id:
                raise ValueError(
                    "overwrite mode requires a source version (or an active version on the brain)",
                )
        if save_mode == TrainingSaveMode.FORK_BRAIN and not (new_brain_name or "").strip():
            raise ValueError("fork_brain mode requires new_brain_name")

        effective_source_version_id = source_version_id or brain.active_version_id

        # For persistence, store the first set id in the dedicated column (for
        # backward-compat listing UIs) and stash the full list in config_json.
        primary_set_id = set_ids[0]

        job_id = f"job-{uuid.uuid4().hex[:8]}"
        config = {
            "settings_id": settings.settings_id,
            "brain_id": brain_id,
            "attack_set_id": primary_set_id,
            "attack_set_ids": set_ids,
            "save_mode": save_mode.value,
            "source_version_id": effective_source_version_id,
            "new_brain_name": new_brain_name,
            "extra_playbook_prompt": extra_playbook_prompt,
            "attack_plan_ids": plan_ids,   # unioned snapshot at start
        }

        session = get_session()
        try:
            session.add(TrainingJobModel(
                job_id=job_id,
                settings_id=settings.settings_id,
                status="pending",
                progress_current=0,
                progress_total=len(plan_ids),
                config_json=json.dumps(config),
                started_at=_now(),
                brain_id=brain_id,
                source_version_id=effective_source_version_id,
                attack_set_id=primary_set_id,
                save_mode=save_mode.value,
            ))
            session.commit()
        finally:
            session.close()

        task = asyncio.create_task(self._run_brain_job(job_id, settings, config))
        _ACTIVE_TASKS.add(task)
        task.add_done_callback(_ACTIVE_TASKS.discard)
        return job_id

    def get_job_status(self, job_id: str) -> dict | None:
        session = get_session()
        try:
            m = session.query(TrainingJobModel).get(job_id)
            if not m:
                return None
            return {
                "job_id": m.job_id,
                "settings_id": m.settings_id,
                "status": m.status,
                "phase": m.phase,
                "progress_current": m.progress_current,
                "progress_total": m.progress_total,
                "config": json.loads(m.config_json),
                "result_summary": json.loads(m.result_summary_json) if m.result_summary_json else None,
                "started_at": m.started_at,
                "completed_at": m.completed_at,
                "error": m.error_message,
                "brain_id": m.brain_id,
                "source_version_id": m.source_version_id,
                "attack_set_id": m.attack_set_id,
                "result_brain_version_id": m.result_brain_version_id,
                "save_mode": m.save_mode,
            }
        finally:
            session.close()

    def list_jobs(self, settings_id: str | None = None) -> list[dict]:
        session = get_session()
        try:
            q = session.query(TrainingJobModel)
            if settings_id:
                q = q.filter_by(settings_id=settings_id)
            rows = q.order_by(TrainingJobModel.started_at.desc()).limit(50).all()
            return [
                {
                    "job_id": m.job_id,
                    "settings_id": m.settings_id,
                    "status": m.status,
                    "phase": m.phase,
                    "progress_current": m.progress_current,
                    "progress_total": m.progress_total,
                    "started_at": m.started_at,
                    "completed_at": m.completed_at,
                    "brain_id": m.brain_id,
                    "source_version_id": m.source_version_id,
                    "attack_set_id": m.attack_set_id,
                    "result_brain_version_id": m.result_brain_version_id,
                    "save_mode": m.save_mode,
                    "result_summary": (
                        json.loads(m.result_summary_json) if m.result_summary_json else None
                    ),
                }
                for m in rows
            ]
        finally:
            session.close()

    async def _run_job(
        self, job_id: str, settings: Settings, config: dict,
    ) -> None:
        """Background execution."""
        self._update_job_status(job_id, status="running")

        try:
            # 1. Get or generate the playbook
            playbook_id = config.get("defense_playbook_id")
            if playbook_id:
                playbook = self._kb.defense_playbooks.get(playbook_id)
                if not playbook:
                    raise ValueError(f"Playbook {playbook_id} not found")
            else:
                # Generate new playbook from current doctrine
                playbook = await self._pb_gen.generate(
                    settings,
                    self._kb.doctrine.list_active(settings.settings_id),
                    [],
                    config.get("extra_playbook_prompt", ""),
                )
                self._kb.defense_playbooks.save(playbook)

            # 2. Pre-fetch all attack plans (DB in main process only)
            attack_plan_ids = config["attack_plan_ids"]
            plans = []
            for plan_id in attack_plan_ids:
                plan = self._kb.attack_plans.get(plan_id)
                if plan:
                    plans.append(plan)
            if not plans:
                raise ValueError("No valid attack plans found")

            # 3. Run simulations in parallel across N CPU cores
            loop = asyncio.get_running_loop()
            max_workers = max(1, (os.cpu_count() or 4) - 1)
            sim_args = [(settings, p, playbook) for p in plans]
            plan_by_match_id: dict[str, object] = {}

            matches: list[MatchResult] = []
            takeaways_collected: list[tuple[str, AITakeaway]] = []

            with ProcessPoolExecutor(max_workers=max_workers) as pool:
                futures = [
                    loop.run_in_executor(pool, _run_one_sim, args)
                    for args in sim_args
                ]
                # Collect as they complete — update progress + kick off analysis
                completed = 0
                for i, fut in enumerate(futures):
                    match: MatchResult = await fut
                    # Map back to the plan that produced this match
                    plan = plans[i]
                    plan_by_match_id[match.match_id] = plan
                    matches.append(match)
                    completed += 1
                    self._update_job_status(job_id, progress_current=completed)

            # 4. Analyze all matches in parallel (LLM calls async-gathered)
            async def _analyze(match: MatchResult, plan) -> None:
                try:
                    analysis, takeaways = await self._analyzer.analyze(
                        match, plan.name, playbook.name,
                    )
                    match.ai_analysis_text = analysis
                    match.ai_takeaways = takeaways
                    match.analysis_completed_at = _now()
                    for t in takeaways:
                        takeaways_collected.append((match.match_id, t))
                except Exception as e:
                    match.ai_analysis_text = f"[Analysis failed: {e}]"

            await asyncio.gather(*[
                _analyze(m, plan_by_match_id[m.match_id]) for m in matches
            ])

            # 5. Persist match results + update champion pointers
            for match in matches:
                self._kb.match_results.upsert(match)
                self._kb.attack_patterns.update_champion(
                    match.pattern_id,
                    match.match_id,
                    match.defense_playbook_id,
                    match.fitness_score,
                )

            # 6. Synthesize doctrine updates
            doctrine_updates = {}
            try:
                existing_doctrine = self._kb.doctrine.list_active(settings.settings_id)
                doctrine_updates = await self._synth.synthesize(
                    settings_id=settings.settings_id,
                    existing_doctrine=existing_doctrine,
                    recent_takeaways=takeaways_collected[:50],
                )
                self._apply_doctrine_updates(
                    settings.settings_id,
                    doctrine_updates,
                )
            except Exception as e:
                doctrine_updates = {"error": str(e)}

            # 7. Complete job
            summary = {
                "playbook_id": playbook.playbook_id,
                "matches_created": [m.match_id for m in matches],
                "total_matches": len(matches),
                "wins": sum(1 for m in matches if m.outcome.value == "WIN"),
                "losses": sum(1 for m in matches if m.outcome.value == "LOSS"),
                "timeouts": sum(1 for m in matches if m.outcome.value == "TIMEOUT"),
                "avg_fitness": (
                    sum(m.fitness_score for m in matches) / len(matches)
                    if matches else 0.0
                ),
                "doctrine_updates": {
                    "additions": len(doctrine_updates.get("additions", [])),
                    "reinforcements": len(doctrine_updates.get("reinforcements", [])),
                    "supersessions": len(doctrine_updates.get("supersessions", [])),
                },
            }
            self._update_job_status(
                job_id,
                status="completed",
                result_summary=summary,
                completed_at=_now(),
            )

        except Exception as e:
            import traceback
            tb = traceback.format_exc()
            print(f"[orchestrator] job {job_id} failed: {e}\n{tb}", flush=True)
            self._update_job_status(
                job_id,
                status="failed",
                error_message=f"{e}\n{tb[-1500:]}",
                completed_at=_now(),
            )

    def _apply_doctrine_updates(self, settings_id: str, updates: dict) -> None:
        for add in updates.get("additions", []):
            entry = DoctrineEntry(
                entry_id=f"doc-{uuid.uuid4().hex[:8]}",
                settings_id=settings_id,
                category=add.get("category", "general"),
                principle_text=add.get("principle_text", ""),
                trigger_conditions=add.get("trigger_conditions", {}),
                supporting_match_ids=add.get("supporting_match_ids", []),
                confidence_score=add.get("confidence_score", 0.5),
                version=1,
                is_active=True,
                created_at=_now(),
                updated_at=_now(),
            )
            self._kb.doctrine.save(entry)

        for reinforcement in updates.get("reinforcements", []):
            entry = self._kb.doctrine.get(reinforcement.get("entry_id", ""))
            if entry:
                entry.supporting_match_ids.extend(
                    reinforcement.get("new_supporting_match_ids", [])
                )
                if "new_confidence" in reinforcement:
                    entry.confidence_score = reinforcement["new_confidence"]
                entry.updated_at = _now()
                self._kb.doctrine.save(entry)

        for supersession in updates.get("supersessions", []):
            old_id = supersession.get("old_entry_id")
            if not old_id:
                continue
            old_entry = self._kb.doctrine.get(old_id)
            if not old_entry:
                continue
            new_entry = DoctrineEntry(
                entry_id=f"doc-{uuid.uuid4().hex[:8]}",
                settings_id=settings_id,
                category=old_entry.category,
                principle_text=supersession.get("new_principle_text", old_entry.principle_text),
                trigger_conditions=supersession.get("new_trigger_conditions", {}),
                supporting_match_ids=[],
                confidence_score=0.6,
                version=old_entry.version + 1,
                parent_entry_id=old_id,
                is_active=True,
                created_at=_now(),
                updated_at=_now(),
            )
            self._kb.doctrine.supersede(old_id, new_entry)

    def _update_job_status(
        self,
        job_id: str,
        status: str | None = None,
        progress_current: int | None = None,
        progress_total: int | None = None,
        result_summary: dict | None = None,
        completed_at: str | None = None,
        error_message: str | None = None,
        result_brain_version_id: str | None = None,
        phase: str | None = None,
    ) -> None:
        session = get_session()
        try:
            m = session.query(TrainingJobModel).get(job_id)
            if not m:
                return
            if status:
                m.status = status
            if progress_current is not None:
                m.progress_current = progress_current
            if progress_total is not None:
                m.progress_total = progress_total
            if result_summary is not None:
                m.result_summary_json = json.dumps(result_summary)
            if completed_at is not None:
                m.completed_at = completed_at
            if error_message is not None:
                m.error_message = error_message
            if result_brain_version_id is not None:
                m.result_brain_version_id = result_brain_version_id
            if phase is not None:
                m.phase = phase
            session.commit()
        finally:
            session.close()

    # ===================================================================
    # Brain/Set-aware job runner (Feature 3)
    # ===================================================================

    @staticmethod
    def _summarize_deltas(
        source_version: BrainVersion | None,
        new_doctrine_count: int,
        doctrine_updates: dict,
        new_scorecard: dict,
    ) -> str:
        """Short, human-readable note attached to a freshly created BrainVersion."""
        if source_version is None:
            return "initial version"
        parts: list[str] = []
        d_doc = new_doctrine_count - len(source_version.doctrine_entry_ids)
        if d_doc:
            parts.append(f"{'+' if d_doc > 0 else ''}{d_doc} doctrine")
        wr_old = source_version.scorecard.get("win_rate")
        wr_new = new_scorecard.get("win_rate")
        if wr_old is not None and wr_new is not None:
            d = round((wr_new - wr_old) * 100)
            if d:
                parts.append(f"{'+' if d > 0 else ''}{d}% win rate")
        adds = len(doctrine_updates.get("additions", []) or [])
        sups = len(doctrine_updates.get("supersessions", []) or [])
        if (not parts) and (adds or sups):
            if adds:
                parts.append(f"+{adds} principles")
            if sups:
                parts.append(f"{sups} superseded")
        return ", ".join(parts) if parts else "retrained, no measurable delta"

    async def _run_brain_job(
        self, job_id: str, settings: Settings, config: dict,
    ) -> None:
        """Background execution for the brain/set-aware path."""
        self._update_job_status(job_id, status="running")

        try:
            brain_id: str = config["brain_id"]
            save_mode = TrainingSaveMode(config["save_mode"])
            source_version_id: str | None = config.get("source_version_id")

            brain = self._kb.brains.get(brain_id)
            if not brain:
                raise ValueError(f"brain {brain_id} disappeared mid-job")

            source_version: BrainVersion | None = (
                self._kb.brain_versions.get(source_version_id)
                if source_version_id else None
            )
            source_playbook = (
                self._kb.defense_playbooks.get(source_version.playbook_id)
                if source_version else None
            )

            # 1. Generate a fresh playbook from current doctrine.
            new_playbook = await self._pb_gen.generate(
                settings,
                self._kb.doctrine.list_active(settings.settings_id),
                [],
                config.get("extra_playbook_prompt", ""),
            )
            if source_playbook and save_mode == TrainingSaveMode.OVERWRITE:
                # Reuse the source playbook_id so the version row keeps pointing at it.
                new_playbook.playbook_id = source_playbook.playbook_id
                new_playbook.parent_playbook_id = source_playbook.parent_playbook_id
            elif source_playbook:
                new_playbook.parent_playbook_id = source_playbook.playbook_id
            self._kb.defense_playbooks.save(new_playbook)

            # 2. Resolve attack plans (snapshot taken at job start).
            plans = []
            for pid in config["attack_plan_ids"]:
                p = self._kb.attack_plans.get(pid)
                if p is not None:
                    plans.append(p)
            if not plans:
                raise ValueError("attack set resolved to no plans")

            # 3. Parallel simulations — progress ticks up in completion order.
            self._update_job_status(
                job_id,
                phase=TrainingPhase.SIMULATING.value,
                progress_current=0,
                progress_total=len(plans),
            )
            loop = asyncio.get_running_loop()
            max_workers = max(1, (os.cpu_count() or 4) - 1)
            plan_by_match_id: dict[str, object] = {}
            matches: list[MatchResult] = []

            with ProcessPoolExecutor(max_workers=max_workers) as pool:
                # Wrap each sim in an async coroutine that returns (plan, match)
                # so as_completed gives us the plan back without dict lookups
                # (as_completed yields its own wrapper, not the original futures).
                async def run_one(plan_obj):
                    m: MatchResult = await loop.run_in_executor(
                        pool, _run_one_sim, (settings, plan_obj, new_playbook),
                    )
                    return plan_obj, m

                sim_coros = [run_one(p) for p in plans]
                completed_count = 0
                for coro in asyncio.as_completed(sim_coros):
                    plan_obj, m = await coro
                    plan_by_match_id[m.match_id] = plan_obj
                    matches.append(m)
                    completed_count += 1
                    self._update_job_status(
                        job_id, progress_current=completed_count,
                    )

            # 4. LLM analysis — also progress live via as_completed.
            self._update_job_status(
                job_id,
                phase=TrainingPhase.ANALYZING.value,
                progress_current=0,
                progress_total=len(matches),
            )
            takeaways_collected: list[tuple[str, AITakeaway]] = []
            analyses_done = 0

            async def _analyze(match: MatchResult, plan) -> MatchResult:
                try:
                    analysis, takeaways = await self._analyzer.analyze(
                        match, plan.name, new_playbook.name,
                    )
                    match.ai_analysis_text = analysis
                    match.ai_takeaways = takeaways
                    match.analysis_completed_at = _now()
                    for t in takeaways:
                        takeaways_collected.append((match.match_id, t))
                except Exception as e:
                    match.ai_analysis_text = f"[Analysis failed: {e}]"
                return match

            analysis_futures = [
                asyncio.ensure_future(_analyze(m, plan_by_match_id[m.match_id]))
                for m in matches
            ]
            for fut in asyncio.as_completed(analysis_futures):
                await fut
                analyses_done += 1
                self._update_job_status(job_id, progress_current=analyses_done)

            # 5. Doctrine synthesis — single LLM call, no numeric progress.
            self._update_job_status(
                job_id,
                phase=TrainingPhase.SYNTHESIZING.value,
                progress_current=0,
                progress_total=0,
            )
            doctrine_updates = {}
            try:
                existing_doctrine = self._kb.doctrine.list_active(settings.settings_id)
                doctrine_updates = await self._synth.synthesize(
                    settings_id=settings.settings_id,
                    existing_doctrine=existing_doctrine,
                    recent_takeaways=takeaways_collected[:50],
                )
                self._apply_doctrine_updates(settings.settings_id, doctrine_updates)
            except Exception as e:
                doctrine_updates = {"error": str(e)}

            # 6. Resolve target brain version (DB writes).
            self._update_job_status(
                job_id, phase=TrainingPhase.FINALIZING.value,
            )
            scorecard = build_scorecard(matches)
            doctrine_ids_now = [
                e.entry_id for e in self._kb.doctrine.list_active(settings.settings_id)
            ]

            if save_mode == TrainingSaveMode.OVERWRITE:
                v = self._kb.brain_versions.get(source_version.version_id)
                v.playbook_id = new_playbook.playbook_id
                v.doctrine_entry_ids = doctrine_ids_now
                v.scorecard = scorecard
                v.training_job_id = job_id
                v.notes = self._summarize_deltas(
                    source_version, len(doctrine_ids_now), doctrine_updates, scorecard,
                )
                self._kb.brain_versions.save(v)
                result_brain_id = brain.brain_id
                result_version_id = v.version_id

            elif save_mode == TrainingSaveMode.FORK_BRAIN:
                new_brain = Brain.new(
                    settings_id=settings.settings_id,
                    name=config["new_brain_name"],
                    description=f"Forked from {brain.name} at {_now()}",
                    parent_brain_id=brain.brain_id,
                    parent_version_id=source_version.version_id if source_version else None,
                )
                self._kb.brains.save(new_brain)
                v = BrainVersion.new(
                    brain_id=new_brain.brain_id,
                    settings_id=settings.settings_id,
                    version_number=1,
                    playbook_id=new_playbook.playbook_id,
                    doctrine_entry_ids=doctrine_ids_now,
                    training_job_id=job_id,
                    parent_version_id=source_version.version_id if source_version else None,
                    notes="Initial version from fork",
                    scorecard=scorecard,
                )
                self._kb.brain_versions.save(v)
                self._kb.brains.set_active_version(new_brain.brain_id, v.version_id)
                result_brain_id = new_brain.brain_id
                result_version_id = v.version_id

            else:  # NEW_VERSION (default)
                version_number = self._kb.brain_versions.next_version_number(brain.brain_id)
                v = BrainVersion.new(
                    brain_id=brain.brain_id,
                    settings_id=settings.settings_id,
                    version_number=version_number,
                    playbook_id=new_playbook.playbook_id,
                    doctrine_entry_ids=doctrine_ids_now,
                    training_job_id=job_id,
                    parent_version_id=source_version.version_id if source_version else None,
                    notes=self._summarize_deltas(
                        source_version, len(doctrine_ids_now), doctrine_updates, scorecard,
                    ),
                    scorecard=scorecard,
                )
                self._kb.brain_versions.save(v)
                self._kb.brains.set_active_version(brain.brain_id, v.version_id)
                result_brain_id = brain.brain_id
                result_version_id = v.version_id

            # 7. Stamp brain_version_id onto each match row + champion update.
            for m in matches:
                m.brain_version_id = result_version_id
                self._kb.match_results.upsert(m)
                self._kb.attack_patterns.update_champion(
                    m.pattern_id, m.match_id,
                    m.defense_playbook_id, m.fitness_score,
                )

            # 8. Job summary.
            summary = {
                "brain_id": result_brain_id,
                "brain_version_id": result_version_id,
                "playbook_id": new_playbook.playbook_id,
                "matches_created": [m.match_id for m in matches],
                "total_matches": len(matches),
                "wins": sum(1 for m in matches if m.outcome.value == "WIN"),
                "losses": sum(1 for m in matches if m.outcome.value == "LOSS"),
                "timeouts": sum(1 for m in matches if m.outcome.value == "TIMEOUT"),
                "avg_fitness": (
                    sum(m.fitness_score for m in matches) / len(matches)
                    if matches else 0.0
                ),
                "scorecard": scorecard,
                "prev_scorecard": source_version.scorecard if source_version else None,
                "doctrine_updates": {
                    "additions": len(doctrine_updates.get("additions", []) or []),
                    "reinforcements": len(doctrine_updates.get("reinforcements", []) or []),
                    "supersessions": len(doctrine_updates.get("supersessions", []) or []),
                },
            }
            self._update_job_status(
                job_id,
                status="completed",
                phase=TrainingPhase.DONE.value,
                # Restore the original sim count on the bar so the completed
                # row reads "8/8" naturally, not "0/0" from the synth phase.
                progress_current=len(matches),
                progress_total=len(matches),
                result_summary=summary,
                completed_at=_now(),
                result_brain_version_id=result_version_id,
            )

        except Exception as e:
            import traceback
            tb = traceback.format_exc()
            print(f"[orchestrator] job {job_id} failed: {e}\n{tb}", flush=True)
            self._update_job_status(
                job_id,
                status="failed",
                error_message=f"{e}\n{tb[-1500:]}",
                completed_at=_now(),
            )
