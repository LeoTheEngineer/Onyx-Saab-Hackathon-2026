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
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Any

from src.application.brain_service import build_scorecard
from src.domain.ports.knowledge_base import KnowledgeBasePort
from src.domain.services.simulation_engine import run_simulation
from src.domain.value_objects.brain import Brain, BrainStatus, BrainVersion
from src.domain.value_objects.brain_rules import BrainRule
from src.domain.value_objects.doctrine_entry import DoctrineEntry
from src.domain.value_objects.defense_playbook import DefensePlaybook
from src.domain.value_objects.match_result import AITakeaway, MatchResult
from src.domain.value_objects.posture import Posture, ZoneOwner
from src.domain.value_objects.settings import Settings

from src.infrastructure.ai.brain_compressor import BrainCompressor
from src.infrastructure.ai.generators import (
    DefensePlaybookGenerator,
    DoctrineSynthesizer,
    MatchAnalyzer,
)
from src.infrastructure.persistence.database import get_session
from src.infrastructure.persistence.models import TrainingJobModel


# Threshold above which we auto-run the librarian (rule-pruning) pass at
# end-of-training. 25 rules is roughly the point at which we observed
# trigger thrash dominate execution.
LIBRARIAN_RULE_THRESHOLD = 25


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
# Look-up table by job_id so the API can find and cancel a specific
# in-flight job. Cleared via the same done-callback that prunes
# _ACTIVE_TASKS, so stale ids never accumulate.
_JOB_TASKS: dict[str, asyncio.Task] = {}


def _register_job_task(job_id: str, task: asyncio.Task) -> None:
    """Register a freshly-created task in both the strong-ref set and the
    job-id lookup, with a single done-callback that prunes both."""
    _ACTIVE_TASKS.add(task)
    _JOB_TASKS[job_id] = task

    def _on_done(_t: asyncio.Task) -> None:
        _ACTIVE_TASKS.discard(_t)
        # Only pop if this exact task still owns the slot — avoids racing
        # with a re-run that registered a new task under the same id.
        if _JOB_TASKS.get(job_id) is _t:
            _JOB_TASKS.pop(job_id, None)

    task.add_done_callback(_on_done)


def _observer_doctrine_as_takeaways(
    observer_candidates: list[dict],
) -> list[tuple[str, "AITakeaway"]]:
    """
    Adapt observer-proposed doctrine entries into the (match_id, AITakeaway)
    shape the DoctrineSynthesizer expects. This lets observer output go
    through the same dedup / reinforce / supersede pipeline as analyzer
    takeaways — no special-case code paths.
    """
    out: list[tuple[str, AITakeaway]] = []
    for c in observer_candidates:
        mid = c.get("match_id", "")
        principle = c.get("principle_text", "").strip()
        if not principle:
            continue
        tags = list(c.get("applicable_patterns") or [])
        cat = c.get("category")
        if cat:
            tags = [cat] + tags
        out.append((
            mid,
            AITakeaway(
                principle=principle,
                confidence=float(c.get("confidence_score", 0.6)),
                tags=tags,
                supporting_tick_refs=list(c.get("supporting_tick_refs") or []),
            ),
        ))
    return out


def _merge_observer_rules(
    base_rules: list[BrainRule],
    observer_candidates: list[dict],
) -> list[BrainRule]:
    """
    Append observer-proposed rules to the base rules.
    Dedup by `name`: existing names win; observer rules with a
    colliding name get a "-obs-<match_short>" suffix to stay distinct
    without overwriting.

    Observer-proposed rules carry the `mutex_group` field through if the
    observer suggested one — the executor honours it the same as a
    playbook-derived mutex group.
    """
    existing_names = {r.name for r in base_rules}
    merged = list(base_rules)
    for c in observer_candidates:
        name = (c.get("name") or "").strip()
        if not name:
            continue
        if name in existing_names:
            mid = (c.get("match_id") or "").split("-")[-1][:6]
            name = f"{name}-obs-{mid}" if mid else f"{name}-obs"
            if name in existing_names:
                continue
        existing_names.add(name)
        # mutex_group lives in `action` for storage convenience — the
        # executor reads it from the corresponding playbook trigger, but
        # we record it on the rule too so brain_chat can surface it.
        when = dict(c.get("when") or {})
        action = dict(c.get("action") or {})
        if c.get("mutex_group"):
            action["__mutex_group"] = c["mutex_group"]
        merged.append(BrainRule(
            name=name,
            when=when,
            action=action,
            priority=int(c.get("priority", 15)),
            cooldown_ticks=int(c.get("cooldown_ticks", 3)),
            confidence=float(c.get("confidence_score", 0.6)),
            applicable_patterns=list(c.get("applicable_patterns") or []),
            supporting_match_ids=(
                [c["match_id"]] if c.get("match_id") else []
            ),
            source="observer_proposed",
            created_at=_now(),
        ))
    return merged


