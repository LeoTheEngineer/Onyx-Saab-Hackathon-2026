"""
Brain helper service. Pure functions used by the training orchestrator,
the brains API, and the migrations.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from src.domain.value_objects.match_result import MatchResult


def build_scorecard(matches: list["MatchResult"]) -> dict:
    """
    Aggregate a list of MatchResult into a flat scorecard dict.
    Used to populate BrainVersion.scorecard at training-completion time.
    """
    if not matches:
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

    wins = sum(1 for m in matches if m.outcome.value == "WIN")
    losses = sum(1 for m in matches if m.outcome.value == "LOSS")
    timeouts = sum(1 for m in matches if m.outcome.value == "TIMEOUT")
    total = len(matches)

    return {
        "matches": total,
        "wins": wins,
        "losses": losses,
        "timeouts": timeouts,
        "win_rate": wins / total,
        "avg_fitness": sum(m.fitness_score for m in matches) / total,
        "avg_casualties": sum(
            m.metrics.total_civilian_casualties for m in matches
        ) / total,
        "capital_survival_rate": sum(
            1 for m in matches if m.metrics.capital_survived
        ) / total,
    }
