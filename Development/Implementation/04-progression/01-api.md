# 01 — API

## Aggregation service

Create `backend/src/application/progression_service.py`:

```python
"""
Progression analytics \u2014 pure functions over the KB.

The key data relationship is:
    MatchResult.brain_version_id  \u2192 which Brain/Version played this match
    MatchResult.attack_plan_id    \u2192 belongs to N AttackSets (N >= 0)

We group matches into (brain_version_id, attack_set_id) buckets and
summarize each bucket with a scorecard.
"""
from __future__ import annotations

from collections import defaultdict
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from src.domain.ports.knowledge_base import KnowledgeBasePort
    from src.domain.value_objects.match_result import MatchResult


def _scorecard(matches: list["MatchResult"]) -> dict:
    from src.application.brain_service import build_scorecard
    return build_scorecard(matches)


def progression_for_brain(
    kb: "KnowledgeBasePort", brain_id: str,
) -> dict:
    """
    Returns:
    {
      "brain_id": "...",
      "brain_name": "...",
      "versions": [
        {"version_id": "...", "version_number": 1, "created_at": "..."}, ...
      ],
      "attack_sets": [
        {"set_id": "...", "name": "...", "plan_count": 12}, ...
      ],
      "matrix": {
        "<version_id>": {
          "<set_id>": {"matches": 8, "wins": 5, "win_rate": 0.625, ...},
          "__global__": {"matches": 30, "wins": 18, "win_rate": 0.6, ...}
        },
        ...
      }
    }
    """
    brain = kb.brains.get(brain_id)
    if not brain:
        return {"brain_id": brain_id, "brain_name": None, "versions": [],
                "attack_sets": [], "matrix": {}}

    versions = kb.brain_versions.list_by_brain(brain_id)
    attack_sets = kb.attack_sets.list_by_settings(brain.settings_id)

    # Build plan_id \u2192 [set_id] index once
    plan_to_sets: dict[str, list[str]] = defaultdict(list)
    for s in attack_sets:
        for pid in s.plan_ids:
            plan_to_sets[pid].append(s.set_id)

    matrix: dict[str, dict[str, dict]] = {}
    for v in versions:
        by_set: dict[str, list[MatchResult]] = defaultdict(list)
        all_matches: list[MatchResult] = []
        # Pull matches by playbook \u2014 Feature 3 ensures brain_version_id is set
        for m in kb.match_results.list_by_playbook(v.playbook_id):
            # If brain_version_id exists and matches this version, prefer that as filter
            if m.brain_version_id and m.brain_version_id != v.version_id:
                continue
            all_matches.append(m)
            for sid in plan_to_sets.get(m.attack_plan_id, []):
                by_set[sid].append(m)
        row: dict[str, dict] = {"__global__": _scorecard(all_matches)}
        for sid, ms in by_set.items():
            row[sid] = _scorecard(ms)
        matrix[v.version_id] = row

    return {
        "brain_id": brain.brain_id,
        "brain_name": brain.name,
        "versions": [
            {
                "version_id": v.version_id,
                "version_number": v.version_number,
                "created_at": v.created_at,
                "notes": v.notes,
            }
            for v in versions
        ],
        "attack_sets": [
            {"set_id": s.set_id, "name": s.name, "plan_count": len(s.plan_ids)}
            for s in attack_sets
        ],
        "matrix": matrix,
    }


def compare_versions(
    kb: "KnowledgeBasePort",
    brain_version_ids: list[str],
    attack_set_id: str | None,
) -> dict:
    """
    Returns:
    {
      "attack_set_id": "..." | None,
      "attack_set_name": "..." | "All sets",
      "columns": [
        {
          "version_id": "...", "brain_id": "...", "brain_name": "...",
          "version_number": 3, "scorecard": {...}
        }, ...
      ]
    }

    If attack_set_id is None, scores are global (all matches played by the version).
    """
    plan_id_filter: set[str] | None = None
    set_name = "All sets"
    if attack_set_id:
        s = kb.attack_sets.get(attack_set_id)
        if not s:
            return {"attack_set_id": attack_set_id, "attack_set_name": None, "columns": []}
        plan_id_filter = set(s.plan_ids)
        set_name = s.name

    columns: list[dict] = []
    for vid in brain_version_ids:
        v = kb.brain_versions.get(vid)
        if not v:
            continue
        brain = kb.brains.get(v.brain_id)
        matches = kb.match_results.list_by_playbook(v.playbook_id)
        matches = [m for m in matches
                   if (m.brain_version_id is None or m.brain_version_id == v.version_id)]
        if plan_id_filter is not None:
            matches = [m for m in matches if m.attack_plan_id in plan_id_filter]
        columns.append({
            "version_id": v.version_id,
            "brain_id": v.brain_id,
            "brain_name": brain.name if brain else "(unknown)",
            "version_number": v.version_number,
            "scorecard": _scorecard(matches),
        })

    return {
        "attack_set_id": attack_set_id,
        "attack_set_name": set_name,
        "columns": columns,
    }


def leaderboard(kb: "KnowledgeBasePort", settings_id: str) -> list[dict]:
    """
    Returns a list of {brain_id, brain_name, best_version_number, win_rate,
    matches, total_versions} sorted by best win_rate desc.
    """
    out: list[dict] = []
    for b in kb.brains.list_by_settings(settings_id):
        versions = kb.brain_versions.list_by_brain(b.brain_id)
        best_row: dict | None = None
        for v in versions:
            wr = v.scorecard.get("win_rate")
            matches = v.scorecard.get("matches", 0)
            if wr is None or matches == 0:
                continue
            if best_row is None or wr > best_row["win_rate"]:
                best_row = {
                    "brain_id": b.brain_id,
                    "brain_name": b.name,
                    "best_version_number": v.version_number,
                    "win_rate": wr,
                    "matches": matches,
                    "total_versions": len(versions),
                    "active_version_number": next(
                        (x.version_number for x in versions if x.version_id == b.active_version_id),
                        None,
                    ),
                }
        if best_row:
            out.append(best_row)
    out.sort(key=lambda r: -r["win_rate"])
    return out
```

