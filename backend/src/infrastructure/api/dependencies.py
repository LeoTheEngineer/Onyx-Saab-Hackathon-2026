"""Dependency injection wiring for FastAPI."""

from __future__ import annotations

import os
from functools import lru_cache

from src.application.training_orchestrator import TrainingOrchestrator
from src.application.use_cases import (
    AttackPlanUseCase,
    DefensePlaybookUseCase,
    RunMatchUseCase,
    SettingsUseCase,
)
from src.infrastructure.ai.claude_agent import ClaudeAgent
from src.infrastructure.ai.generators import (
    AttackPlanGenerator,
    DefensePlaybookGenerator,
    DoctrineSynthesizer,
    MatchAnalyzer,
)
from src.infrastructure.ai.brain_chat import BrainChat
from src.infrastructure.ai.brain_compressor import BrainCompressor
from src.infrastructure.ai.live_advisor import LiveAdvisor
from src.infrastructure.ai.live_attacker import LiveAttacker
from src.infrastructure.ai.live_commander import LiveCommander
from src.infrastructure.ai.observer import Observer
from src.infrastructure.persistence.database import init_db
from src.infrastructure.persistence.repos import SqlKnowledgeBase


# Observer model. Was Sonnet 4.6 for higher-quality structured reasoning,
# but a 15-plan training was spending most of its wall-clock waiting on
# the Sonnet observer. Default switched to Haiku 4.5 — ~5-8x faster per
# call, ~10x cheaper, structured-rule output is still solid because the
# observer prompt itself is heavily worked-example-driven.
#
# Override via env if you want the higher-fidelity Sonnet pass back:
#   ANTHROPIC_OBSERVER_MODEL=claude-sonnet-4-6
DEFAULT_OBSERVER_MODEL = "claude-haiku-4-5-20251001"


@lru_cache
def get_kb() -> SqlKnowledgeBase:
    init_db()
    return SqlKnowledgeBase()


@lru_cache
def get_llm_agent() -> ClaudeAgent:
    return ClaudeAgent()


@lru_cache
def get_attack_generator() -> AttackPlanGenerator:
    return AttackPlanGenerator(get_llm_agent())


@lru_cache
def get_playbook_generator() -> DefensePlaybookGenerator:
    return DefensePlaybookGenerator(get_llm_agent())


@lru_cache
def get_match_analyzer() -> MatchAnalyzer:
    return MatchAnalyzer(get_llm_agent())


@lru_cache
def get_doctrine_synthesizer() -> DoctrineSynthesizer:
    return DoctrineSynthesizer(get_llm_agent())


@lru_cache
def get_live_commander() -> LiveCommander:
    return LiveCommander(get_llm_agent())


@lru_cache
def get_live_attacker() -> LiveAttacker:
    return LiveAttacker(get_llm_agent())


@lru_cache
def get_brain_compressor() -> BrainCompressor:
    # Compressor uses the same agent as analyzer/playbook — Haiku is fine.
    # Quality matters less than consistency (idempotent passes).
    return BrainCompressor(get_llm_agent())


@lru_cache
def get_brain_chat_agent() -> ClaudeAgent:
    """
    Brain-chat uses Sonnet by default — first-person reasoning over a
    rule library is exactly Sonnet's strong suit. Override via
    ANTHROPIC_BRAIN_CHAT_MODEL if needed.
    """
    model = (
        os.environ.get("ANTHROPIC_BRAIN_CHAT_MODEL")
        or os.environ.get("ANTHROPIC_OBSERVER_MODEL")     # share if observer override is set
        or os.environ.get("ANTHROPIC_MODEL")
        or "claude-sonnet-4-6"
    )
    return ClaudeAgent(model=model, timeout_seconds=120.0)


@lru_cache
def get_brain_chat() -> BrainChat:
    return BrainChat(get_brain_chat_agent())


@lru_cache
def get_live_arena_service():
    # Imported here to avoid an import cycle at module load.
    from src.application.live_arena_service import LiveArenaService
    return LiveArenaService(
        kb=get_kb(),
        commander=get_live_commander(),
        attacker=get_live_attacker(),
        observer=get_observer(),
    )


@lru_cache
def get_live_advisor() -> LiveAdvisor:
    return LiveAdvisor(get_llm_agent())


@lru_cache
def get_battle_service():
    # Lazy import for the same reason as live_arena_service.
    from src.application.battle_session_service import BattleSessionService
    return BattleSessionService(
        kb=get_kb(),
        advisor=get_live_advisor(),
    )


@lru_cache
def get_observer_agent() -> ClaudeAgent:
    """
    Observer agent. Order of precedence for the model:
      1. ANTHROPIC_OBSERVER_MODEL env var (explicit override)
      2. ANTHROPIC_MODEL env var (share with the rest of the app)
      3. DEFAULT_OBSERVER_MODEL (Haiku 4.5 — see comment above)
    Timeout 120 s — Haiku rarely runs over ~10 s; the long fallback was
    only for Sonnet's slow tail. Set ANTHROPIC_OBSERVER_MODEL to a Sonnet
    id if you want the higher-fidelity pass back.
    """
    model = (
        os.environ.get("ANTHROPIC_OBSERVER_MODEL")
        or os.environ.get("ANTHROPIC_MODEL")
        or DEFAULT_OBSERVER_MODEL
    )
    return ClaudeAgent(model=model, timeout_seconds=120.0)


@lru_cache
def get_observer() -> Observer:
    return Observer(get_observer_agent())


@lru_cache
def get_settings_uc() -> SettingsUseCase:
    return SettingsUseCase(get_kb())


@lru_cache
def get_attack_uc() -> AttackPlanUseCase:
    return AttackPlanUseCase(get_kb(), get_attack_generator())


@lru_cache
def get_playbook_uc() -> DefensePlaybookUseCase:
    return DefensePlaybookUseCase(get_kb(), get_playbook_generator())


@lru_cache
def get_match_uc() -> RunMatchUseCase:
    return RunMatchUseCase(get_kb(), get_match_analyzer())


@lru_cache
def get_training_orchestrator() -> TrainingOrchestrator:
    return TrainingOrchestrator(
        kb=get_kb(),
        playbook_generator=get_playbook_generator(),
        match_analyzer=get_match_analyzer(),
        doctrine_synthesizer=get_doctrine_synthesizer(),
        observer=get_observer(),
        librarian=get_brain_compressor(),
    )


def get_active_settings_or_bootstrap():
    """Return active Settings, creating one from default scenario if none exists."""
    kb = get_kb()
    active = kb.settings.get_active()
    if active:
        return active
    # Bootstrap with default scenario
    uc = get_settings_uc()
    settings = uc.create_from_scenario_json(
        name="Boreal Passage — Standard",
        scenario_path="scenario/boreal_passage.json",
    )
    uc.set_active(settings.settings_id)
    return settings
