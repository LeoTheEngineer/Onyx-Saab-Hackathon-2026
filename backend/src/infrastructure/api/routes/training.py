from __future__ import annotations

from fastapi import APIRouter, HTTPException

from src.application.training_orchestrator import TrainingSaveMode
from src.infrastructure.api.dependencies import (
    get_active_settings_or_bootstrap,
    get_training_orchestrator,
)
from src.infrastructure.api.schemas import StartTrainingRequest, TrainRequest


router = APIRouter(prefix="/training", tags=["training"])


@router.post("/start", deprecated=True)
async def start_training_legacy(req: StartTrainingRequest):
    """
    Legacy entry point: trains a single playbook against a flat list of plan ids.
    Does NOT create a Brain version. Prefer POST /training/train for the brain-
    and attack-set-aware flow.
    """
    settings = get_active_settings_or_bootstrap()
    if not req.attack_plan_ids:
        raise HTTPException(400, "Must provide at least one attack_plan_id")
    orch = get_training_orchestrator()
    job_id = orch.start_legacy_job(
        settings=settings,
        attack_plan_ids=req.attack_plan_ids,
        defense_playbook_id=req.defense_playbook_id,
        extra_playbook_prompt=req.extra_playbook_prompt,
    )
    return {"job_id": job_id, "status": "pending"}


@router.post("/train")
async def train(req: TrainRequest):
    """Brain × Attack-Set training. Produces (or updates) a BrainVersion."""
    settings = get_active_settings_or_bootstrap()
    orch = get_training_orchestrator()
    try:
        job_id = orch.start_job(
            settings=settings,
            brain_id=req.brain_id,
            attack_set_id=req.attack_set_id,
            attack_set_ids=req.attack_set_ids,
            save_mode=TrainingSaveMode(req.save_mode),
            source_version_id=req.source_version_id,
            new_brain_name=req.new_brain_name,
            extra_playbook_prompt=req.extra_playbook_prompt,
        )
    except ValueError as e:
        raise HTTPException(400, str(e))
    job = orch.get_job_status(job_id) or {}
    return {
        "job_id": job_id,
        "brain_id": req.brain_id,
        "attack_set_id": req.attack_set_id,
        "attack_set_ids": req.attack_set_ids,
        "save_mode": req.save_mode,
        "progress_total": job.get("progress_total", 0),
    }


@router.get("/jobs/{job_id}")
def get_job(job_id: str):
    orch = get_training_orchestrator()
    status = orch.get_job_status(job_id)
    if not status:
        raise HTTPException(404, "Job not found")
    return status


@router.post("/jobs/{job_id}/stop")
def stop_job(job_id: str):
    """
    Cancel a running training job. Best-effort: cancels the asyncio task
    if it's still reachable, then unconditionally marks the DB row as
    `cancelled` so the UI updates immediately even for frozen tasks.
    """
    orch = get_training_orchestrator()
    result = orch.stop_job(job_id)
    if not result.get("ok"):
        # 404 if the job didn't exist; 409 if it's already in a terminal
        # state. Both surface a useful message to the UI.
        err = result.get("error", "stop failed")
        if err == "job not found":
            raise HTTPException(404, err)
        raise HTTPException(409, err)
    return result


@router.get("/jobs")
def list_jobs():
    settings = get_active_settings_or_bootstrap()
    orch = get_training_orchestrator()
    return {"jobs": orch.list_jobs(settings.settings_id)}
