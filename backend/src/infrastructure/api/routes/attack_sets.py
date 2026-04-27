from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timezone

from fastapi import APIRouter, HTTPException

from src.domain.value_objects.attack_plan import AttackPlan
from src.domain.value_objects.attack_set import AttackSet, AttackSetSource
from src.infrastructure.api.dependencies import (
    get_active_settings_or_bootstrap,
    get_attack_uc,
    get_kb,
)
from src.infrastructure.api.schemas import (
    AttackSetDetailResponse,
    AttackSetListResponse,
    AttackSetResponse,
    CreateAttackSetRequest,
    GenerateIntoSetRequest,
    UpdateAttackSetRequest,
)


router = APIRouter(prefix="/attack-sets", tags=["attack-sets"])

_MAX_GENERATE_COUNT = 50


# ---------------------------------------------------------------------------
# In-memory generation progress, keyed by set_id.
#
# Survives requests; lost on backend restart. The frontend polls
# /attack-sets/{id}/generate-status to render live progress while plans
# are streamed into the set as each Claude call returns.
# ---------------------------------------------------------------------------

@dataclass
class GenerationState:
    requested: int = 0
    completed: int = 0
    failed: int = 0
    errors: list[str] = field(default_factory=list)
    in_progress: bool = False
    started_at: str = ""
    finished_at: str | None = None
    mode: str = ""

    @property
    def remaining(self) -> int:
        return max(0, self.requested - self.completed - self.failed)


_generation_state: dict[str, GenerationState] = {}
_generation_tasks: set[asyncio.Task] = set()


def _set_to_response(s: AttackSet) -> AttackSetResponse:
    return AttackSetResponse(
        set_id=s.set_id,
        settings_id=s.settings_id,
        name=s.name,
        description=s.description,
        source=s.source.value,
        plan_ids=s.plan_ids,
        plan_count=len(s.plan_ids),
        tags=s.tags,
        generator_prompt=s.generator_prompt,
        created_at=s.created_at,
    )


def _hydrate(s: AttackSet) -> AttackSetDetailResponse:
    kb = get_kb()
    plans: list[AttackPlan] = []
    for pid in s.plan_ids:
        p = kb.attack_plans.get(pid)
        if p is not None:
            plans.append(p)
    return AttackSetDetailResponse(
        **_set_to_response(s).model_dump(),
        plans=[p.to_dict() for p in plans],
    )


def _bump_source_after_generate(s: AttackSet, mode: str) -> None:
    if s.source == AttackSetSource.MANUAL:
        s.source = (
            AttackSetSource.RANDOM if mode == "random"
            else AttackSetSource.AI_GENERATED
        )
        return
    if (
        (s.source == AttackSetSource.RANDOM and mode == "ai")
        or (s.source == AttackSetSource.AI_GENERATED and mode == "random")
    ):
        s.source = AttackSetSource.MIXED


@router.get("", response_model=AttackSetListResponse)
def list_sets() -> AttackSetListResponse:
    settings = get_active_settings_or_bootstrap()
    kb = get_kb()
    sets = kb.attack_sets.list_by_settings(settings.settings_id)
    return AttackSetListResponse(sets=[_set_to_response(s) for s in sets])


@router.post("", response_model=AttackSetResponse)
def create_set(body: CreateAttackSetRequest) -> AttackSetResponse:
    settings = get_active_settings_or_bootstrap()
    kb = get_kb()
    new_set = AttackSet.new(
        settings_id=settings.settings_id,
        name=body.name,
        description=body.description,
        source=AttackSetSource.MANUAL,
    )
    new_set.tags = list(body.tags)
    kb.attack_sets.save(new_set)
    return _set_to_response(new_set)


@router.get("/{set_id}", response_model=AttackSetDetailResponse)
def get_set(set_id: str) -> AttackSetDetailResponse:
    kb = get_kb()
    s = kb.attack_sets.get(set_id)
    if not s:
        raise HTTPException(404, f"attack set {set_id} not found")
    return _hydrate(s)