def _apply_rule_changes(
    prior_rules: list[BrainRule],
    rule_changes: list[dict],
) -> tuple[list[BrainRule], dict[str, int]]:
    """
    Apply observer-proposed modifications to the brain's existing rule
    library BEFORE merging in new additions.

    Supported changes (per OBSERVER_SYSTEM):
      - delete            — drop the rule
      - merge_into        — drop the rule, fold its supporters/conf into target
      - tighten_when      — replace `when`
      - reduce_priority   — lower `priority` to new value
      - raise_priority    — raise `priority` to new value

    Returns (modified_rules, change_counts) where change_counts is a
    {kind: applied} histogram for the training summary.
    """
    by_name: dict[str, BrainRule] = {r.name: r for r in prior_rules}
    deleted: set[str] = set()
    counts: dict[str, int] = {}

    for change in rule_changes or []:
        if not isinstance(change, dict):
            continue
        name = (change.get("name") or "").strip()
        action = (change.get("action") or "").strip()
        target = by_name.get(name)
        if target is None or name in deleted:
            continue

        if action == "delete":
            deleted.add(name)
            counts["delete"] = counts.get("delete", 0) + 1

        elif action == "merge_into":
            into_name = (change.get("into") or "").strip()
            into = by_name.get(into_name)
            if into is None or into_name in deleted:
                continue
            into.supporting_match_ids = list(dict.fromkeys(
                list(into.supporting_match_ids) + list(target.supporting_match_ids)
            ))
            into.confidence = max(into.confidence, target.confidence)
            deleted.add(name)
            counts["merge_into"] = counts.get("merge_into", 0) + 1

        elif action == "tighten_when":
            new_when = change.get("new_when")
            if isinstance(new_when, dict) and new_when:
                target.when = new_when
                counts["tighten_when"] = counts.get("tighten_when", 0) + 1

        elif action == "reduce_priority":
            new_pri = change.get("new_priority")
            if isinstance(new_pri, (int, float)):
                target.priority = int(new_pri)
                counts["reduce_priority"] = counts.get("reduce_priority", 0) + 1

        elif action == "raise_priority":
            new_pri = change.get("new_priority")
            if isinstance(new_pri, (int, float)):
                target.priority = int(new_pri)
                counts["raise_priority"] = counts.get("raise_priority", 0) + 1

    return [r for n, r in by_name.items() if n not in deleted], counts


def _compound_rules(
    prior_rules: list[BrainRule],
    new_playbook_rules: list[BrainRule],
    observer_candidates: list[dict],
    rule_changes: list[dict] | None = None,
) -> tuple[list[BrainRule], dict[str, int]]:
    """
    Knowledge-compounding rule merge with observer-driven CURATION.

    Flow:
      1. Apply `rule_changes` from the observer to the prior library —
         deletions, merges, priority/filter tweaks. This is what makes
         the Observer a curator, not just an adder.
      2. Dedup with new playbook-derived rules — surviving prior wins;
         deleted slots can be filled by new playbook rules with the same
         name (a re-introduction).
      3. Append observer-proposed NEW rules with collision suffixing.

    Returns (final_rules, curation_change_counts).
    """
    modified, counts = _apply_rule_changes(prior_rules, rule_changes or [])
    by_name: dict[str, BrainRule] = {r.name: r for r in modified}
    for r in new_playbook_rules:
        if r.name not in by_name:
            by_name[r.name] = r
    base = list(by_name.values())
    final = _merge_observer_rules(base, observer_candidates)
    return final, counts


