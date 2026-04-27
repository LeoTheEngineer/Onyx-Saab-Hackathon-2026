from __future__ import annotations

from fastapi import APIRouter, HTTPException

from src.domain.value_objects.brain import Brain, BrainStatus, BrainVersion
from src.infrastructure.api.dependencies import (
    get_active_settings_or_bootstrap,
    get_brain_chat,
    get_brain_compressor,
    get_kb,
)
from src.infrastructure.api.schemas import (
    BrainDetailResponse,
    BrainListResponse,
    BrainResponse,
    BrainVersionDetailResponse,
    BrainVersionResponse,
    BranchBrainRequest,
    CreateBrainRequest,
    UpdateBrainRequest,
)


router = APIRouter(prefix="/brains", tags=["brains"])


# --- helpers ---

def _version_to_response(v: BrainVersion, kb) -> BrainVersionResponse:
    pb = kb.defense_playbooks.get(v.playbook_id) if v.playbook_id else None
    rules_dicts = [r.to_dict() for r in v.rules]
    return BrainVersionResponse(
        version_id=v.version_id,
        brain_id=v.brain_id,
        settings_id=v.settings_id,
        version_number=v.version_number,
        playbook_id=v.playbook_id,
        playbook_name=pb.name if pb else "(missing)",
        doctrine_entry_count=len(v.doctrine_entry_ids),
        training_job_id=v.training_job_id,
        parent_version_id=v.parent_version_id,
        notes=v.notes,
        scorecard=v.scorecard,
        rules=rules_dicts,
        rules_count=len(rules_dicts),
        created_at=v.created_at,
    )


def _version_detail_response(v: BrainVersion, kb) -> BrainVersionDetailResponse:
    base = _version_to_response(v, kb).model_dump()
    pb = kb.defense_playbooks.get(v.playbook_id) if v.playbook_id else None
    doctrine_entries = []
    for eid in v.doctrine_entry_ids:
        de = kb.doctrine.get(eid)
        if de:
            doctrine_entries.append(de.to_dict())
    # Lightweight match-id enumeration — avoids loading the full
    # event_log_json blob (which is multi-MB per match) just to count.
    # Cut the brain detail endpoint from ~8s to <50ms.
    if v.playbook_id:
        id_pairs = kb.match_results.list_ids_by_playbook(v.playbook_id)
        match_ids = [
            mid for mid, bvid in id_pairs
            if bvid is None or bvid == v.version_id
        ]
    else:
        match_ids = []
    return BrainVersionDetailResponse(
        **base,
        doctrine_entry_ids=v.doctrine_entry_ids,
        doctrine_entries=doctrine_entries,
        playbook=pb.to_dict() if pb else None,
        match_ids=match_ids,
    )


def _brain_to_response(b: Brain, kb) -> BrainResponse:
    versions = kb.brain_versions.list_by_brain(b.brain_id)
    active_v = kb.brain_versions.get(b.active_version_id) if b.active_version_id else None
    best_win_rate = None
    for v in versions:
        wr = v.scorecard.get("win_rate")
        if wr is not None and (best_win_rate is None or wr > best_win_rate):
            best_win_rate = wr
    return BrainResponse(
        brain_id=b.brain_id,
        settings_id=b.settings_id,
        name=b.name,
        description=b.description,
        active_version_id=b.active_version_id,
        active_version_number=active_v.version_number if active_v else None,
        parent_brain_id=b.parent_brain_id,
        parent_version_id=b.parent_version_id,
        status=b.status.value,
        tags=b.tags,
        total_versions=len(versions),
        best_win_rate=best_win_rate,
        # Inline so the eval/version pickers don't need a follow-up getBrain.
        versions=[_version_to_response(v, kb) for v in versions],
        created_at=b.created_at,
    )


def _brain_detail_response(b: Brain, kb) -> BrainDetailResponse:
    base = _brain_to_response(b, kb).model_dump()
    active_v = kb.brain_versions.get(b.active_version_id) if b.active_version_id else None
    return BrainDetailResponse(
        **base,
        active_version=_version_detail_response(active_v, kb) if active_v else None,
    )


# --- routes ---

