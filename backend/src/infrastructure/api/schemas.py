"""Pydantic schemas for API requests/responses."""

from __future__ import annotations

from typing import Any
from pydantic import BaseModel, Field


# ========== Settings ==========

class CreateSettingsFromScenarioRequest(BaseModel):
    name: str = "Boreal Passage — Standard"
    scenario_path: str = "scenario/boreal_passage.json"
    notes: str = ""


class SettingsResponse(BaseModel):
    settings_id: str
    name: str
    tick_minutes: float
    max_ticks: int
    created_at: str
    notes: str
    is_active: bool = False


# ========== Attack Plans ==========

class GenerateRandomAttackRequest(BaseModel):
    count: int = 1
    base_seed: int = 1


class GenerateAIAttackRequest(BaseModel):
    prompt: str


class AttackPlanResponse(BaseModel):
    plan_id: str
    settings_id: str
    pattern_id: str | None
    name: str
    description: str
    source: str
    tags: list[str]
    actions: list[dict]
    created_at: str


# ========== Attack Sets ==========

class AttackSetResponse(BaseModel):
    set_id: str
    settings_id: str
    name: str
    description: str
    source: str
    plan_ids: list[str]
    plan_count: int
    tags: list[str]
    generator_prompt: str
    created_at: str


class AttackSetDetailResponse(AttackSetResponse):
    plans: list[AttackPlanResponse]


class AttackSetListResponse(BaseModel):
    sets: list[AttackSetResponse]


class CreateAttackSetRequest(BaseModel):
    name: str
    description: str = ""
    tags: list[str] = Field(default_factory=list)


class UpdateAttackSetRequest(BaseModel):
    name: str | None = None
    description: str | None = None
    tags: list[str] | None = None


class GenerateIntoSetRequest(BaseModel):
    mode: str   # "random" | "ai"
    count: int = 8
    seed: int | None = None
    prompt: str | None = None


# ========== Defense Playbooks ==========

class GenerateAIPlaybookRequest(BaseModel):
    prompt: str = ""
    similar_to_pattern_id: str | None = None


class PlaybookResponse(BaseModel):
    playbook_id: str
    settings_id: str
    name: str
    description: str
    source: str
    doctrine_notes: str
    standing_orders: list[dict]
    triggers: list[dict]
    constraints: dict
    created_at: str


# ========== Match / Evaluation ==========

class RunEvaluationRequest(BaseModel):
    attack_plan_id: str
    defense_playbook_id: str
    analyze: bool = True
    live_commander: bool = False


class MatchResultResponse(BaseModel):
    match_id: str
    settings_id: str
    attack_plan_id: str
    pattern_id: str
    defense_playbook_id: str
    outcome: str
    fitness_score: float
    metrics: dict
    ai_analysis_text: str = ""
    ai_takeaways: list[dict] = Field(default_factory=list)
    created_at: str


# ========== Training ==========

class StartTrainingRequest(BaseModel):
    attack_plan_ids: list[str]
    defense_playbook_id: str | None = None       # None = generate new one
    extra_playbook_prompt: str = ""


class TrainRequest(BaseModel):
    brain_id: str
    attack_set_id: str | None = None             # single-set (legacy)
    attack_set_ids: list[str] | None = None      # multi-set (preferred)
    save_mode: str = "new_version"               # new_version | overwrite | fork_brain
    source_version_id: str | None = None
    new_brain_name: str | None = None
    extra_playbook_prompt: str = ""


class TrainingJobResponse(BaseModel):
    job_id: str
    settings_id: str
    status: str
    progress_current: int
    progress_total: int
    started_at: str
    completed_at: str | None = None
    result_summary: dict | None = None
    error: str | None = None


# ========== Brains ==========

class BrainVersionResponse(BaseModel):
    version_id: str
    brain_id: str
    settings_id: str
    version_number: int
    playbook_id: str
    playbook_name: str = ""
    doctrine_entry_count: int = 0
    training_job_id: str | None = None
    parent_version_id: str | None = None
    notes: str = ""
    scorecard: dict = Field(default_factory=dict)
    # Phase 1 / Phase 6: structured rules accumulated by the brain.
    # Each item: {name, when, action, priority, cooldown_ticks, confidence,
    # source, applicable_patterns, supporting_match_ids, created_at}
    rules: list[dict] = Field(default_factory=list)
    rules_count: int = 0
    created_at: str


class BrainVersionDetailResponse(BrainVersionResponse):
    doctrine_entry_ids: list[str] = Field(default_factory=list)
    doctrine_entries: list[dict] = Field(default_factory=list)
    playbook: dict | None = None
    match_ids: list[str] = Field(default_factory=list)


class BrainResponse(BaseModel):
    brain_id: str
    settings_id: str
    name: str
    description: str
    active_version_id: str | None = None
    active_version_number: int | None = None
    parent_brain_id: str | None = None
    parent_version_id: str | None = None
    status: str
    tags: list[str] = Field(default_factory=list)
    total_versions: int = 0
    best_win_rate: float | None = None
    versions: list[BrainVersionResponse] = Field(default_factory=list)
    created_at: str


class BrainListResponse(BaseModel):
    brains: list[BrainResponse]


class BrainDetailResponse(BrainResponse):
    active_version: BrainVersionDetailResponse | None = None


class CreateBrainRequest(BaseModel):
    name: str
    description: str = ""
    tags: list[str] = Field(default_factory=list)


class UpdateBrainRequest(BaseModel):
    name: str | None = None
    description: str | None = None
    tags: list[str] | None = None
    status: str | None = None


class BranchBrainRequest(BaseModel):
    source_brain_id: str
    source_version_id: str
    new_name: str
    new_description: str = ""


# ========== Knowledge Base ==========

class PatternResponse(BaseModel):
    pattern_id: str
    settings_id: str
    canonical_description: str
    feature_tags: list[str]
    force_composition: dict
    target_profile: str
    wave_count: int
    total_plans_count: int
    total_matches_count: int
    best_defense_playbook_id: str | None = None
    best_fitness_score: float | None = None
    best_match_id: str | None = None


class DoctrineEntryResponse(BaseModel):
    entry_id: str
    settings_id: str
    category: str
    principle_text: str
    confidence_score: float
    version: int
    is_active: bool
    human_edited: bool
    created_at: str
    updated_at: str
