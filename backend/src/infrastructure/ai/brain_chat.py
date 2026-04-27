"""
BrainChat — first-person Q&A interface for a brain version.

Stateless on the backend (per Q5 of Phase 7): the frontend owns the
conversation history and replays it on every request. We just stitch the
brain's doctrine + rules into a cached system prompt and forward the
turns to the LLM.

Why cached: the system prompt (doctrine + rules + scenario overview) is
identical for every message in a chat session, so prompt caching is
strictly a win — the user's only-cost is the new turn.

Used by: the new /brain tab's chat panel.
"""

from __future__ import annotations

import json

from src.domain.ports.llm_agent import LLMAgentPort, LLMMessage, LLMResponse
from src.domain.value_objects.brain import BrainVersion
from src.domain.value_objects.doctrine_entry import DoctrineEntry
from src.domain.value_objects.settings import Settings

from .prompts import BRAIN_CHAT_SYSTEM


# Hard cap on conversation length we pass back to the LLM. Keeps cost
# bounded and matches the "ephemeral" expectation — long-running threads
# should compact, but we don't yet have a compactor for chat. 30 turns
# (~15 user + 15 assistant) is plenty for one sitting.
MAX_TURNS = 30


class BrainChat:
    def __init__(self, agent: LLMAgentPort) -> None:
        self._agent = agent

    async def reply(
        self,
        brain_name: str,
        version: BrainVersion,
        doctrine: list[DoctrineEntry],
        settings: Settings | None,
        conversation: list[dict],
        playbook=None,
    ) -> tuple[str, LLMResponse]:
        """
        Send one turn. `conversation` is the FULL prior history as
        [{role: "user"|"assistant", content: str}, ...]. The most recent
        entry should be the user's new message.

        `playbook` (optional) — the brain's active DefensePlaybook so the
        chat can reference posture (zone_owners, base_floors,
        commit_budgets) and mutex_groups by their actual structure rather
        than reasoning from rules alone.
        """
        if not conversation:
            raise ValueError("conversation must contain at least one message")

        system = _build_system_prompt(
            brain_name, version, doctrine, settings, playbook,
        )

        # Mark the LAST user message as cacheable too — Anthropic supports up
        # to 4 cache breakpoints, and the system prompt is the big one. Trim
        # to the most recent MAX_TURNS turns.
        trimmed = conversation[-MAX_TURNS:]
        msgs: list[LLMMessage] = [
            LLMMessage(role=t.get("role", "user"), content=t.get("content", ""))
            for t in trimmed
            if t.get("role") in ("user", "assistant") and t.get("content")
        ]
        if not msgs or msgs[-1].role != "user":
            raise ValueError("last conversation message must be from the user")

        resp = await self._agent.call(
            system_prompt=system,
            messages=msgs,
            max_tokens=900,
            temperature=0.6,
            use_cache=True,
        )
        return resp.content.strip(), resp


def _build_system_prompt(
    brain_name: str,
    version: BrainVersion,
    doctrine: list[DoctrineEntry],
    settings: Settings | None,
    playbook=None,
) -> str:
    """Stitch the BRAIN_CHAT_SYSTEM with the brain's actual library + posture."""
    if doctrine:
        doctrine_block = "\n".join(
            f"  {i+1}. [{d.category}] {d.principle_text} "
            f"(conf {d.confidence_score:.2f}, supporters {len(d.supporting_match_ids)})"
            for i, d in enumerate(doctrine[:60])
        )
    else:
        doctrine_block = "  (your doctrine library is empty)"

    rules = list(version.rules)
    if rules:
        rules_block = "\n".join(
            f"  {i+1}. {r.name} [pri={r.priority}, src={r.source}]\n"
            f"      when: {json.dumps(r.when)}\n"
            f"      action: {json.dumps(r.action)}"
            for i, r in enumerate(rules[:50])
        )
    else:
        rules_block = "  (your rule library is empty)"

    posture_block = _format_posture_block(playbook)

    scorecard = version.scorecard or {}
    sc_summary = (
        f"matches={scorecard.get('matches', 0)} "
        f"wins={scorecard.get('wins', 0)} "
        f"win_rate={scorecard.get('win_rate', 0):.2f} "
        f"avg_fitness={scorecard.get('avg_fitness', 0):.1f}"
    )

    setting_summary = ""
    if settings is not None:
        setting_summary = (
            f"Scenario: {settings.name}\n"
            f"Defender resources: {json.dumps(settings.defender_resources)}\n"
            f"Attacker resources: {json.dumps(settings.attacker_resources)}\n"
        )

    return f"""{BRAIN_CHAT_SYSTEM}

== YOU ==
Name: {brain_name}
Active version: v{version.version_number}
Scorecard: {sc_summary}

== POSTURE (executor-enforced invariants) ==
{posture_block}

== DOCTRINE LIBRARY ==
{doctrine_block}

== RULE LIBRARY ==
{rules_block}

{setting_summary}"""


def _format_posture_block(playbook) -> str:
    """
    Render the playbook's posture + mutex_groups for the chat prompt. The
    posture is the executor truth — zone_owners are maintained whether
    or not any rule fires; base_floors hard-block over-commit; budgets cap
    aircraft committed to defending each asset.
    """
    if playbook is None:
        return "  (no playbook attached — chat sees rules only)"
    posture = getattr(playbook, "posture", None)
    if posture is None:
        return "  (playbook has no posture defined)"

    parts: list[str] = []
    if posture.zone_owners:
        parts.append("  Zone owners (persistent CAP):")
        for z in posture.zone_owners:
            parts.append(
                f"    - {z.asset_id}: {z.count}x {z.aircraft_type} "
                f"from {z.base_id}, radius {z.radius_km:.0f}km"
            )
    if posture.base_floors:
        parts.append("  Base floors (untouchable reserves):")
        for base_id, floor in posture.base_floors.items():
            parts.append(f"    - {base_id}: keep ≥{floor} grounded")
    if posture.commit_budgets:
        parts.append("  Commit budgets (max committed per asset):")
        for asset_id, budget in posture.commit_budgets.items():
            parts.append(f"    - {asset_id}: ≤{budget} aircraft total")

    mutex_groups = getattr(playbook, "mutex_groups", None) or []
    if mutex_groups:
        parts.append("  Mutex groups (one rule fires per group per tick):")
        for g in mutex_groups:
            parts.append("    - " + ", ".join(g))

    if not parts:
        return "  (posture currently empty)"
    parts.append(
        "\n  Note: the engine maintains a per-tick COMMITMENT LEDGER. When "
        "a rule fires on a threat it CLAIMS that threat — no other rule "
        "can fire on the same threat until the commitment expires (threat "
        "neutralized, all assigned aircraft RTB/dead, or hard timeout)."
    )
    return "\n".join(parts)
