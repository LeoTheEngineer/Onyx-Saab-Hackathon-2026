"""
Observer — end-of-sim curator + analyst.

Given one completed simulation PLUS the brain's current rule library and
posture, the Observer:
  - Splits the event log into an ACTIONS feed (launches, RTBs, trigger
    fires, LLM commands) and a RESULTS feed (engagements, kills, damage,
    civilian casualties, deterrence outcomes).
  - Calls the OBSERVER_SYSTEM prompt with both feeds, the plan + playbook
    structures, the brain's current rule library, and final metrics.
  - Returns a curation packet:
        - proposed_doctrine[]    (additions, same as before)
        - proposed_rules[]       (NEW additions only — must justify against
                                  what the library already has)
        - rule_changes[]         (delete / merge_into / tighten_when /
                                  reduce_priority / raise_priority)
        - conflict_groups[]      (mutex hints to fold into mutex_groups)
        - posture_suggestions[]  (base_floor / zone_owner / commit_budget)

The Observer is no longer a pure proposer — it's a curator. Net rule
churn should trend toward zero or negative across training runs.

Separate from MatchAnalyzer:
  - MatchAnalyzer → human-facing narrative + loose takeaways (Haiku, cheap)
  - Observer     → structured curator output (Sonnet/Haiku) once per sim end
"""

from __future__ import annotations

import json
from typing import Any

from src.domain.ports.llm_agent import LLMAgentPort, LLMMessage
from src.domain.value_objects.brain_rules import BrainRule
from src.domain.value_objects.match_result import MatchResult
from src.domain.value_objects.posture import Posture

from .prompts import OBSERVER_SYSTEM


# Event categorisation — ACTIONS are decisions, RESULTS are outcomes.
_ACTION_TYPES = {
    "launch",
    "rtb",
    "landed",
    "playbook_trigger_fired",
    "standing_order_maintained",
    "llm_command",
    "llm_playbook_patch",
    "pilot_reflex",
}

_RESULT_TYPES = {
    "engagement",
    "aircraft_destroyed",
    "aircraft_damaged",
    "weapons_delivered",
    "civilian_casualties",
    "parked_aircraft_destroyed",
    "launch_disabled",
    "launch_capacity_reduced",
    "refuel_rate_reduced",
    "location_destroyed",
    "casualty_multiplier_increased",
}


class Observer:
    """End-of-sim curator. Produces structured changes to doctrine + rules."""

    def __init__(self, agent: LLMAgentPort) -> None:
        self._agent = agent

    async def observe(
        self,
        match: MatchResult,
        attack_plan_dict: dict | None = None,
        playbook_dict: dict | None = None,
        existing_rules: list[BrainRule] | None = None,
        existing_posture: Posture | None = None,
        existing_mutex_groups: list[list[str]] | None = None,
    ) -> dict[str, Any]:
        """
        Run one observer call over a completed match. Returns a dict with:
          - one_line_summary: str
          - key_events: list[{tick, description, category}]
          - proposed_doctrine: list[{category, principle_text, ...}]
          - proposed_rules: list[{name, when, action, priority, ...}]
          - rule_changes: list[{name, action: delete|merge_into|...}]
          - conflict_groups: list[{rules, suggested_group, reason}]
          - posture_suggestions: list[{type, ...}]

        On LLM failure, returns empty candidates — training MUST NOT fail
        just because the observer hiccups on one match.
        """
        actions, results = _split_event_log(match.event_log)

        # Cacheable context — plan + playbook + rule library are stable
        # within a training batch, so consecutive observer calls in the
        # same run hit the cache.
        ctx_parts: list[str] = []
        if attack_plan_dict:
            ctx_parts.append(
                "ATTACK PLAN STRUCTURE:\n"
                + json.dumps(attack_plan_dict, indent=2, default=str)[:4000]
            )
        if playbook_dict:
            ctx_parts.append(
                "DEFENSE PLAYBOOK STRUCTURE:\n"
                + json.dumps(playbook_dict, indent=2, default=str)[:4000]
            )
        if existing_rules is not None:
            ctx_parts.append(_format_rule_library(existing_rules))
        if existing_posture is not None:
            ctx_parts.append(_format_posture(existing_posture, existing_mutex_groups or []))

        context_block = "\n\n".join(ctx_parts) if ctx_parts else ""

        user_msg = f"""Match outcome: {match.outcome.value}
Fitness score: {match.fitness_score:.2f}

Final metrics:
{json.dumps(match.metrics.to_dict(), indent=2)}

ACTIONS feed ({len(actions)} events, may be trimmed):
{json.dumps(actions, indent=2, default=str)[:8000]}

RESULTS feed ({len(results)} events, may be trimmed):
{json.dumps(results, indent=2, default=str)[:8000]}

Produce your curation sheet per the output schema. Remember: net rule
churn should be negative or zero. Justify every addition against the
existing library."""

        messages: list[LLMMessage] = []
        if context_block:
            messages.append(LLMMessage(role="user", content=context_block, cacheable=True))
        messages.append(LLMMessage(role="user", content=user_msg))

        try:
            parsed, _resp = await self._agent.call_json(
                system_prompt=OBSERVER_SYSTEM,
                messages=messages,
                max_tokens=2000,
                temperature=0.4,
            )
        except Exception as e:
            return {
                "one_line_summary": f"[observer failed: {e}]",
                "key_events": [],
                "proposed_doctrine": [],
                "proposed_rules": [],
                "rule_changes": [],
                "conflict_groups": [],
                "posture_suggestions": [],
            }

        # Shape-normalize to defend against LLM omissions.
        parsed.setdefault("one_line_summary", "")
        parsed.setdefault("key_events", [])
        parsed.setdefault("proposed_doctrine", [])
        parsed.setdefault("proposed_rules", [])
        parsed.setdefault("rule_changes", [])
        parsed.setdefault("conflict_groups", [])
        parsed.setdefault("posture_suggestions", [])
        return parsed