## Schemas

Add to `backend/src/infrastructure/api/schemas.py`:

```python
class ProgressionVersionInfo(BaseModel):
    version_id: str
    version_number: int
    created_at: str
    notes: str


class ProgressionSetInfo(BaseModel):
    set_id: str
    name: str
    plan_count: int


class BrainProgressionResponse(BaseModel):
    brain_id: str
    brain_name: str | None
    versions: list[ProgressionVersionInfo]
    attack_sets: list[ProgressionSetInfo]
    # matrix[version_id][set_id OR "__global__"] = scorecard dict
    matrix: dict[str, dict[str, dict]]


class CompareColumn(BaseModel):
    version_id: str
    brain_id: str
    brain_name: str
    version_number: int
    scorecard: dict


class CompareResponse(BaseModel):
    attack_set_id: str | None
    attack_set_name: str | None
    columns: list[CompareColumn]


class LeaderboardRow(BaseModel):
    brain_id: str
    brain_name: str
    best_version_number: int
    active_version_number: int | None
    win_rate: float
    matches: int
    total_versions: int


class LeaderboardResponse(BaseModel):
    rows: list[LeaderboardRow]
```

## Routes

Create `backend/src/infrastructure/api/routes/progression.py`:

```python
from fastapi import APIRouter, Depends, HTTPException, Query

from src.application.progression_service import (
    compare_versions, leaderboard, progression_for_brain,
)
from src.domain.ports.knowledge_base import KnowledgeBasePort
from src.infrastructure.api.dependencies import get_kb
from src.infrastructure.api.schemas import (
    BrainProgressionResponse, CompareResponse, LeaderboardResponse,
)

router = APIRouter(prefix="/api/v1/progression", tags=["progression"])


@router.get("/brains/{brain_id}", response_model=BrainProgressionResponse)
def get_brain_progression(
    brain_id: str, kb: KnowledgeBasePort = Depends(get_kb),
) -> BrainProgressionResponse:
    data = progression_for_brain(kb, brain_id)
    if data["brain_name"] is None:
        raise HTTPException(404, f"brain {brain_id} not found")
    return BrainProgressionResponse(**data)


@router.get("/compare", response_model=CompareResponse)
def get_compare(
    brain_version_ids: str = Query(..., description="comma-separated version ids"),
    attack_set_id: str | None = Query(None),
    kb: KnowledgeBasePort = Depends(get_kb),
) -> CompareResponse:
    ids = [s.strip() for s in brain_version_ids.split(",") if s.strip()]
    if not ids:
        raise HTTPException(400, "at least one brain_version_id required")
    return CompareResponse(**compare_versions(kb, ids, attack_set_id))


@router.get("/leaderboard", response_model=LeaderboardResponse)
def get_leaderboard(kb: KnowledgeBasePort = Depends(get_kb)) -> LeaderboardResponse:
    settings = kb.settings.get_active()
    if not settings:
        return LeaderboardResponse(rows=[])
    rows = leaderboard(kb, settings.settings_id)
    return LeaderboardResponse(rows=rows)
```