@router.patch("/{set_id}", response_model=AttackSetResponse)
def update_set(set_id: str, body: UpdateAttackSetRequest) -> AttackSetResponse:
    kb = get_kb()
    s = kb.attack_sets.get(set_id)
    if not s:
        raise HTTPException(404, f"attack set {set_id} not found")
    if body.name is not None:
        s.name = body.name
    if body.description is not None:
        s.description = body.description
    if body.tags is not None:
        s.tags = list(body.tags)
    kb.attack_sets.save(s)
    return _set_to_response(s)


@router.delete("/{set_id}")
def delete_set(set_id: str) -> dict:
    kb = get_kb()
    if not kb.attack_sets.delete(set_id):
        raise HTTPException(404, f"attack set {set_id} not found")
    return {"deleted": set_id}


@router.post("/{set_id}/plans/{plan_id}", response_model=AttackSetResponse)
def add_plan_to_set(set_id: str, plan_id: str) -> AttackSetResponse:
    kb = get_kb()
    s = kb.attack_sets.get(set_id)
    if not s:
        raise HTTPException(404, f"attack set {set_id} not found")
    if not kb.attack_plans.get(plan_id):
        raise HTTPException(404, f"attack plan {plan_id} not found")
    kb.attack_sets.add_plan(set_id, plan_id)
    return _set_to_response(kb.attack_sets.get(set_id))


@router.delete("/{set_id}/plans/{plan_id}", response_model=AttackSetResponse)
def remove_plan_from_set(set_id: str, plan_id: str) -> AttackSetResponse:
    kb = get_kb()
    s = kb.attack_sets.get(set_id)
    if not s:
        raise HTTPException(404, f"attack set {set_id} not found")
    kb.attack_sets.remove_plan(set_id, plan_id)
    return _set_to_response(kb.attack_sets.get(set_id))


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _attach_to_set(set_id: str, plan: AttackPlan) -> None:
    """Tag a plan with set membership and link it to the set. Saves immediately."""
    kb = get_kb()
    tag = f"set:{set_id}"
    if tag not in plan.tags:
        plan.tags = list(plan.tags) + [tag]
        kb.attack_plans.save(plan)
    kb.attack_sets.add_plan(set_id, plan.plan_id)


# Cap concurrent in-flight Anthropic calls per AI batch generation to stay
# under the per-account "concurrent connections" rate limit. Anthropic's
# tier-based limit is well below the global ANTHROPIC_MAX_CONCURRENCY=16,
# so a 10-plan batch firing all 10 at once was triggering 429s. 4 in flight
# at a time gives us plenty of throughput while leaving headroom for
# everything else in the app (training, brain chat, advisor, etc.).
_AI_BATCH_CONCURRENCY = 4


async def _run_ai_generation(
    set_id: str, prompt: str, count: int,
) -> None:
    """
    Background task: fans out N AI generations with bounded concurrency,
    persists each plan AS IT LANDS so the frontend can render plans live.
    Updates _generation_state after each result.
    """
    kb = get_kb()
    state = _generation_state[set_id]
    uc = get_attack_uc()
    settings = kb.settings.get(kb.attack_sets.get(set_id).settings_id)

    sema = asyncio.Semaphore(_AI_BATCH_CONCURRENCY)

    async def gen_one(i: int) -> AttackPlan:
        variation_prompt = (
            prompt
            if count == 1
            else (
                f"{prompt}\n\nVariation {i + 1} of {count}: make this "
                f"meaningfully different from other variations of the same prompt."
            )
        )
        async with sema:
            return await uc.generate_ai(settings, variation_prompt)

    coros = [gen_one(i) for i in range(count)]
    try:
        for fut in asyncio.as_completed(coros):
            try:
                plan: AttackPlan = await fut
                _attach_to_set(set_id, plan)
                state.completed += 1
            except Exception as e:
                state.failed += 1
                msg = str(e)
                state.errors.append(msg)
                # Stdout log for visibility during the demo / debugging.
                # Truncate so noisy LLM responses don't blow up the journal.
                print(
                    f"[attack_sets] generation failure {state.failed}/{count} "
                    f"for set {set_id}: {msg[:300]}",
                    flush=True,
                )
    finally:
        # Reload + finalize set source/prompt now that all are done (or failed)
        s = kb.attack_sets.get(set_id)
        if s is not None:
            _bump_source_after_generate(s, "ai")
            if not s.generator_prompt:
                s.generator_prompt = prompt
            kb.attack_sets.save(s)
        state.in_progress = False
        state.finished_at = _now_iso()
        print(
            f"[attack_sets] generation finished for {set_id}: "
            f"{state.completed} ok, {state.failed} failed (of {state.requested})",
            flush=True,
        )