# ===========================================================================
# Context formatters
# ===========================================================================

def _format_rule_library(rules: list[BrainRule]) -> str:
    if not rules:
        return "CURRENT RULE LIBRARY: (empty — this is the brain's first training run)"
    lines = [f"CURRENT RULE LIBRARY ({len(rules)} rules):"]
    # Sorted highest priority first; LLM should anchor on what fires first.
    for r in sorted(rules, key=lambda x: -x.priority)[:50]:
        lines.append(
            f"  - {r.name} pri={r.priority} src={r.source} "
            f"conf={r.confidence:.2f}\n"
            f"      when:   {json.dumps(r.when, default=str)}\n"
            f"      action: {json.dumps(r.action, default=str)}"
        )
    if len(rules) > 50:
        lines.append(f"  ... and {len(rules) - 50} more (truncated)")
    return "\n".join(lines)


def _format_posture(posture: Posture, mutex_groups: list[list[str]]) -> str:
    parts = ["CURRENT POSTURE:"]
    if posture.base_floors:
        parts.append(
            "  base_floors: "
            + json.dumps(posture.base_floors, default=str)
        )
    else:
        parts.append("  base_floors: (none)")
    if posture.zone_owners:
        parts.append("  zone_owners:")
        for z in posture.zone_owners:
            parts.append(
                f"    - {z.asset_id} from {z.base_id} x{z.count} ({z.aircraft_type})"
            )
    else:
        parts.append("  zone_owners: (none)")
    if posture.commit_budgets:
        parts.append(
            "  commit_budgets: "
            + json.dumps(posture.commit_budgets, default=str)
        )
    else:
        parts.append("  commit_budgets: (none)")
    if mutex_groups:
        parts.append("  mutex_groups:")
        for g in mutex_groups:
            parts.append("    - " + ", ".join(g))
    else:
        parts.append("  mutex_groups: (none)")
    return "\n".join(parts)


# ===========================================================================
# Event log splitter
# ===========================================================================

def _split_event_log(event_log: list[dict]) -> tuple[list[dict], list[dict]]:
    """
    Flatten + categorise the tick-indexed event log into two streams:
    ACTIONS (decisions) and RESULTS (outcomes). Drops noise types that
    don't inform tactical reasoning (detection pings, threat feed
    duplicates, service completions).
    """
    actions: list[dict] = []
    results: list[dict] = []
    for tick_snap in event_log:
        tick = tick_snap.get("tick", 0)
        for ev in tick_snap.get("events", []):
            t = ev.get("type")
            row = {"tick": tick, "type": t, **_compact_payload(ev)}
            if t in _ACTION_TYPES:
                actions.append(row)
            elif t in _RESULT_TYPES:
                results.append(row)

    return actions[:120], results[:120]


def _compact_payload(ev: dict) -> dict:
    """Keep only the most signal-bearing payload fields per event type."""
    p = ev.get("payload") or {}
    t = ev.get("type")
    keep: list[str]
    if t == "launch":
        keep = ["aircraft_id", "aircraft_type", "from_base", "target_id", "side"]
    elif t == "rtb":
        keep = ["aircraft_id", "target_id", "side"]
    elif t == "landed":
        keep = ["aircraft_id", "base_id", "damage_level"]
    elif t == "pilot_reflex":
        keep = ["aircraft_id", "reflex", "action", "side"]
    elif t == "engagement":
        keep = ["attacker_id", "defender_id", "outcomes", "attacker_side"]
    elif t == "aircraft_destroyed":
        keep = ["aircraft_id", "cause", "side"]
    elif t == "weapons_delivered":
        keep = ["attacker_id", "target_name", "weapons_delivered", "attacker_side"]
    elif t == "civilian_casualties":
        keep = ["location_name", "casualties"]
    elif t == "location_destroyed":
        keep = ["location_id", "location_name"]
    elif t == "playbook_trigger_fired":
        keep = ["trigger_name", "commands_issued", "triggering_entity_id",
                "lifecycle", "target_asset_id", "mutex_group"]
    elif t == "standing_order_maintained":
        keep = ["order_name", "commands_issued"]
    elif t == "llm_command":
        keep = ["count"]
    else:
        keep = []
    return {k: p[k] for k in keep if k in p}
