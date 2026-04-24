from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from src.application.progression_service import (
    compare_versions, leaderboard, progression_for_brain,
)
from src.infrastructure.api.dependencies import (
    get_active_settings_or_bootstrap,
    get_kb,
)


router = APIRouter(prefix="/progression", tags=["progression"])


@router.get("/brains/{brain_id}")
def brain_progression(brain_id: str):
    kb = get_kb()
    data = progression_for_brain(kb, brain_id)
    if data["brain_name"] is None:
        raise HTTPException(404, f"brain {brain_id} not found")
    return data


@router.get("/compare")
def compare(
    brain_version_ids: str = Query(..., description="comma-separated version ids"),
    attack_set_id: str | None = Query(None),
):
    kb = get_kb()
    ids = [s.strip() for s in brain_version_ids.split(",") if s.strip()]
    if not ids:
        raise HTTPException(400, "at least one brain_version_id required")
    return compare_versions(kb, ids, attack_set_id)


@router.get("/leaderboard")
def get_leaderboard():
    settings = get_active_settings_or_bootstrap()
    kb = get_kb()
    rows = leaderboard(kb, settings.settings_id)
    return {"rows": rows}