@router.get("", response_model=BrainListResponse)
def list_brains(include_archived: bool = False) -> BrainListResponse:
    settings = get_active_settings_or_bootstrap()
    kb = get_kb()
    brains = kb.brains.list_by_settings(settings.settings_id, include_archived=include_archived)
    # Active first, then most-recently-created within each group
    brains_active = sorted(
        [b for b in brains if b.status.value == "active"],
        key=lambda b: b.created_at, reverse=True,
    )
    brains_other = sorted(
        [b for b in brains if b.status.value != "active"],
        key=lambda b: b.created_at, reverse=True,
    )
    return BrainListResponse(
        brains=[_brain_to_response(b, kb) for b in brains_active + brains_other],
    )


@router.post("", response_model=BrainResponse)
def create_brain(body: CreateBrainRequest) -> BrainResponse:
    settings = get_active_settings_or_bootstrap()
    kb = get_kb()
    b = Brain.new(
        settings_id=settings.settings_id,
        name=body.name,
        description=body.description,
    )
    b.tags = list(body.tags)
    kb.brains.save(b)
    return _brain_to_response(b, kb)


@router.get("/{brain_id}", response_model=BrainDetailResponse)
def get_brain(brain_id: str) -> BrainDetailResponse:
    kb = get_kb()
    b = kb.brains.get(brain_id)
    if not b:
        raise HTTPException(404, f"brain {brain_id} not found")
    return _brain_detail_response(b, kb)


@router.patch("/{brain_id}", response_model=BrainResponse)
def update_brain(brain_id: str, body: UpdateBrainRequest) -> BrainResponse:
    kb = get_kb()
    b = kb.brains.get(brain_id)
    if not b:
        raise HTTPException(404, f"brain {brain_id} not found")
    if body.name is not None:
        b.name = body.name
    if body.description is not None:
        b.description = body.description
    if body.tags is not None:
        b.tags = list(body.tags)
    if body.status is not None:
        try:
            b.status = BrainStatus(body.status)
        except ValueError:
            raise HTTPException(400, f"invalid status: {body.status}")
    kb.brains.save(b)
    return _brain_to_response(b, kb)


@router.delete("/{brain_id}")
def delete_brain(brain_id: str) -> dict:
    kb = get_kb()
    versions = kb.brain_versions.list_by_brain(brain_id)
    for v in versions:
        kb.brain_versions.delete(v.version_id)
    if not kb.brains.delete(brain_id):
        raise HTTPException(404, f"brain {brain_id} not found")
    return {"ok": True, "deleted_versions": len(versions)}


@router.post("/branch", response_model=BrainDetailResponse)
def branch_brain(body: BranchBrainRequest) -> BrainDetailResponse:
    kb = get_kb()
    src_brain = kb.brains.get(body.source_brain_id)
    src_version = kb.brain_versions.get(body.source_version_id)
    if not src_brain or not src_version or src_version.brain_id != src_brain.brain_id:
        raise HTTPException(404, "source brain or version not found")

    new_brain = Brain.new(
        settings_id=src_brain.settings_id,
        name=body.new_name,
        description=body.new_description or f"Forked from {src_brain.name}",
        parent_brain_id=src_brain.brain_id,
        parent_version_id=src_version.version_id,
    )
    new_version = BrainVersion.new(
        brain_id=new_brain.brain_id,
        settings_id=new_brain.settings_id,
        version_number=1,
        playbook_id=src_version.playbook_id,
        doctrine_entry_ids=list(src_version.doctrine_entry_ids),
        training_job_id=None,
        parent_version_id=src_version.version_id,
        notes=f"Branched from {src_brain.name} v{src_version.version_number}",
        scorecard={},
    )
    new_brain.active_version_id = new_version.version_id
    new_brain.status = BrainStatus.ACTIVE

    kb.brains.save(new_brain)
    kb.brain_versions.save(new_version)
    return _brain_detail_response(new_brain, kb)


@router.get("/{brain_id}/versions")
def list_versions(brain_id: str) -> dict:
    kb = get_kb()
    b = kb.brains.get(brain_id)
    if not b:
        raise HTTPException(404, f"brain {brain_id} not found")
    versions = kb.brain_versions.list_by_brain(brain_id)
    return {
        "brain_id": brain_id,
        "versions": [_version_to_response(v, kb).model_dump() for v in versions],
    }


@router.get("/{brain_id}/versions/{version_id}", response_model=BrainVersionDetailResponse)
def get_version(brain_id: str, version_id: str) -> BrainVersionDetailResponse:
    kb = get_kb()
    v = kb.brain_versions.get(version_id)
    if not v or v.brain_id != brain_id:
        raise HTTPException(404, "version not found")
    return _version_detail_response(v, kb)


