"""
BrainCompressor — idempotent cleanup pass over a brain's doctrine + rules.

Per R3 (Phase 1 design): observer-proposed entries inject directly into
the brain to avoid a staging system. Over time this accumulates noise.
The Compressor is the user-triggered counterweight: a single LLM call
that reads the full library and proposes removals only.

It MUST be idempotent: pressing "Compress" on an already-clean brain
returns empty lists. Calling it N times never progressively shrinks a
clean library.

Usage:
  result = await compressor.compress(version, doctrine_entries)
  # result = {"doctrine_to_remove": [...], "rules_to_remove": [...]}
The orchestrator (BrainCompressUseCase) decides whether to apply.
"""

from __future__ import annotations

import json
from typing import Any

from src.domain.ports.llm_agent import LLMAgentPort, LLMMessage
from src.domain.value_objects.brain import BrainVersion
from src.domain.value_objects.doctrine_entry import DoctrineEntry

from .prompts import BRAIN_COMPRESSOR_SYSTEM


class BrainCompressor:
    def __init__(self, agent: LLMAgentPort) -> None:
        self._agent = agent

    async def compress(
        self,
        version: BrainVersion,
        doctrine_entries: list[DoctrineEntry],
    ) -> dict[str, Any]:
        """
        Run one compression pass. Returns:
          {
            "doctrine_to_remove": [{entry_id, reason}, ...],
            "rules_to_remove":    [{rule_id, reason}, ...],
          }

        On LLM failure, returns empty lists — better to do nothing than
        risk losing the brain's accumulated knowledge.
        """
        doctrine_block = _format_doctrine(doctrine_entries)
        rules_block = _format_rules(version.rules)

        user_msg = f"""DOCTRINE LIBRARY ({len(doctrine_entries)} entries):
{doctrine_block}

RULE LIBRARY ({len(version.rules)} rules):
{rules_block}

Identify duplicates and superseded entries per the system instructions.
Return ONLY the JSON object — empty lists are valid and expected when
the library is already clean."""

        try:
            parsed, _ = await self._agent.call_json(
                system_prompt=BRAIN_COMPRESSOR_SYSTEM,
                messages=[LLMMessage(role="user", content=user_msg)],
                max_tokens=1500,
                temperature=0.2,    # low — we want consistent dedup judgements
                use_cache=True,
            )
        except Exception as e:
            return {
                "doctrine_to_remove": [],
                "rules_to_remove": [],
                "error": str(e),
            }

        # Defensive shape-normalisation.
        out: dict[str, Any] = {
            "doctrine_to_remove": list(parsed.get("doctrine_to_remove") or []),
            "rules_to_remove": list(parsed.get("rules_to_remove") or []),
        }
        # Drop entries that don't reference an entry_id / rule_id we know.
        known_doc = {d.entry_id for d in doctrine_entries}
        known_rules = {r.name for r in version.rules}
        # Note: rules_to_remove is keyed by `rule_id` in the prompt schema,
        # but rules in BrainVersion are keyed by `name` — accept either.
        out["doctrine_to_remove"] = [
            r for r in out["doctrine_to_remove"]
            if isinstance(r, dict) and r.get("entry_id") in known_doc
        ]
        out["rules_to_remove"] = [
            r for r in out["rules_to_remove"]
            if isinstance(r, dict)
            and (r.get("rule_id") in known_rules or r.get("name") in known_rules)
        ]
        return out


def _format_doctrine(entries: list[DoctrineEntry]) -> str:
    if not entries:
        return "  (empty)"
    return "\n".join(
        f"  [{e.entry_id}] [{e.category}] {e.principle_text} "
        f"(conf {e.confidence_score:.2f}, supporters {len(e.supporting_match_ids)})"
        for e in entries
    )


def _format_rules(rules) -> str:
    if not rules:
        return "  (empty)"
    return "\n".join(
        f"  [{r.name}] pri={r.priority}, src={r.source}\n"
        f"      when: {json.dumps(r.when)}\n"
        f"      action: {json.dumps(r.action)}"
        for r in rules
    )