def _augment_playbook_from_observer(
    playbook: DefensePlaybook,
    conflict_groups: list[dict],
    posture_suggestions: list[dict],
) -> DefensePlaybook:
    """
    Apply observer-proposed conflict groups (-> mutex_groups) and posture
    suggestions (-> posture.base_floors / zone_owners / commit_budgets)
    to an already-generated playbook.

    Why post-process instead of feeding back through the prompt:
      - Conflict groups + posture suggestions reference SPECIFIC base ids
        and rule names that the LLM may rephrase or drop on regeneration.
      - Doing the merge here keeps the executor truth aligned with what
        the observer actually saw, regardless of LLM drift.

    Returns a NEW DefensePlaybook (preserves dataclass immutability of the
    posture / triggers fields).
    """
    # ---- mutex_groups: union with observer-suggested groups
    existing_groups = [list(g) for g in (playbook.mutex_groups or [])]
    seen_groups: list[set[str]] = [set(g) for g in existing_groups]

    for cg in conflict_groups:
        rules = cg.get("rules") or []
        if not isinstance(rules, list):
            continue
        members = {str(r) for r in rules if isinstance(r, str) and r}
        if len(members) < 2:
            continue
        # If members overlap an existing group, fold into that group;
        # otherwise add as a new group.
        absorbed = False
        for sg in seen_groups:
            if sg & members:
                sg.update(members)
                absorbed = True
                break
        if not absorbed:
            seen_groups.append(members)

    # Trigger names actually present in the playbook — drop any group
    # member the LLM hasn't materialised, so the executor doesn't choke
    # on dangling references.
    real_trigger_names = {t.name for t in playbook.triggers}
    new_groups: list[list[str]] = []
    for sg in seen_groups:
        valid = [n for n in sg if n in real_trigger_names]
        if len(valid) >= 2:
            new_groups.append(sorted(valid))

    # ---- posture: layer suggestions on top of generated posture
    base_floors = dict(playbook.posture.base_floors)
    commit_budgets = dict(playbook.posture.commit_budgets)
    zone_owners_map: dict[str, ZoneOwner] = {
        z.asset_id: z for z in playbook.posture.zone_owners
    }

    for s in posture_suggestions:
        kind = (s.get("type") or "").strip()
        if kind == "base_floor":
            base_id = s.get("base_id")
            value = s.get("value")
            if isinstance(base_id, str) and isinstance(value, (int, float)):
                # Take the MAX of LLM and observer — observer is suggesting
                # the floor that PREVENTED a loss, so be conservative.
                base_floors[base_id] = max(int(value), base_floors.get(base_id, 0))

        elif kind == "commit_budget":
            asset_id = s.get("asset_id")
            value = s.get("value")
            if isinstance(asset_id, str) and isinstance(value, (int, float)):
                # MIN — stricter budget wins (caps over-commitment).
                cur = commit_budgets.get(asset_id)
                commit_budgets[asset_id] = (
                    int(value) if cur is None else min(cur, int(value))
                )

        elif kind == "zone_owner":
            asset_id = s.get("asset_id")
            base_id = s.get("base_id")
            count = s.get("count", 2)
            if isinstance(asset_id, str) and isinstance(base_id, str):
                existing = zone_owners_map.get(asset_id)
                if existing is None:
                    zone_owners_map[asset_id] = ZoneOwner(
                        asset_id=asset_id,
                        base_id=base_id,
                        count=int(count) if isinstance(count, (int, float)) else 2,
                        aircraft_type=s.get("aircraft_type", "combat_plane"),
                        radius_km=float(s.get("radius_km", 80.0)),
                        priority=int(s.get("priority", 50)),
                    )
                # If the asset is already owned, leave the LLM's choice
                # alone — observer suggestion is informational only.

    new_posture = Posture(
        base_floors=base_floors,
        zone_owners=tuple(zone_owners_map.values()),
        commit_budgets=commit_budgets,
    )

    return replace(
        playbook,
        posture=new_posture,
        mutex_groups=new_groups,
    )


def _derive_rules_from_playbook(playbook) -> list[BrainRule]:
    """
    Convert each Trigger in a playbook into a BrainRule. Rules carry the
    same (when, action) semantics as triggers but live on the brain, so
    the Observer LLM can propose additions without regenerating the
    playbook, and the BrainCompressor can prune duplicates later.
    """
    out: list[BrainRule] = []
    for t in playbook.triggers:
        action = dict(t.action or {})
        # Carry the mutex_group through on the rule so brain_chat / future
        # observer calls can see "this rule belongs to group X" without
        # having to re-join against the playbook.
        if t.mutex_group:
            action["__mutex_group"] = t.mutex_group
        out.append(BrainRule(
            name=t.name,
            when=dict(t.when or {}),
            action=action,
            priority=t.priority,
            cooldown_ticks=t.cooldown_ticks,
            confidence=0.7,
            source="playbook_derived",
            created_at=_now(),
        ))
    return out


