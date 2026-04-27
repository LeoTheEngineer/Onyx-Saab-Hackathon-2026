"""
Live Arena API — start a parallel batch of LLM-augmented sims, poll
status, fetch per-session details. Replays come back through the
existing /evaluation/matches/{match_id}/replay endpoint once a session
completes (it stamps the match into the same DB).
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from src.infrastructure.api.dependencies import (
    get_active_settings_or_bootstrap,
    get_live_arena_service,
)


router = APIRouter(prefix="/live-arena", tags=["live-arena"])


class StartLiveArenaRequest(BaseModel):
    brain_id: str
    n_sims: int = Field(default=3, ge=1, le=5)
    attack_plan_id: str | None = None
    max_ticks: int = Field(default=600, ge=50, le=1000)
    decide_interval_ticks: int = Field(default=50, ge=10, le=200)
    llm_vs_llm: bool = False


class StartLiveArenaResponse(BaseModel):
    batch_id: str
    n_sims: int


@router.post("/start", response_model=StartLiveArenaResponse)
async def start_live_arena(req: StartLiveArenaRequest) -> StartLiveArenaResponse:
    settings = get_active_settings_or_bootstrap()
    svc = get_live_arena_service()
    try:
        batch_id = svc.start_batch(
            settings=settings,
            brain_id=req.brain_id,
            n_sims=req.n_sims,
            attack_plan_id=req.attack_plan_id,
            max_ticks=req.max_ticks,
            decide_interval_ticks=req.decide_interval_ticks,
            llm_vs_llm=req.llm_vs_llm,
        )
    except ValueError as e:
        raise HTTPException(400, str(e))
    return StartLiveArenaResponse(batch_id=batch_id, n_sims=req.n_sims)


@router.get("")
def list_live_arena_batches() -> dict:
    return {"batches": get_live_arena_service().list_batches()}


@router.get("/{batch_id}")
def get_live_arena_batch(batch_id: str) -> dict:
    b = get_live_arena_service().get_batch(batch_id)
    if not b:
        raise HTTPException(404, f"batch {batch_id} not found")
    return b


@router.get("/{batch_id}/sessions/{sim_index}")
def get_live_arena_session(batch_id: str, sim_index: int) -> dict:
    s = get_live_arena_service().get_session(batch_id, sim_index)
    if not s:
        raise HTTPException(404, "session not found")
    return s