Wire in `main.py`:

```python
from src.infrastructure.api.routes import progression
app.include_router(progression.router)
```

## Frontend API client

Add to `frontend/src/lib/api.ts`:

```typescript
export interface ProgressionVersionInfo {
  version_id: string;
  version_number: number;
  created_at: string;
  notes: string;
}

export interface ProgressionSetInfo {
  set_id: string;
  name: string;
  plan_count: number;
}

export interface BrainProgression {
  brain_id: string;
  brain_name: string | null;
  versions: ProgressionVersionInfo[];
  attack_sets: ProgressionSetInfo[];
  matrix: Record<string, Record<string, BrainScorecard>>;
}

export interface CompareColumn {
  version_id: string;
  brain_id: string;
  brain_name: string;
  version_number: number;
  scorecard: BrainScorecard;
}

export interface CompareResponse {
  attack_set_id: string | null;
  attack_set_name: string | null;
  columns: CompareColumn[];
}

export interface LeaderboardRow {
  brain_id: string;
  brain_name: string;
  best_version_number: number;
  active_version_number: number | null;
  win_rate: number;
  matches: number;
  total_versions: number;
}

export async function getBrainProgression(brainId: string): Promise<BrainProgression> {
  const r = await fetch(`${API_BASE}/progression/brains/${brainId}`);
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

export async function compareVersions(
  versionIds: string[], attackSetId?: string,
): Promise<CompareResponse> {
  const p = new URLSearchParams({ brain_version_ids: versionIds.join(",") });
  if (attackSetId) p.set("attack_set_id", attackSetId);
  const r = await fetch(`${API_BASE}/progression/compare?${p}`);
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

export async function getLeaderboard(): Promise<{ rows: LeaderboardRow[] }> {
  const r = await fetch(`${API_BASE}/progression/leaderboard`);
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}
```

## Smoke test

```bash
BRAIN_ID=$(curl -s http://localhost:8000/api/v1/brains | jq -r '.brains[0].brain_id')

curl -s "http://localhost:8000/api/v1/progression/brains/$BRAIN_ID" \
  | jq '{name: .brain_name, versions: (.versions | length), sets: (.attack_sets | length), matrix_keys: (.matrix | keys | length)}'

curl -s "http://localhost:8000/api/v1/progression/leaderboard" \
  | jq '.rows[] | {brain_name, win_rate, best_version_number}'
```

Expected: brain progression returns numbers matching what you see in /brains; leaderboard lists brains sorted by win rate.