@router.post("/{set_id}/generate")
async def generate_into_set(
    set_id: str, body: GenerateIntoSetRequest,
) -> dict:
    """
    Random mode runs synchronously (it's instant).
    AI mode kicks off a background task and returns immediately; the frontend
    polls /generate-status and refetches the set to see plans land live.
    """
    kb = get_kb()
    s = kb.attack_sets.get(set_id)
    if not s:
        raise HTTPException(404, f"attack set {set_id} not found")

    settings = kb.settings.get(s.settings_id)
    if not settings:
        raise HTTPException(500, "settings missing for set")

    if body.count < 1:
        raise HTTPException(400, "count must be >= 1")
    if body.count > _MAX_GENERATE_COUNT:
        raise HTTPException(400, f"count must be <= {_MAX_GENERATE_COUNT}")

    uc = get_attack_uc()

    if body.mode == "random":
        seed = body.seed if body.seed is not None else int(
            datetime.now(timezone.utc).timestamp(),
        ) % 100000
        new_plans = uc.generate_random(settings, count=body.count, base_seed=seed)
        for p in new_plans:
            _attach_to_set(set_id, p)
        s = kb.attack_sets.get(set_id)
        _bump_source_after_generate(s, "random")
        kb.attack_sets.save(s)
        return {
            "status": "completed",
            "mode": "random",
            "requested": body.count,
            "completed": len(new_plans),
            "failed": 0,
            "set": _hydrate(kb.attack_sets.get(set_id)).model_dump(),
        }

    if body.mode == "ai":
        if not body.prompt:
            raise HTTPException(400, "prompt required for mode=ai")

        # Refuse to start a second AI job for the same set while one runs.
        existing = _generation_state.get(set_id)
        if existing and existing.in_progress:
            raise HTTPException(
                409,
                f"a generation job is already running for this set "
                f"({existing.completed}/{existing.requested} done)",
            )

        # Initialize state, then schedule the background task and return.
        _generation_state[set_id] = GenerationState(
            requested=body.count,
            in_progress=True,
            started_at=_now_iso(),
            mode="ai",
        )
        task = asyncio.create_task(
            _run_ai_generation(set_id, body.prompt, body.count),
        )
        _generation_tasks.add(task)
        task.add_done_callback(_generation_tasks.discard)

        return {
            "status": "started",
            "mode": "ai",
            "requested": body.count,
            "completed": 0,
            "failed": 0,
            "started_at": _generation_state[set_id].started_at,
        }

    raise HTTPException(400, f"unknown mode: {body.mode}")


@router.get("/{set_id}/generate-status")
def get_generate_status(set_id: str) -> dict:
    """
    Returns current generation progress for a set. If no generation has been
    started for this set in this backend process, returns an idle response.
    """
    kb = get_kb()
    s = kb.attack_sets.get(set_id)
    if not s:
        raise HTTPException(404, f"attack set {set_id} not found")

    state = _generation_state.get(set_id)
    if state is None:
        return {
            "set_id": set_id,
            "in_progress": False,
            "requested": 0,
            "completed": 0,
            "failed": 0,
            "remaining": 0,
            "errors": [],
            "mode": None,
            "started_at": None,
            "finished_at": None,
            "current_plan_count": s.plan_count if hasattr(s, "plan_count") else len(s.plan_ids),
        }
    return {
        "set_id": set_id,
        "in_progress": state.in_progress,
        "requested": state.requested,
        "completed": state.completed,
        "failed": state.failed,
        "remaining": state.remaining,
        "errors": state.errors[:10],   # cap to avoid massive payloads
        "mode": state.mode,
        "started_at": state.started_at,
        "finished_at": state.finished_at,
        "current_plan_count": len(s.plan_ids),
    }
