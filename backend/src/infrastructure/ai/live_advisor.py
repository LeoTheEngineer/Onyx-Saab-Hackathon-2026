"""
Live Advisor — periodic LLM caller for the Battle tab.

Unlike LiveCommander (which decides + executes commands itself), the Advisor
returns a small set of *suggestions* that the human controller picks from.
The Battle session stores the suggestions and waits for a user pick before
turning the chosen suggestion into a Command.

Output shape (see prompts.LIVE_ADVISOR_SYSTEM):
    {
      "situation": str,
      "suggestions": [
        {"title": str, "rationale": str, "urgency": "high|medium|low",
         "command": {"type": "scramble|launch|intercept|patrol|rtb|hold",
                     "aircraft_type": str, "count": int,
                     "from_base": str | None,
                     "intercept_target": str | None,
                     "aircraft_id": str | None}},
        ...exactly 3 items
      ]
    }
"""

from __future__ import annotations

import json
from dataclasses import dataclass

from src.domain.entities.simulation import SimulationState
from src.domain.ports.llm_agent import LLMAgentPort, LLMMessage

from .prompts import LIVE_ADVISOR_SYSTEM


@dataclass
class AdvisorContext:
    """Static-ish context passed in once per session — re-cached on each call."""
    settings_name: str
    brain_name: str
    doctrine: list[dict]          # [{"category", "principle_text", "confidence_score"}]
    rules: list[dict]             # [{"name", "when", "action", "priority", "source"}]


class LiveAdvisor:
    """
    Stateless, one-shot suggestion generator. Each call: build a state snapshot
    + delta + recent action log, ask the LLM for 3 suggestions, return the
    parsed dict. The Battle session owns history and pacing.
    """

    def __init__(self, agent: LLMAgentPort) -> None:
        self._agent = agent

    async def suggest(
        self,
        ctx: AdvisorContext,
        sim_state: SimulationState,
        recent_events: list[dict],
        recent_actions: list[dict],
    ) -> tuple[dict, dict]:
        """
        Returns (parsed_response, cost_dict). cost_dict has token + usd
        accounting so the session can sum across calls.
        """
        system = _build_system_prompt(ctx)
        user_payload = _build_user_payload(sim_state, recent_events, recent_actions)
        messages = [LLMMessage(role="user", content=json.dumps(user_payload))]

        try:
            parsed, resp = await self._agent.call_json(
                system_prompt=system,
                messages=messages,
                max_tokens=900,
                temperature=0.55,
                use_cache=True,
            )
        except Exception as e:
            # Never crash the session. Surface the error as a degenerate response.
            return (
                {
                    "situation": f"Advisor unavailable: {e}",
                    "suggestions": [],
                    "error": str(e),
                },
                {"input_tokens": 0, "output_tokens": 0, "cached_tokens": 0, "cost_usd": 0.0},
            )

        cleaned = _clean_response(parsed)
        cost = {
            "input_tokens": resp.input_tokens,
            "output_tokens": resp.output_tokens,
            "cached_tokens": resp.cached_tokens,
            "cost_usd": resp.cost_usd,
        }
        return cleaned, cost


# =======================================================================
# Prompt + payload helpers
# =======================================================================

def _build_system_prompt(ctx: AdvisorContext) -> str:
    if ctx.doctrine:
        doctrine_block = "\n".join(
            f"  {i+1}. [{d['category']}] {d['principle_text']}  (conf {d['confidence_score']:.2f})"
            for i, d in enumerate(ctx.doctrine[:30])
        )
    else:
        doctrine_block = "  (no doctrine accumulated yet)"

    if ctx.rules:
        rules_block = "\n".join(
            f"  {i+1}. {r['name']} [pri={r['priority']}, src={r['source']}]\n"
            f"      when: {json.dumps(r['when'])}\n"
            f"      action: {json.dumps(r['action'])}"
            for i, r in enumerate(ctx.rules[:25])
        )
    else:
        rules_block = "  (no structured rules — playbook handles defaults)"

    return f"""{LIVE_ADVISOR_SYSTEM}

== SETTINGS ==
{ctx.settings_name}

== ACTIVE BRAIN ==
{ctx.brain_name}

== DOCTRINE (active principles, highest-confidence first) ==
{doctrine_block}

== RULE LIBRARY (executable triggers the brain has accumulated) ==
{rules_block}
"""


def _build_user_payload(
    sim_state: SimulationState,
    recent_events: list[dict],
    recent_actions: list[dict],
) -> dict:
    return {
        "tick": sim_state.tick,
        "friendly_aircraft": [
            {
                "id": a.id,
                "type": a.type.value,
                "state": a.state.value,
                "fuel": round(a.fuel_fraction, 2),
                "ammo": a.ammo_current,
                "pos": [round(a.position.x_km), round(a.position.y_km)],
                "base": a.assigned_base,
                "alive": a.is_alive,
            }
            for a in sim_state.friendly_aircraft
            if a.is_alive
        ],
        "detected_enemy": [
            {
                "id": t.id,
                "type": t.type.value,
                "pos": [round(t.position.x_km), round(t.position.y_km)],
            }
            for t in sim_state.detected_threats
            if t.is_alive
        ],
        "friendly_bases": [
            {
                "id": b.id,
                "name": b.name,
                "pos": [round(b.position.x_km), round(b.position.y_km)],
                "destroyed": b.is_destroyed,
                "launch_disabled": b.is_launch_disabled,
                "current_aircraft": len(b.current_aircraft),
                "max_capacity": b.max_aircraft_capacity,
            }
            for b in sim_state.friendly_bases
        ],
        "friendly_cities": [
            {
                "id": c.id,
                "name": c.name,
                "pos": [round(c.position.x_km), round(c.position.y_km)],
                "destroyed": c.is_destroyed,
                "casualties": c.casualties,
                "is_capital": c.archetype.value == "capital",
            }
            for c in sim_state.friendly_cities
        ],
        # Compact recent context — last 10 events + 5 actions
        "recent_events": recent_events[-10:],
        "recent_actions": recent_actions[-5:],
    }


def _clean_response(parsed: dict) -> dict:
    """
    Validate + normalize the LLM response. Drop malformed suggestions.
    Always returns a dict with keys: situation, suggestions (length 0..3).
    """
    if not isinstance(parsed, dict):
        return {"situation": "", "suggestions": []}

    situation = str(parsed.get("situation", "")).strip()
    raw_items = parsed.get("suggestions") or []
    if not isinstance(raw_items, list):
        raw_items = []

    valid_types = {"scramble", "launch", "intercept", "patrol", "rtb", "hold"}
    valid_urgency = {"high", "medium", "low"}

    cleaned: list[dict] = []
    for raw in raw_items[:3]:
        if not isinstance(raw, dict):
            continue
        cmd = raw.get("command") or {}
        if not isinstance(cmd, dict):
            continue
        ctype = str(cmd.get("type") or "").lower()
        if ctype not in valid_types:
            continue
        urgency = str(raw.get("urgency") or "medium").lower()
        if urgency not in valid_urgency:
            urgency = "medium"
        cleaned.append({
            "title": str(raw.get("title") or "(unnamed)")[:80],
            "rationale": str(raw.get("rationale") or "")[:400],
            "urgency": urgency,
            "command": {
                "type": ctype,
                "aircraft_type": str(cmd.get("aircraft_type") or "any"),
                "count": int(cmd.get("count") or 1),
                "from_base": cmd.get("from_base"),
                "intercept_target": cmd.get("intercept_target"),
                "aircraft_id": cmd.get("aircraft_id"),
            },
        })

    return {
        "situation": situation,
        "suggestions": cleaned,
    }