def _summarize_attack_set(plans: list) -> str:
    """
    Build a compact, cacheable description of the attack mix the defender
    will face. Used to bias playbook generation toward the actual threat.
    """
    if not plans:
        return "(no plans)"

    # Aircraft-type mix across all launch actions
    type_counts: dict[str, int] = {}
    target_kinds: dict[str, int] = {}
    first_launch_ticks: list[int] = []
    last_action_ticks: list[int] = []
    total_actions = 0
    for p in plans:
        launches = [a for a in p.actions if a.type.value == "launch"]
        total_actions += len(p.actions)
        if launches:
            first_launch_ticks.append(min(a.tick for a in launches))
        if p.actions:
            last_action_ticks.append(max(a.tick for a in p.actions))
        for a in p.actions:
            type_counts[a.aircraft_type] = type_counts.get(a.aircraft_type, 0) + (a.count or 1)
            if a.target is not None:
                target_kinds[a.target.type] = target_kinds.get(a.target.type, 0) + 1

    def _fmt(d: dict) -> str:
        return ", ".join(f"{k}:{v}" for k, v in sorted(d.items(), key=lambda kv: -kv[1]))

    avg_first = (
        sum(first_launch_ticks) / len(first_launch_ticks) if first_launch_ticks else 0
    )
    avg_last = (
        sum(last_action_ticks) / len(last_action_ticks) if last_action_ticks else 0
    )
    tempo = (
        "front-loaded" if avg_last < 200
        else "sustained" if avg_last < 600
        else "extended"
    )

    return (
        f"  Plans in set: {len(plans)}, total actions: {total_actions}\n"
        f"  Aircraft-type mix: {_fmt(type_counts) or '(none)'}\n"
        f"  Target types: {_fmt(target_kinds) or '(none)'}\n"
        f"  Tempo: {tempo} (first launch ~t+{avg_first:.0f}, last action ~t+{avg_last:.0f})"
    )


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
        observer=None,
        librarian: BrainCompressor | None = None,
    ) -> None:
        self._kb = kb
        self._pb_gen = playbook_generator
        self._analyzer = match_analyzer
        self._synth = doctrine_synthesizer
        # Observer is optional so unit tests can wire the orchestrator with
        # just a stub KB. If None, training skips observer calls silently.
        self._observer = observer
        # Librarian (= BrainCompressor) auto-runs when the merged rule
        # library exceeds LIBRARIAN_RULE_THRESHOLD. Optional so legacy
        # tests still pass a None and the pass is silently skipped.
        self._librarian = librarian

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
        _register_job_task(job_id, task)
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
        _register_job_task(job_id, task)
        return job_id

    def stop_job(self, job_id: str) -> dict:
        """
        Cancel a running training job.

        Best-effort: calls `task.cancel()` on the asyncio task so the next
        await point raises CancelledError, then unconditionally updates the
        DB row to status="cancelled". Even if the task is unresponsive
        (e.g. wedged in a process-pool sim that won't return), the DB row
        gets stamped so the UI immediately shows the job as terminated.

        Returns a dict with the action taken so the caller can reflect it.
        """
        # Snapshot existing row first — we'll skip cancelling already-final rows.
        session = get_session()
        try:
            m = session.query(TrainingJobModel).get(job_id)
            if not m:
                return {"ok": False, "error": "job not found"}
            current_status = m.status
        finally:
            session.close()

        if current_status in ("completed", "failed", "cancelled"):
            return {
                "ok": False,
                "error": f"job already {current_status}",
                "status": current_status,
            }

        task = _JOB_TASKS.get(job_id)
        task_cancelled = False
        if task and not task.done():
            task.cancel()
            task_cancelled = True

        # Stamp the DB row regardless of whether the task was reachable —
        # important for "frozen" jobs whose tasks may not respond.
        self._update_job_status(
            job_id,
            status="cancelled",
            error_message="cancelled by user",
            completed_at=_now(),
        )

        return {
            "ok": True,
            "status": "cancelled",
            "task_cancelled": task_cancelled,
        }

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
                        attack_plan_dict=plan.to_dict(),
                        playbook_dict=playbook.to_dict(),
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
                # Rank by confidence (most certain first), cap at 30 to keep
                # the synth prompt small and force the model to focus.
                ranked_takeaways = sorted(
                    takeaways_collected,
                    key=lambda pair: -(pair[1].confidence or 0.0),
                )[:30]
                doctrine_updates = await self._synth.synthesize(
                    settings_id=settings.settings_id,
                    existing_doctrine=existing_doctrine,
                    recent_takeaways=ranked_takeaways,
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

        except asyncio.CancelledError:
            # User-initiated stop. stop_job already stamps the DB, but if
            # the task was cancelled some other way (event loop shutdown,
            # parent supervisor) we still want the row to reflect reality.
            # Idempotent re-update of status is safe.
            print(f"[orchestrator] job {job_id} cancelled", flush=True)
            self._update_job_status(
                job_id,
                status="cancelled",
                error_message="cancelled",
                completed_at=_now(),
            )
            # Re-raise so asyncio cooperatively unwinds — tooling expects
            # CancelledError to propagate, never to be silently swallowed.
            raise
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

    async def _run_librarian(
        self,
        derived_rules: list[BrainRule],
        doctrine_ids_now: list[str],
        settings: Settings,
    ) -> dict:
        """
        Call the BrainCompressor (librarian) on the freshly-merged rule
        library and the active doctrine snapshot. Removes duplicates +
        superseded entries identified by the librarian. Idempotent.

        Returns:
          {
            "ran": True,
            "rules_removed": N,
            "doctrine_removed": M,
            "kept_rules": [...],     # caller assigns these as final list
          }
        """
        if self._librarian is None:
            return {
                "ran": False, "rules_removed": 0, "doctrine_removed": 0,
                "kept_rules": list(derived_rules),
            }

        # Build a transient BrainVersion-like view for the librarian.
        # BrainCompressor takes (version, doctrine_entries) — version is
        # only read for its `rules` field, so we hand it a stub.
        from src.domain.value_objects.brain import BrainVersion as _BV
        stub = _BV(
            version_id="__librarian_stub__",
            brain_id="__librarian_stub__",
            settings_id=settings.settings_id,
            version_number=0,
            playbook_id="",
            doctrine_entry_ids=list(doctrine_ids_now),
            training_job_id=None,
            parent_version_id=None,
            notes="",
            scorecard={},
            rules=list(derived_rules),
            created_at=_now(),
        )
        doctrine_entries = []
        for did in doctrine_ids_now:
            de = self._kb.doctrine.get(did)
            if de:
                doctrine_entries.append(de)

        result = await self._librarian.compress(stub, doctrine_entries)
        rules_to_remove = {
            r.get("rule_id") or r.get("name")
            for r in result.get("rules_to_remove", [])
            if isinstance(r, dict)
        }
        doctrine_to_remove = {
            d.get("entry_id")
            for d in result.get("doctrine_to_remove", [])
            if isinstance(d, dict)
        }

        kept = [r for r in derived_rules if r.name not in rules_to_remove]
        # Persist doctrine deletions immediately so the next training run
        # doesn't see them.
        for did in doctrine_to_remove:
            try:
                entry = self._kb.doctrine.get(did)
                if entry:
                    entry.is_active = False
                    self._kb.doctrine.save(entry)
            except Exception:
                continue

        return {
            "ran": True,
            "rules_removed": len(derived_rules) - len(kept),
            "doctrine_removed": len(doctrine_to_remove),
            "kept_rules": kept,
        }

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

    # =====================================================================
    # D4 — within-run iterative refinement
    #
    # When the attack set has >=2 plans, training runs in TWO halves so
    # doctrine learned in the first half can shape the playbook for the
    # second half:
    #
    #   1. Generate playbook A from CURRENT doctrine.
    #   2. Run first half of plans against A. Analyze + observe.
    #   3. Synth doctrine from first-half lessons. APPLY to the live store.
    #   4. Regenerate playbook B from the (now updated) doctrine.
    #   5. Run second half against B. Analyze + observe.
    #   6. Final synth merging takeaways from BOTH halves. APPLY.
    #   7. Save brain version pointing at playbook B (the final one). All
    #      observer rules from both halves get merged onto the version.
    #
    # When the set has 0 or 1 plans, fall back to a single-pass run.
    # =====================================================================

    async def _run_sim_phase(
        self,
        settings: Settings,
        plans: list,
        playbook,
        job_id: str,
        progress_total: int,
        progress_offset: int = 0,
    ) -> tuple[list[MatchResult], dict[str, object]]:
        """Run sims for `plans` against `playbook`. Returns matches + plan map."""
        loop = asyncio.get_running_loop()
        max_workers = max(1, (os.cpu_count() or 4) - 1)
        plan_by_match_id: dict[str, object] = {}
        matches: list[MatchResult] = []

        with ProcessPoolExecutor(max_workers=max_workers) as pool:
            async def run_one(plan_obj):
                m: MatchResult = await loop.run_in_executor(
                    pool, _run_one_sim, (settings, plan_obj, playbook),
                )
                return plan_obj, m

            sim_coros = [run_one(p) for p in plans]
            done = 0
            for coro in asyncio.as_completed(sim_coros):
                plan_obj, m = await coro
                plan_by_match_id[m.match_id] = plan_obj
                matches.append(m)
                done += 1
                self._update_job_status(
                    job_id,
                    progress_current=progress_offset + done,
                    progress_total=progress_total,
                )
        return matches, plan_by_match_id

    async def _analyze_and_observe(
        self,
        matches: list[MatchResult],
        plan_by_match_id: dict[str, object],
        playbook,
        job_id: str,
        progress_total: int,
        progress_offset: int = 0,
        existing_rules: list[BrainRule] | None = None,
    ) -> tuple[
        list[tuple[str, AITakeaway]],
        list[dict],
        list[dict],
        list[dict],
        list[dict],
        list[dict],
    ]:
        """
        Run analyzer (Haiku) + observer (Haiku/Sonnet) on each match in parallel.
        Returns (takeaways, observer_doctrine, observer_rules, rule_changes,
        conflict_groups, posture_suggestions) accumulated across the batch.

        `existing_rules` is the brain's CURRENT rule library — passed to the
        observer so it can curate (delete/merge) instead of only adding.
        """
        takeaways: list[tuple[str, AITakeaway]] = []
        obs_doctrine: list[dict] = []
        obs_rules: list[dict] = []
        rule_changes: list[dict] = []
        conflict_groups: list[dict] = []
        posture_suggestions: list[dict] = []
        done = 0

        async def _per_match(match: MatchResult, plan):
            async def _run_analyzer():
                try:
                    analysis, ts = await self._analyzer.analyze(
                        match, plan.name, playbook.name,
                        attack_plan_dict=plan.to_dict(),
                        playbook_dict=playbook.to_dict(),
                    )
                    match.ai_analysis_text = analysis
                    match.ai_takeaways = ts
                    match.analysis_completed_at = _now()
                    for t in ts:
                        takeaways.append((match.match_id, t))
                except Exception as e:
                    match.ai_analysis_text = f"[Analysis failed: {e}]"

            async def _run_observer():
                if self._observer is None:
                    return
                try:
                    report = await self._observer.observe(
                        match,
                        attack_plan_dict=plan.to_dict(),
                        playbook_dict=playbook.to_dict(),
                        existing_rules=existing_rules,
                        existing_posture=playbook.posture,
                        existing_mutex_groups=playbook.mutex_groups,
                    )
                except Exception as e:
                    print(
                        f"[orchestrator] observer failed for {match.match_id}: {e}",
                        flush=True,
                    )
                    return
                for d in report.get("proposed_doctrine") or []:
                    obs_doctrine.append({"match_id": match.match_id, **d})
                for r in report.get("proposed_rules") or []:
                    obs_rules.append({"match_id": match.match_id, **r})
                for c in report.get("rule_changes") or []:
                    if isinstance(c, dict):
                        rule_changes.append({"match_id": match.match_id, **c})
                for g in report.get("conflict_groups") or []:
                    if isinstance(g, dict):
                        conflict_groups.append({"match_id": match.match_id, **g})
                for p in report.get("posture_suggestions") or []:
                    if isinstance(p, dict):
                        posture_suggestions.append({"match_id": match.match_id, **p})

            await asyncio.gather(_run_analyzer(), _run_observer())

        futs = [
            asyncio.ensure_future(_per_match(m, plan_by_match_id[m.match_id]))
            for m in matches
        ]
        for fut in asyncio.as_completed(futs):
            await fut
            done += 1
            self._update_job_status(
                job_id,
                progress_current=progress_offset + done,
                progress_total=progress_total,
            )
        return (
            takeaways, obs_doctrine, obs_rules,
            rule_changes, conflict_groups, posture_suggestions,
        )

    async def _synth_and_apply(
        self,
        settings: Settings,
        takeaways: list[tuple[str, AITakeaway]],
        observer_doctrine_candidates: list[dict],
    ) -> dict:
        """
        Run the doctrine synthesizer on (analyzer takeaways + observer
        doctrine candidates), then apply additions/reinforcements/
        supersessions to the live doctrine store. Returns the raw synth
        result (or {"error": ...} on failure — never raises).
        """
        try:
            existing = self._kb.doctrine.list_active(settings.settings_id)
            obs_fake = _observer_doctrine_as_takeaways(observer_doctrine_candidates)
            merged = takeaways + obs_fake
            ranked = sorted(
                merged, key=lambda pair: -(pair[1].confidence or 0.0),
            )[:30]
            updates = await self._synth.synthesize(
                settings_id=settings.settings_id,
                existing_doctrine=existing,
                recent_takeaways=ranked,
            )
            self._apply_doctrine_updates(settings.settings_id, updates)
            return updates
        except Exception as e:
            return {"error": str(e)}

    async def _generate_playbook(
        self,
        settings: Settings,
        plans: list,
        config: dict,
        source_playbook,
        save_mode: TrainingSaveMode,
        reuse_id: str | None = None,
    ):
        """
        Generate a fresh DefensePlaybook from the current doctrine + the
        full attack-set's pattern summary. Honors save_mode for playbook id
        reuse. Persists the playbook before returning.
        """
        pattern_summary = _summarize_attack_set(plans)
        playbook = await self._pb_gen.generate(
            settings,
            self._kb.doctrine.list_active(settings.settings_id),
            [],
            config.get("extra_playbook_prompt", ""),
            pattern_summary=pattern_summary,
        )
        if reuse_id:
            playbook.playbook_id = reuse_id
        if source_playbook and save_mode == TrainingSaveMode.OVERWRITE and not reuse_id:
            playbook.playbook_id = source_playbook.playbook_id
            playbook.parent_playbook_id = source_playbook.parent_playbook_id
        elif source_playbook:
            playbook.parent_playbook_id = source_playbook.playbook_id
        self._kb.defense_playbooks.save(playbook)
        return playbook

    async def _run_brain_job(
        self, job_id: str, settings: Settings, config: dict,
    ) -> None:
        """Background execution for the brain/set-aware path with D4 refinement."""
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

            # Resolve plans up-front — pattern summary needs the full set.
            plans = []
            for pid in config["attack_plan_ids"]:
                p = self._kb.attack_plans.get(pid)
                if p is not None:
                    plans.append(p)
            if not plans:
                raise ValueError("attack set resolved to no plans")

            n = len(plans)
            iterative = n >= 2
            half = (n + 1) // 2 if iterative else n
            half1, half2 = (plans[:half], plans[half:]) if iterative else (plans, [])

            # ---- Phase 1: playbook A + first half (or full set if non-iterative)
            playbook_a = await self._generate_playbook(
                settings, plans, config, source_playbook, save_mode,
            )

            self._update_job_status(
                job_id,
                phase=TrainingPhase.SIMULATING.value,
                progress_current=0,
                progress_total=n,
            )
            matches_a, pmap_a = await self._run_sim_phase(
                settings, half1, playbook_a, job_id,
                progress_total=n, progress_offset=0,
            )

            self._update_job_status(
                job_id,
                phase=TrainingPhase.ANALYZING.value,
                progress_current=0,
                progress_total=n,
            )
            # Pass the brain's CURRENT rule library so the observer can
            # curate (delete/merge) instead of only adding.
            prior_rules_for_observer = (
                list(source_version.rules) if source_version else []
            )
            (
                takeaways_a, obs_doc_a, obs_rules_a,
                rule_changes_a, conflict_groups_a, posture_sugs_a,
            ) = await self._analyze_and_observe(
                matches_a, pmap_a, playbook_a, job_id,
                progress_total=n, progress_offset=0,
                existing_rules=prior_rules_for_observer,
            )

            # First-half synth ONLY when iterative — gives the second-half
            # playbook fresh doctrine to consume.
            mid_doctrine_updates: dict = {}
            playbook_b = playbook_a   # default: no regen for non-iterative
            matches_b: list[MatchResult] = []
            pmap_b: dict[str, object] = {}
            takeaways_b: list[tuple[str, AITakeaway]] = []
            obs_doc_b: list[dict] = []
            obs_rules_b: list[dict] = []
            rule_changes_b: list[dict] = []
            conflict_groups_b: list[dict] = []
            posture_sugs_b: list[dict] = []

            if iterative:
                self._update_job_status(
                    job_id,
                    phase=TrainingPhase.SYNTHESIZING.value,
                    progress_current=0,
                    progress_total=0,
                )
                mid_doctrine_updates = await self._synth_and_apply(
                    settings, takeaways_a, obs_doc_a,
                )

                # ---- Phase 2: playbook B (sees updated doctrine)
                # OVERWRITE wants to keep the original playbook_id on the
                # version; we already used it for A. Generate B with a
                # FRESH id so first-half matches and second-half matches
                # remain distinguishable in the match table.
                playbook_b = await self._generate_playbook(
                    settings, plans, config,
                    source_playbook=playbook_a,
                    save_mode=TrainingSaveMode.NEW_VERSION,   # always fresh id for B
                )

                self._update_job_status(
                    job_id,
                    phase=TrainingPhase.SIMULATING.value,
                    progress_current=len(matches_a),
                    progress_total=n,
                )
                matches_b, pmap_b = await self._run_sim_phase(
                    settings, half2, playbook_b, job_id,
                    progress_total=n, progress_offset=len(matches_a),
                )

                self._update_job_status(
                    job_id,
                    phase=TrainingPhase.ANALYZING.value,
                    progress_current=len(matches_a),
                    progress_total=n,
                )
                (
                    takeaways_b, obs_doc_b, obs_rules_b,
                    rule_changes_b, conflict_groups_b, posture_sugs_b,
                ) = await self._analyze_and_observe(
                    matches_b, pmap_b, playbook_b, job_id,
                    progress_total=n, progress_offset=len(matches_a),
                    existing_rules=prior_rules_for_observer,
                )

            # ---- Final synth — merges all takeaways + all observer doctrine.
            self._update_job_status(
                job_id,
                phase=TrainingPhase.SYNTHESIZING.value,
                progress_current=0,
                progress_total=0,
            )
            doctrine_updates = await self._synth_and_apply(
                settings,
                takeaways_a + takeaways_b,
                obs_doc_a + obs_doc_b,
            )

            # Combine results across both halves.
            matches = matches_a + matches_b
            observer_doctrine_candidates = obs_doc_a + obs_doc_b
            observer_rule_candidates = obs_rules_a + obs_rules_b
            observer_rule_changes = rule_changes_a + rule_changes_b
            observer_conflict_groups = conflict_groups_a + conflict_groups_b
            observer_posture_suggestions = posture_sugs_a + posture_sugs_b
            final_playbook = playbook_b   # B if iterative, A otherwise

            # Fold observer-proposed conflict groups + posture suggestions
            # INTO the final playbook. The doctrine pipeline tries to teach
            # the LLM to do this on its own, but observer hints are lossy
            # through doctrine — applying them directly here is the
            # surgical fix.
            final_playbook = _augment_playbook_from_observer(
                final_playbook,
                observer_conflict_groups,
                observer_posture_suggestions,
            )
            # Re-persist the augmented playbook so brain.playbook reflects
            # the executor-truth (zone_owners, base_floors, mutex_groups).
            self._kb.defense_playbooks.save(final_playbook)

            # ---- Finalize: brain version, persist, summary
            self._update_job_status(job_id, phase=TrainingPhase.FINALIZING.value)
            scorecard = build_scorecard(matches)
            doctrine_ids_now = [
                e.entry_id for e in self._kb.doctrine.list_active(settings.settings_id)
            ]
            # Knowledge compounding with curation: prior library + observer
            # rule_changes (delete/merge/tighten/etc.) + new playbook rules
            # + observer additions. The curation step keeps the library
            # from growing monotonically.
            prior_rules = (
                list(source_version.rules) if source_version else []
            )
            new_playbook_rules = _derive_rules_from_playbook(final_playbook)
            derived_rules, curation_counts = _compound_rules(
                prior_rules,
                new_playbook_rules,
                observer_rule_candidates,
                observer_rule_changes,
            )

            # Librarian pass — when the merged library exceeds threshold,
            # call the BrainCompressor to identify duplicate / superseded
            # entries and remove them. Idempotent — clean libraries pass
            # through unchanged.
            librarian_summary: dict[str, Any] = {
                "ran": False,
                "rules_removed": 0,
                "doctrine_removed": 0,
            }
            if (
                self._librarian is not None
                and len(derived_rules) > LIBRARIAN_RULE_THRESHOLD
            ):
                try:
                    librarian_summary = await self._run_librarian(
                        derived_rules, doctrine_ids_now, settings,
                    )
                    derived_rules = librarian_summary.pop("kept_rules")
                except Exception as e:
                    print(f"[orchestrator] librarian failed: {e}", flush=True)
                    librarian_summary = {
                        "ran": False, "error": str(e),
                        "rules_removed": 0, "doctrine_removed": 0,
                    }

            if save_mode == TrainingSaveMode.OVERWRITE:
                v = self._kb.brain_versions.get(source_version.version_id)
                v.playbook_id = final_playbook.playbook_id
                v.doctrine_entry_ids = doctrine_ids_now
                v.scorecard = scorecard
                v.training_job_id = job_id
                v.rules = derived_rules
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
                    playbook_id=final_playbook.playbook_id,
                    doctrine_entry_ids=doctrine_ids_now,
                    training_job_id=job_id,
                    parent_version_id=source_version.version_id if source_version else None,
                    notes="Initial version from fork",
                    scorecard=scorecard,
                    rules=derived_rules,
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
                    playbook_id=final_playbook.playbook_id,
                    doctrine_entry_ids=doctrine_ids_now,
                    training_job_id=job_id,
                    parent_version_id=source_version.version_id if source_version else None,
                    notes=self._summarize_deltas(
                        source_version, len(doctrine_ids_now), doctrine_updates, scorecard,
                    ),
                    scorecard=scorecard,
                    rules=derived_rules,
                )
                self._kb.brain_versions.save(v)
                self._kb.brains.set_active_version(brain.brain_id, v.version_id)
                result_brain_id = brain.brain_id
                result_version_id = v.version_id

            # Stamp brain_version_id on every match. First-half matches keep
            # their original (playbook_a) defense_playbook_id — they're
            # historically valid runs against the pre-refinement playbook.
            for m in matches:
                m.brain_version_id = result_version_id
                self._kb.match_results.upsert(m)
                self._kb.attack_patterns.update_champion(
                    m.pattern_id, m.match_id,
                    m.defense_playbook_id, m.fitness_score,
                )

            summary = {
                "brain_id": result_brain_id,
                "brain_version_id": result_version_id,
                "playbook_id": final_playbook.playbook_id,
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
                "observer": {
                    "doctrine_candidates": len(observer_doctrine_candidates),
                    "rule_candidates": len(observer_rule_candidates),
                    "rules_attached": sum(
                        1 for r in derived_rules if r.source == "observer_proposed"
                    ),
                    # Curation surface — recommendations #2 + #5.
                    "rule_changes_proposed": len(observer_rule_changes),
                    "rule_changes_applied": curation_counts,
                    "conflict_groups_proposed": len(observer_conflict_groups),
                    "posture_suggestions_proposed": len(observer_posture_suggestions),
                },
                "posture": {
                    "base_floors": dict(final_playbook.posture.base_floors),
                    "zone_owners": [z.asset_id for z in final_playbook.posture.zone_owners],
                    "commit_budgets": dict(final_playbook.posture.commit_budgets),
                    "mutex_groups": [list(g) for g in final_playbook.mutex_groups],
                },
                "librarian": {
                    "ran": librarian_summary.get("ran", False),
                    "rules_removed": librarian_summary.get("rules_removed", 0),
                    "doctrine_removed": librarian_summary.get("doctrine_removed", 0),
                },
                "rule_count": len(derived_rules),
                "prior_rule_count": len(prior_rules),
                # D4 — surface that we actually iterated. Useful for the UI
                # and for sanity-checking that the half-split logic ran.
                "iterative_refinement": {
                    "enabled": iterative,
                    "first_half_matches": len(matches_a),
                    "second_half_matches": len(matches_b),
                    "mid_doctrine_additions": len(
                        mid_doctrine_updates.get("additions", []) or []
                    ),
                    "mid_doctrine_reinforcements": len(
                        mid_doctrine_updates.get("reinforcements", []) or []
                    ),
                    "playbook_a_id": playbook_a.playbook_id,
                    "playbook_b_id": (
                        playbook_b.playbook_id if iterative else None
                    ),
                },
            }
            self._update_job_status(
                job_id,
                status="completed",
                phase=TrainingPhase.DONE.value,
                progress_current=len(matches),
                progress_total=len(matches),
                result_summary=summary,
                completed_at=_now(),
                result_brain_version_id=result_version_id,
            )

        except asyncio.CancelledError:
            # User-initiated stop. stop_job already stamps the DB, but if
            # the task was cancelled some other way (event loop shutdown,
            # parent supervisor) we still want the row to reflect reality.
            # Idempotent re-update of status is safe.
            print(f"[orchestrator] job {job_id} cancelled", flush=True)
            self._update_job_status(
                job_id,
                status="cancelled",
                error_message="cancelled",
                completed_at=_now(),
            )
            # Re-raise so asyncio cooperatively unwinds — tooling expects
            # CancelledError to propagate, never to be silently swallowed.
            raise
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