@router.post("/{brain_id}/versions/{version_id}/activate")
def activate_version(brain_id: str, version_id: str) -> dict:
    kb = get_kb()
    if not kb.brains.set_active_version(brain_id, version_id):
        raise HTTPException(
            404,
            "brain or version not found, or version doesn't belong to this brain",
        )
    return {"ok": True, "brain_id": brain_id, "active_version_id": version_id}


@router.get("/{brain_id}/knowledge")
def get_brain_knowledge(brain_id: str) -> dict:
    """
    One-shot "everything this brain knows" bundle for the /knowledge page.

    Returns:
        brain (summary), versions (all), active_version_id,
        doctrine_entries (the active version's snapshot, or [] if empty),
        playbook (active version's playbook, or None),
        matches (all matches played by any version of this brain),
        patterns (attack patterns this brain has faced, with per-brain stats).
    """
    kb = get_kb()
    brain = kb.brains.get(brain_id)
    if not brain:
        raise HTTPException(404, f"brain {brain_id} not found")

    versions = kb.brain_versions.list_by_brain(brain_id)
    active_v = kb.brain_versions.get(brain.active_version_id) if brain.active_version_id else None

    # Doctrine + playbook — take the active version's snapshot
    doctrine_entries = []
    playbook = None
    if active_v:
        playbook = kb.defense_playbooks.get(active_v.playbook_id)
        for eid in active_v.doctrine_entry_ids:
            de = kb.doctrine.get(eid)
            if de:
                doctrine_entries.append(de.to_dict())

    # Matches: pull all matches for this settings, keep only those whose
    # defense_playbook_id belongs to one of this brain's versions.
    brain_playbook_ids = {v.playbook_id for v in versions}
    # Map playbook_id → version_number for display
    pb_to_version: dict[str, int] = {v.playbook_id: v.version_number for v in versions}

    summaries = kb.match_results.aggregate_for_settings(brain.settings_id)
    brain_matches = [
        {
            **r,
            "version_number": pb_to_version.get(r["defense_playbook_id"]),
        }
        for r in summaries
        if r["defense_playbook_id"] in brain_playbook_ids
    ]

    # Patterns: bucket matches by plan.pattern_id, aggregate wins/fitness
    # Fetch plan→pattern map lazily (only for plans this brain actually faced).
    plan_ids = {m["attack_plan_id"] for m in brain_matches}
    plan_to_pattern: dict[str, str | None] = {}
    for pid in plan_ids:
        p = kb.attack_plans.get(pid)
        plan_to_pattern[pid] = p.pattern_id if p else None

    pattern_buckets: dict[str, list[dict]] = {}
    for m in brain_matches:
        pid = plan_to_pattern.get(m["attack_plan_id"])
        if pid:
            pattern_buckets.setdefault(pid, []).append(m)

    patterns = []
    for pid, rows in pattern_buckets.items():
        p = kb.attack_patterns.get(pid)
        if not p:
            continue
        wins = sum(1 for r in rows if r["outcome"] == "WIN")
        best_fitness = max((r["fitness_score"] for r in rows), default=0.0)
        patterns.append({
            "pattern_id": p.pattern_id,
            "canonical_description": p.canonical_description,
            "feature_tags": p.feature_tags,
            "wave_count": p.wave_count,
            "matches_against_brain": len(rows),
            "wins_against_brain": wins,
            "win_rate": wins / len(rows) if rows else 0.0,
            "best_fitness": best_fitness,
        })
    patterns.sort(key=lambda p: -p["matches_against_brain"])

    return {
        "brain": _brain_to_response(brain, kb).model_dump(),
        "versions": [_version_to_response(v, kb).model_dump() for v in versions],
        "active_version_id": brain.active_version_id,
        "doctrine_entries": doctrine_entries,
        "playbook": playbook.to_dict() if playbook else None,
        "matches": brain_matches,
        "patterns": patterns,
    }


