"""
Progression analytics — pure functions over the KB.

Data relationship:
    MatchResult.brain_version_id  → which Brain/Version played this match
    MatchResult.attack_plan_id    → belongs to N AttackSets (N >= 0)

We group matches into (brain_version_id, attack_set_id) buckets and
summarize each bucket as a scorecard.
"""

from __future__ import annotations

from collections import defaultdict
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from src.domain.ports.knowledge_base import KnowledgeBasePort


def _scorecard_from_summaries(rows: list[dict]) -> dict:
    """
    Like brain_service.build_scorecard but works on the lightweight summary dicts
    returned by SqlMatchResultRepo.list_summary_by_settings — avoids loading
    full event logs (which would blow up response times for any version that
    has played many matches).
    """
    if not rows:
        return {
            "matches": 0,
            "wins": 0,
            "losses": 0,
            "timeouts": 0,
            "win_rate": 0.0,
            "avg_fitness": 0.0,
            "avg_casualties": 0.0,
            "capital_survival_rate": 0.0,
        }
    total = len(rows)
    wins = sum(1 for r in rows if r["outcome"] == "WIN")
    losses = sum(1 for r in rows if r["outcome"] == "LOSS")
    timeouts = sum(1 for r in rows if r["outcome"] == "TIMEOUT")
    return {
        "matches": total,
        "wins": wins,
        "losses": losses,
        "timeouts": timeouts,
        "win_rate": wins / total,
        "avg_fitness": sum(r["fitness_score"] for r in rows) / total,
        "avg_casualties": sum(r.get("total_civilian_casualties", 0) for r in rows) / total,
        "capital_survival_rate": sum(
            1 for r in rows if r.get("capital_survived", False)
        ) / total,
    }


def progression_for_brain(
    kb: "KnowledgeBasePort", brain_id: str,
) -> dict:
    """
    Returns per-version scorecards bucketed by attack set (plus a __global__ key).
    Shape:
      {
        brain_id, brain_name,
        versions: [{version_id, version_number, created_at, notes}, ...],
        attack_sets: [{set_id, name, plan_count}, ...],
        matrix: {version_id: {set_id_or_"__global__": scorecard}}
      }
    """
    brain = kb.brains.get(brain_id)
    if not brain:
        return {
            "brain_id": brain_id,
            "brain_name": None,
            "versions": [],
            "attack_sets": [],
            "matrix": {},
        }

    versions = kb.brain_versions.list_by_brain(brain_id)
    attack_sets = kb.attack_sets.list_by_settings(brain.settings_id)

    # plan_id → [set_id] index (one plan can be in multiple sets)
    plan_to_sets: dict[str, list[str]] = defaultdict(list)
    for s in attack_sets:
        for pid in s.plan_ids:
            plan_to_sets[pid].append(s.set_id)

    # Pull all match aggregation rows for this settings ONCE.
    # `aggregate_for_settings` skips event_log + ORDER BY — fast even on
    # large databases. Bucket by playbook_id, filter per version below.
    all_summaries = kb.match_results.aggregate_for_settings(brain.settings_id)
    by_playbook: dict[str, list[dict]] = defaultdict(list)
    for r in all_summaries:
        by_playbook[r["defense_playbook_id"]].append(r)

    matrix: dict[str, dict[str, dict]] = {}
    for v in versions:
        # Attribute matches to versions via defense_playbook_id alone.
        # See repos.SqlMatchResultRepo.aggregate_for_settings docstring for why.
        version_rows = by_playbook.get(v.playbook_id, [])
        by_set: dict[str, list[dict]] = defaultdict(list)
        for r in version_rows:
            for sid in plan_to_sets.get(r["attack_plan_id"], []):
                by_set[sid].append(r)
        row: dict[str, dict] = {"__global__": _scorecard_from_summaries(version_rows)}
        for sid, rs in by_set.items():
            row[sid] = _scorecard_from_summaries(rs)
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
    Side-by-side scorecards for picked (brain,version) columns.
    Optionally filtered to a single attack set.
    """
    plan_id_filter: set[str] | None = None
    set_name: str | None = "All sets"
    if attack_set_id:
        s = kb.attack_sets.get(attack_set_id)
        if not s:
            return {
                "attack_set_id": attack_set_id,
                "attack_set_name": None,
                "columns": [],
            }
        plan_id_filter = set(s.plan_ids)
        set_name = s.name

    columns: list[dict] = []
    summaries_cache: dict[str, list[dict]] = {}
    for vid in brain_version_ids:
        v = kb.brain_versions.get(vid)
        if not v:
            continue
        brain = kb.brains.get(v.brain_id)
        if v.settings_id not in summaries_cache:
            summaries_cache[v.settings_id] = kb.match_results.aggregate_for_settings(
                v.settings_id,
            )
        rows = [
            r for r in summaries_cache[v.settings_id]
            if r["defense_playbook_id"] == v.playbook_id
        ]
        if plan_id_filter is not None:
            rows = [r for r in rows if r["attack_plan_id"] in plan_id_filter]
        columns.append({
            "version_id": v.version_id,
            "brain_id": v.brain_id,
            "brain_name": brain.name if brain else "(unknown)",
            "version_number": v.version_number,
            "scorecard": _scorecard_from_summaries(rows),
        })

    return {
        "attack_set_id": attack_set_id,
        "attack_set_name": set_name,
        "columns": columns,
    }


def leaderboard(kb: "KnowledgeBasePort", settings_id: str) -> list[dict]:
    """
    One row per brain: best (highest win_rate) version among those with matches.
    Sorted by win_rate desc. Brains with zero matches are omitted.
    """
    out: list[dict] = []
    for b in kb.brains.list_by_settings(settings_id):
        versions = kb.brain_versions.list_by_brain(b.brain_id)
        best_row: dict | None = None
        active_vn: int | None = None
        for v in versions:
            if v.version_id == b.active_version_id:
                active_vn = v.version_number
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
                    "active_version_number": None,  # patched in below
                }
        if best_row:
            best_row["active_version_number"] = active_vn
            out.append(best_row)
    out.sort(key=lambda r: -r["win_rate"])
    return out
