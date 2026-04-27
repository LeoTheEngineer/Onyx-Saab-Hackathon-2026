"""
Battle endpoints — slow real-time air-defense session backed by
BattleSessionService. Three frontend "rooms" (REALTIME / 24H / 72H) all
poll the same session via GET /battle/{session_id}.

Endpoints (mounted under /api/v1):
  POST /battle/start
  GET  /battle
  GET  /battle/{session_id}                  ?since_tick=N for incremental
  POST /battle/{session_id}/pick             body: {suggestion_id, index}
  POST /battle/{session_id}/intel            body: {kind, summary}
  POST /battle/{session_id}/recommendations  body: {text}
  POST /battle/{session_id}/pause
  POST /battle/{session_id}/resume
  POST /battle/{session_id}/stop
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from src.infrastructure.api.dependencies import (
    get_active_settings_or_bootstrap,
    get_battle_service,
)


router = APIRouter(prefix="/battle", tags=["battle"])


# -------------------------- request/response shapes --------------------------

class StartBattleRequest(BaseModel):
    brain_id: str
    attack_plan_id: str
    real_seconds_per_tick: float = Field(default=5.0, ge=0.5, le=60.0)
    advisor_interval_seconds: float = Field(default=15.0, ge=5.0, le=300.0)
    max_ticks: int = Field(default=240, ge=10, le=2000)


class PickSuggestionRequest(BaseModel):
    suggestion_id: str
    index: int = Field(ge=0, le=10)


class InjectIntelRequest(BaseModel):
    kind: str
    summary: str


class RecommendationRequest(BaseModel):
    text: str


# ---------------------------------- routes -----------------------------------

@router.post("/start")
async def start_battle(body: StartBattleRequest) -> dict:
    # async so the service can pick up the FastAPI event loop for its
    # background task (mirrors live_arena.start_live_arena).
    settings = get_active_settings_or_bootstrap()
    svc = get_battle_service()
    try:
        session_id = svc.start_session(
            settings=settings,
            brain_id=body.brain_id,
            attack_plan_id=body.attack_plan_id,
            real_seconds_per_tick=body.real_seconds_per_tick,
            advisor_interval_seconds=body.advisor_interval_seconds,
            max_ticks=body.max_ticks,
        )
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"session_id": session_id}


@router.get("")
def list_battles() -> dict:
    svc = get_battle_service()
    return {"sessions": svc.list_sessions()}


@router.get("/{session_id}")
def get_battle(session_id: str, since_tick: int = -1) -> dict:
    svc = get_battle_service()
    payload = svc.get_session(session_id, since_tick=since_tick)
    if payload is None:
        raise HTTPException(404, f"battle session {session_id} not found")
    return payload


@router.post("/{session_id}/pick")
def pick_suggestion(session_id: str, body: PickSuggestionRequest) -> dict:
    svc = get_battle_service()
    try:
        return svc.pick_suggestion(session_id, body.suggestion_id, body.index)
    except KeyError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(400, str(e))


@router.post("/{session_id}/intel")
def inject_intel(session_id: str, body: InjectIntelRequest) -> dict:
    svc = get_battle_service()
    try:
        return svc.inject_intel(session_id, body.kind, body.summary)
    except KeyError as e:
        raise HTTPException(404, str(e))


@router.post("/{session_id}/recommendations")
def add_recommendation(session_id: str, body: RecommendationRequest) -> dict:
    svc = get_battle_service()
    try:
        return svc.add_recommendation_24h(session_id, body.text)
    except KeyError as e:
        raise HTTPException(404, str(e))


@router.post("/{session_id}/pause")
def pause_battle(session_id: str) -> dict:
    svc = get_battle_service()
    try:
        return svc.pause(session_id)
    except KeyError as e:
        raise HTTPException(404, str(e))


@router.post("/{session_id}/resume")
def resume_battle(session_id: str) -> dict:
    svc = get_battle_service()
    try:
        return svc.resume(session_id)
    except KeyError as e:
        raise HTTPException(404, str(e))


@router.post("/{session_id}/stop")
def stop_battle(session_id: str) -> dict:
    svc = get_battle_service()
    try:
        return svc.stop(session_id)
    except KeyError as e:
        raise HTTPException(404, str(e))