@router.post("/{brain_id}/versions/{version_id}/compress")
async def compress_brain_version(brain_id: str, version_id: str) -> dict:
    """
    Idempotent cleanup pass over a brain version's doctrine + rules library.
    Calls the BrainCompressor LLM, applies the proposed removals
    (doctrine entries get marked is_active=False, rules drop from
    BrainVersion.rules). Safe to press repeatedly — clean libraries
    return zero removals.
    """
    kb = get_kb()
    compressor = get_brain_compressor()

    b = kb.brains.get(brain_id)
    if not b:
        raise HTTPException(404, f"brain {brain_id} not found")
    v = kb.brain_versions.get(version_id)
    if not v or v.brain_id != brain_id:
        raise HTTPException(404, "version not found")

    # Active doctrine for this settings — same set the brain consults at
    # playbook generation time.
    doctrine = kb.doctrine.list_active(b.settings_id)

    result = await compressor.compress(v, doctrine)
    if "error" in result:
        return {
            "ok": False,
            "error": result["error"],
            "doctrine_removed": 0,
            "rules_removed": 0,
        }

    # Apply doctrine removals — soft-delete by marking inactive so we keep
    # the lineage for debugging.
    doctrine_removed_ids: list[str] = []
    for r in result["doctrine_to_remove"]:
        eid = r.get("entry_id")
        if not eid:
            continue
        entry = kb.doctrine.get(eid)
        if not entry or not entry.is_active:
            continue
        entry.is_active = False
        kb.doctrine.save(entry)
        doctrine_removed_ids.append(eid)

    # Apply rule removals — drop from BrainVersion.rules in-place and save.
    drop_names = {
        r.get("rule_id") or r.get("name") for r in result["rules_to_remove"]
    }
    drop_names.discard(None)
    rules_removed_names: list[str] = []
    if drop_names:
        kept = []
        for rule in v.rules:
            if rule.name in drop_names:
                rules_removed_names.append(rule.name)
            else:
                kept.append(rule)
        v.rules = kept
        kb.brain_versions.save(v)

    return {
        "ok": True,
        "doctrine_removed": len(doctrine_removed_ids),
        "doctrine_removed_ids": doctrine_removed_ids,
        "rules_removed": len(rules_removed_names),
        "rules_removed_names": rules_removed_names,
        "doctrine_remaining": sum(1 for d in doctrine if d.is_active),
        "rules_remaining": len(v.rules),
    }


@router.post("/{brain_id}/versions/{version_id}/chat")
async def brain_version_chat(brain_id: str, version_id: str, body: dict) -> dict:
    """
    Stateless chat with a brain. The frontend owns conversation history
    and sends the full list each turn (capped server-side at 30 turns).
    Body: {"conversation": [{"role": "user"|"assistant", "content": str}, ...]}
    Returns: {"reply": str, "input_tokens": int, "output_tokens": int,
              "cached_tokens": int, "cost_usd": float}
    """
    kb = get_kb()
    chat = get_brain_chat()

    b = kb.brains.get(brain_id)
    if not b:
        raise HTTPException(404, f"brain {brain_id} not found")
    v = kb.brain_versions.get(version_id)
    if not v or v.brain_id != brain_id:
        raise HTTPException(404, "version not found")

    convo = body.get("conversation") if isinstance(body, dict) else None
    if not isinstance(convo, list) or not convo:
        raise HTTPException(400, "conversation must be a non-empty list")

    settings = kb.settings.get(b.settings_id)
    doctrine = kb.doctrine.list_active(b.settings_id)
    playbook = kb.defense_playbooks.get(v.playbook_id) if v.playbook_id else None

    try:
        reply, resp = await chat.reply(
            brain_name=b.name,
            version=v,
            doctrine=doctrine,
            settings=settings,
            conversation=convo,
            playbook=playbook,
        )
    except ValueError as e:
        raise HTTPException(400, str(e))

    return {
        "reply": reply,
        "input_tokens": resp.input_tokens,
        "output_tokens": resp.output_tokens,
        "cached_tokens": resp.cached_tokens,
        "cost_usd": round(resp.cost_usd, 6),
    }


@router.delete("/{brain_id}/versions/{version_id}")
def delete_version(brain_id: str, version_id: str) -> dict:
    kb = get_kb()
    b = kb.brains.get(brain_id)
    if not b:
        raise HTTPException(404, f"brain {brain_id} not found")
    v = kb.brain_versions.get(version_id)
    if not v or v.brain_id != brain_id:
        raise HTTPException(404, "version not found")
    if b.active_version_id == version_id:
        raise HTTPException(
            400, "cannot delete the active version — activate a different version first",
        )
    if not kb.brain_versions.delete(version_id):
        raise HTTPException(500, "delete failed")
    return {"ok": True, "deleted": version_id}
