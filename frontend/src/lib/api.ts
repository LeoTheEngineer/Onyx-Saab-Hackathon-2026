const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000/api/v1";

// ==== Types ====

export interface Settings {
  settings_id: string;
  name: string;
  tick_minutes: number;
  max_ticks: number;
  created_at: string;
  notes: string;
  is_active: boolean;
}

export interface SettingsDetail extends Settings {
  scenario: Record<string, unknown>;
  defender_resources: Record<string, Record<string, number>>;
  attacker_resources: Record<string, Record<string, number>>;
  engagement_params: Record<string, unknown>;
}

export interface AttackAction {
  tick: number;
  type: string;
  aircraft_type: string;
  count: number;
  from_base?: string | null;
  target?: {
    type: string;
    id?: string | null;
    x_km?: number | null;
    y_km?: number | null;
  } | null;
  abort_conditions?: {
    p_success_threshold: number;
    jettison_weapons_on_abort: boolean;
  };
}

export interface AttackPlan {
  plan_id: string;
  settings_id: string;
  pattern_id: string | null;
  name: string;
  description: string;
  source: string;
  tags: string[];
  actions: AttackAction[];
  created_at: string;
}

export interface DefensePlaybook {
  playbook_id: string;
  settings_id: string;
  name: string;
  description: string;
  source: string;
  doctrine_notes: string;
  standing_orders: Array<Record<string, unknown>>;
  triggers: Array<Record<string, unknown>>;
  constraints: Record<string, unknown>;
  created_at: string;
}

export interface SimulationMetrics {
  total_civilian_casualties: number;
  time_to_first_casualty: number | null;
  cities_defended: number;
  capital_survived: boolean;
  aircraft_lost: number;
  aircraft_remaining: number;
  aircraft_damaged_in_repair: number;
  bases_lost: number;
  bases_remaining: number;
  parked_aircraft_destroyed: number;
  total_engagements: number;
  engagements_won: number;
  engagement_win_rate: number;
  missiles_fired: number;
  missiles_hit: number;
  enemy_sorties_deterred: number;
  enemy_weapons_jettisoned: number;
  enemy_mission_kills: number;
  air_denial_score: number;
  sorties_flown: number;
  fuel_efficiency: number;
  response_time_avg: number;
  total_ticks: number;
}

export interface MatchResult {
  match_id: string;
  settings_id: string;
  attack_plan_id: string;
  pattern_id: string;
  defense_playbook_id: string;
  outcome: string;
  fitness_score: number;
  metrics: SimulationMetrics;
  ai_analysis_text: string;
  ai_takeaways: Array<{
    principle: string;
    confidence: number;
    tags: string[];
    supporting_tick_refs: number[];
  }>;
  total_ticks?: number;
  created_at?: string;
  analysis_completed_at?: string | null;
}

export interface ReplayTick {
  tick: number;
  aircraft: Array<Record<string, unknown>>;
  locations: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
}

export interface Replay {
  match_id: string;
  outcome: string;
  total_ticks: number;
  ticks: ReplayTick[];
  metrics: SimulationMetrics;
}

export type TrainingPhase =
  | "simulating"
  | "analyzing"
  | "synthesizing"
  | "finalizing"
  | "done";

export interface TrainingJob {
  job_id: string;
  settings_id: string;
  status: string;
  phase?: TrainingPhase | null;
  progress_current: number;
  progress_total: number;
  started_at: string;
  completed_at: string | null;
  brain_id?: string | null;
  source_version_id?: string | null;
  attack_set_id?: string | null;
  result_brain_version_id?: string | null;
  save_mode?: string | null;
  result_summary: {
    playbook_id?: string;
    brain_id?: string;
    brain_version_id?: string;
    matches_created?: string[];
    total_matches?: number;
    wins?: number;
    losses?: number;
    timeouts?: number;
    avg_fitness?: number;
    scorecard?: BrainScorecard;
    prev_scorecard?: BrainScorecard | null;
    doctrine_updates?: { additions: number; reinforcements: number; supersessions: number };
  } | null;
  error?: string | null;
}

export interface AttackSet {
  set_id: string;
  settings_id: string;
  name: string;
  description: string;
  source: string;
  plan_ids: string[];
  plan_count: number;
  tags: string[];
  generator_prompt: string;
  created_at: string;
}

export interface AttackSetDetail extends AttackSet {
  plans: AttackPlan[];
}

export interface BrainScorecard {
  matches?: number;
  wins?: number;
  losses?: number;
  timeouts?: number;
  win_rate?: number;
  avg_fitness?: number;
  avg_casualties?: number;
  capital_survival_rate?: number;
}

export interface BrainRule {
  name: string;
  when: Record<string, unknown>;
  action: Record<string, unknown>;
  priority: number;
  cooldown_ticks: number;
  confidence: number;
  applicable_patterns: string[];
  supporting_match_ids: string[];
  source: "playbook_derived" | "observer_proposed" | "human" | string;
  created_at: string;
}

export interface BrainVersion {
  version_id: string;
  brain_id: string;
  settings_id: string;
  version_number: number;
  playbook_id: string;
  playbook_name: string;
  doctrine_entry_count: number;
  training_job_id: string | null;
  parent_version_id: string | null;
  notes: string;
  scorecard: BrainScorecard;
  rules: BrainRule[];
  rules_count: number;
  created_at: string;
}

export interface BrainVersionDetail extends BrainVersion {
  doctrine_entry_ids: string[];
  doctrine_entries: DoctrineEntry[];
  playbook: DefensePlaybook | null;
  match_ids: string[];
}

export interface Brain {
  brain_id: string;
  settings_id: string;
  name: string;
  description: string;
  active_version_id: string | null;
  active_version_number: number | null;
  parent_brain_id: string | null;
  parent_version_id: string | null;
  status: "active" | "empty" | "archived";
  tags: string[];
  total_versions: number;
  best_win_rate: number | null;
  // Versions are now inlined by the API so version pickers can render
  // immediately without a follow-up getBrain round-trip.
  versions: BrainVersion[];
  created_at: string;
}

export interface BrainDetail extends Brain {
  active_version: BrainVersionDetail | null;
}

export interface AttackPattern {
  pattern_id: string;
  settings_id: string;
  canonical_description: string;
  feature_tags: string[];
  force_composition: Record<string, number>;
  target_profile: string;
  wave_count: number;
  total_plans_count: number;
  total_matches_count: number;
  best_defense_playbook_id: string | null;
  best_fitness_score: number | null;
  best_match_id: string | null;
}

export interface DoctrineEntry {
  entry_id: string;
  settings_id: string;
  category: string;
  principle_text: string;
  trigger_conditions: Record<string, unknown>;
  supporting_match_ids: string[];
  confidence_score: number;
  version: number;
  is_active: boolean;
  human_edited: boolean;
  created_at: string;
  updated_at: string;
}

// ==== Fetch helpers ====

async function fetchAPI<T>(path: string, options?: RequestInit): Promise<T> {
  // `cache: "no-store"` is critical here: in Next.js 16 / React 19, identical
  // client-side `fetch` calls within a render pass can be deduped/memoized,
  // causing polling loops (e.g. /training/jobs/{id}) to receive stale data
  // until a route remount. Forcing no-store guarantees every poll talks to
  // the network and reflects the current backend state.
  const res = await fetch(`${API_BASE}${path}`, {
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`API ${res.status}: ${body || res.statusText}`);
  }
  return res.json();
}

// ==== Settings ====

export const listSettings = () =>
  fetchAPI<{ settings: Settings[]; active_id: string | null }>("/settings");
export const getActiveSettings = () => fetchAPI<SettingsDetail>("/settings/active");
export const getSettings = (id: string) => fetchAPI<SettingsDetail>(`/settings/${id}`);
export const createSettingsFromScenario = (params: { name: string; scenario_path?: string; notes?: string }) =>
  fetchAPI<Settings>("/settings/from-scenario", { method: "POST", body: JSON.stringify(params) });
export const activateSettings = (id: string) =>
  fetchAPI<{ activated: string }>(`/settings/${id}/activate`, { method: "POST" });
export const deleteSettings = (id: string) =>
  fetchAPI<{ deleted: string }>(`/settings/${id}`, { method: "DELETE" });

// ==== Attack plans ====

export const listAttackPlans = () =>
  fetchAPI<{ plans: AttackPlan[]; total: number }>("/attack-plans");
export const getAttackPlan = (id: string) =>
  fetchAPI<AttackPlan>(`/attack-plans/${id}`);
export const generateRandomAttack = (count: number, base_seed: number = 1) =>
  fetchAPI<{ generated: number; plans: AttackPlan[] }>("/attack-plans/generate-random", {
    method: "POST",
    body: JSON.stringify({ count, base_seed }),
  });
export const generateAIAttack = (prompt: string) =>
  fetchAPI<AttackPlan>("/attack-plans/generate-ai", {
    method: "POST",
    body: JSON.stringify({ prompt }),
  });
export const deleteAttackPlan = (id: string) =>
  fetchAPI<{ deleted: string }>(`/attack-plans/${id}`, { method: "DELETE" });

// ==== Attack sets ====

export const listAttackSets = () =>
  fetchAPI<{ sets: AttackSet[] }>("/attack-sets");
export const getAttackSet = (id: string) =>
  fetchAPI<AttackSetDetail>(`/attack-sets/${id}`);
export const createAttackSet = (params: {
  name: string; description?: string; tags?: string[];
}) =>
  fetchAPI<AttackSet>("/attack-sets", {
    method: "POST",
    body: JSON.stringify({ description: "", tags: [], ...params }),
  });
export const updateAttackSet = (id: string, params: {
  name?: string; description?: string; tags?: string[];
}) =>
  fetchAPI<AttackSet>(`/attack-sets/${id}`, {
    method: "PATCH",
    body: JSON.stringify(params),
  });
export const deleteAttackSet = (id: string) =>
  fetchAPI<{ deleted: string }>(`/attack-sets/${id}`, { method: "DELETE" });
export interface GenerateStartResponse {
  status: "started" | "completed";
  mode: "random" | "ai";
  requested: number;
  completed: number;
  failed: number;
  started_at?: string;
  // Random mode returns the hydrated set; AI mode does not (poll for it).
  set?: AttackSetDetail;
}

export const generateIntoSet = (id: string, params: {
  mode: "random" | "ai"; count: number; seed?: number; prompt?: string;
}) =>
  fetchAPI<GenerateStartResponse>(`/attack-sets/${id}/generate`, {
    method: "POST",
    body: JSON.stringify(params),
  });

export interface GenerateStatus {
  set_id: string;
  in_progress: boolean;
  requested: number;
  completed: number;
  failed: number;
  remaining: number;
  errors: string[];
  mode: "ai" | "random" | null;
  started_at: string | null;
  finished_at: string | null;
  current_plan_count: number;
}

export const getGenerateStatus = (id: string) =>
  fetchAPI<GenerateStatus>(`/attack-sets/${id}/generate-status`);
export const addPlanToSet = (setId: string, planId: string) =>
  fetchAPI<AttackSet>(`/attack-sets/${setId}/plans/${planId}`, { method: "POST" });
export const removePlanFromSet = (setId: string, planId: string) =>
  fetchAPI<AttackSet>(`/attack-sets/${setId}/plans/${planId}`, { method: "DELETE" });

// ==== Brains ====

export const listBrains = (includeArchived = false) =>
  fetchAPI<{ brains: Brain[] }>(
    `/brains${includeArchived ? "?include_archived=true" : ""}`,
  );
export const getBrain = (id: string) =>
  fetchAPI<BrainDetail>(`/brains/${id}`);
export const createBrain = (params: { name: string; description?: string; tags?: string[] }) =>
  fetchAPI<Brain>("/brains", {
    method: "POST",
    body: JSON.stringify({ description: "", tags: [], ...params }),
  });
export const updateBrain = (id: string, params: {
  name?: string; description?: string; tags?: string[]; status?: string;
}) =>
  fetchAPI<Brain>(`/brains/${id}`, {
    method: "PATCH",
    body: JSON.stringify(params),
  });
export const deleteBrain = (id: string) =>
  fetchAPI<{ ok: boolean; deleted_versions: number }>(`/brains/${id}`, {
    method: "DELETE",
  });
export const activateBrainVersion = (brainId: string, versionId: string) =>
  fetchAPI<{ ok: boolean; active_version_id: string }>(
    `/brains/${brainId}/versions/${versionId}/activate`,
    { method: "POST" },
  );
export interface CompressResult {
  ok: boolean;
  error?: string;
  doctrine_removed: number;
  doctrine_removed_ids?: string[];
  rules_removed: number;
  rules_removed_names?: string[];
  doctrine_remaining?: number;
  rules_remaining?: number;
}
export const compressBrainVersion = (brainId: string, versionId: string) =>
  fetchAPI<CompressResult>(
    `/brains/${brainId}/versions/${versionId}/compress`,
    { method: "POST" },
  );

export interface BrainChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface BrainChatResponse {
  reply: string;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  cost_usd: number;
}

export const brainChat = (
  brainId: string,
  versionId: string,
  conversation: BrainChatTurn[],
) =>
  fetchAPI<BrainChatResponse>(
    `/brains/${brainId}/versions/${versionId}/chat`,
    {
      method: "POST",
      body: JSON.stringify({ conversation }),
    },
  );
export const getBrainVersion = (brainId: string, versionId: string) =>
  fetchAPI<BrainVersionDetail>(`/brains/${brainId}/versions/${versionId}`);
export const deleteBrainVersion = (brainId: string, versionId: string) =>
  fetchAPI<{ ok: boolean; deleted: string }>(
    `/brains/${brainId}/versions/${versionId}`,
    { method: "DELETE" },
  );
export const branchBrain = (params: {
  source_brain_id: string;
  source_version_id: string;
  new_name: string;
  new_description?: string;
}) =>
  fetchAPI<BrainDetail>("/brains/branch", {
    method: "POST",
    body: JSON.stringify({ new_description: "", ...params }),
  });

export interface BrainKnowledgeMatch {
  match_id: string;
  attack_plan_id: string;
  defense_playbook_id: string;
  outcome: string;
  fitness_score: number;
  total_civilian_casualties: number;
  capital_survived: boolean;
  version_number: number | null;
}

export interface BrainKnowledgePattern {
  pattern_id: string;
  canonical_description: string;
  feature_tags: string[];
  wave_count: number;
  matches_against_brain: number;
  wins_against_brain: number;
  win_rate: number;
  best_fitness: number;
}

export interface BrainKnowledge {
  brain: Brain;
  versions: BrainVersion[];
  active_version_id: string | null;
  doctrine_entries: DoctrineEntry[];
  playbook: DefensePlaybook | null;
  matches: BrainKnowledgeMatch[];
  patterns: BrainKnowledgePattern[];
}

export const getBrainKnowledge = (brainId: string) =>
  fetchAPI<BrainKnowledge>(`/brains/${brainId}/knowledge`);

// ==== Defense playbooks ====

export const listPlaybooks = () =>
  fetchAPI<{ playbooks: DefensePlaybook[]; total: number }>("/defense-playbooks");
export const getPlaybook = (id: string) =>
  fetchAPI<DefensePlaybook>(`/defense-playbooks/${id}`);
export const generateAIPlaybook = (prompt: string = "", similar_to_pattern_id?: string) =>
  fetchAPI<DefensePlaybook>("/defense-playbooks/generate-ai", {
    method: "POST",
    body: JSON.stringify({ prompt, similar_to_pattern_id: similar_to_pattern_id ?? null }),
  });
export const createBaselinePlaybook = () =>
  fetchAPI<DefensePlaybook>("/defense-playbooks/create-baseline", { method: "POST" });
export const deletePlaybook = (id: string) =>
  fetchAPI<{ deleted: string }>(`/defense-playbooks/${id}`, { method: "DELETE" });

// ==== Evaluation ====

export const runEvaluation = (params: {
  attack_plan_id: string;
  defense_playbook_id: string;
  analyze?: boolean;
  live_commander?: boolean;
}) =>
  fetchAPI<MatchResult>("/evaluation/run", {
    method: "POST",
    body: JSON.stringify({ analyze: false, live_commander: false, ...params }),
  });

export const getMatch = (id: string) =>
  fetchAPI<MatchResult>(`/evaluation/matches/${id}`);
export const getReplay = (id: string) =>
  fetchAPI<Replay>(`/evaluation/matches/${id}/replay`);
export const listMatches = (limit: number = 50) =>
  fetchAPI<{ matches: Array<Record<string, unknown>>; total: number }>(
    `/evaluation/matches?limit=${limit}`,
  );

// ==== Training ====

export const startTraining = (params: {
  attack_plan_ids: string[];
  defense_playbook_id?: string | null;
  extra_playbook_prompt?: string;
}) =>
  fetchAPI<{ job_id: string; status: string }>("/training/start", {
    method: "POST",
    body: JSON.stringify(params),
  });

export type SaveMode = "new_version" | "overwrite" | "fork_brain";

export const train = (params: {
  brain_id: string;
  attack_set_id?: string;                // legacy single-set
  attack_set_ids?: string[];             // preferred: one or more sets
  save_mode?: SaveMode;
  source_version_id?: string | null;
  new_brain_name?: string | null;
  extra_playbook_prompt?: string;
}) =>
  fetchAPI<{
    job_id: string;
    brain_id: string;
    attack_set_id: string | null;
    attack_set_ids: string[] | null;
    save_mode: SaveMode;
    progress_total: number;
  }>("/training/train", {
    method: "POST",
    body: JSON.stringify({
      save_mode: "new_version",
      source_version_id: null,
      new_brain_name: null,
      extra_playbook_prompt: "",
      ...params,
    }),
  });

export const getTrainingJob = (id: string) =>
  fetchAPI<TrainingJob>(`/training/jobs/${id}`);
export const listTrainingJobs = () =>
  fetchAPI<{ jobs: TrainingJob[] }>("/training/jobs");
export const stopTrainingJob = (id: string) =>
  fetchAPI<{ ok: boolean; status?: string; task_cancelled?: boolean; error?: string }>(
    `/training/jobs/${id}/stop`,
    { method: "POST" },
  );

// ==== Progression ====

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

export const getBrainProgression = (brainId: string) =>
  fetchAPI<BrainProgression>(`/progression/brains/${brainId}`);

export const compareVersions = (versionIds: string[], attackSetId?: string) => {
  const p = new URLSearchParams({ brain_version_ids: versionIds.join(",") });
  if (attackSetId) p.set("attack_set_id", attackSetId);
  return fetchAPI<CompareResponse>(`/progression/compare?${p}`);
};

export const getLeaderboard = () =>
  fetchAPI<{ rows: LeaderboardRow[] }>("/progression/leaderboard");

// ==== Knowledge ====

export interface KnowledgeBundle {
  settings_id: string;
  settings_name: string;
  counts: Record<string, number>;
  doctrine: DoctrineEntry[];
  patterns: AttackPattern[];
  playbooks: DefensePlaybook[];
  matches: Array<Record<string, unknown>>;
}

export const getKnowledgeBundle = (matches_limit: number = 50) =>
  fetchAPI<KnowledgeBundle>(`/knowledge/bundle?matches_limit=${matches_limit}`);

// ==== Live Arena ====

export interface LiveSession {
  session_id: string;
  batch_id: string;
  sim_index: number;
  settings_id: string;
  brain_id: string;
  brain_version_id: string | null;
  attack_plan_id: string | null;
  status: "pending" | "running" | "completed" | "failed";
  started_at: string;
  completed_at: string | null;
  error: string | null;
  match_id: string | null;
  outcome: string | null;
  fitness_score: number | null;
  casualties: number | null;
  commander_cost_usd: number;
  attacker_cost_usd: number;
  commander_calls: number;
  attacker_calls: number;
  proposed_doctrine_count: number;
  proposed_rules_count: number;
  current_tick: number;
  max_ticks: number;
}

export interface LiveBatch {
  batch_id: string;
  settings_id: string;
  brain_id: string;
  requested_sims: number;
  status: "running" | "completed" | "failed";
  started_at: string;
  completed_at: string | null;
  sessions: LiveSession[];
}

export const startLiveArena = (params: {
  brain_id: string;
  n_sims?: number;
  attack_plan_id?: string | null;
  max_ticks?: number;
  decide_interval_ticks?: number;
  llm_vs_llm?: boolean;
}) =>
  fetchAPI<{ batch_id: string; n_sims: number }>("/live-arena/start", {
    method: "POST",
    body: JSON.stringify({
      n_sims: 3,
      attack_plan_id: null,
      max_ticks: 600,
      decide_interval_ticks: 50,
      llm_vs_llm: false,
      ...params,
    }),
  });

export const listLiveArenaBatches = () =>
  fetchAPI<{ batches: LiveBatch[] }>("/live-arena");

export const getLiveArenaBatch = (batchId: string) =>
  fetchAPI<LiveBatch>(`/live-arena/${batchId}`);

// ==== Battle (slow real-time with human in the loop) ====

export interface BattleSuggestionItem {
  title: string;
  rationale: string;
  urgency: "high" | "medium" | "low";
  command: {
    type: "scramble" | "launch" | "intercept" | "patrol" | "rtb" | "hold";
    aircraft_type: string;
    count: number;
    from_base?: string | null;
    intercept_target?: string | null;
    aircraft_id?: string | null;
  };
}

export interface BattleSuggestionSet {
  suggestion_id: string;
  tick: number;
  sim_time_minutes: number;
  generated_at: string;
  situation: string;
  items: BattleSuggestionItem[];
  chosen_index: number | null;
  chosen_at_tick: number | null;
}

export interface BattleActionLogEntry {
  tick: number;
  sim_time_minutes: number;
  real_time: string;
  source: "user_pick" | "intel_inject" | "system";
  title: string;
  rationale: string;
  command: Record<string, unknown>;
}

export interface BattleIntelEntry {
  tick: number;
  sim_time_minutes: number;
  real_time: string;
  kind: string;
  summary: string;
  payload: Record<string, unknown>;
}

export interface BattleLessonEntry {
  tick: number;
  sim_time_minutes: number;
  real_time: string;
  kind: "auto" | "ai" | "user";
  summary: string;
}

export interface BattleAtoSummary {
  plan_id: string;
  plan_name: string;
  description: string;
  total_actions: number;
  by_aircraft_type: Record<string, number>;
  by_action_type: Record<string, number>;
  timeline_buckets: { early: number; mid: number; late: number };
  last_action_tick: number;
}

export interface BattleSession {
  session_id: string;
  settings_id: string;
  brain_id: string;
  brain_version_id: string;
  attack_plan_id: string;
  status: "pending" | "running" | "paused" | "completed" | "failed";
  is_paused: boolean;
  started_at: string;
  completed_at: string | null;
  outcome: string | null;
  match_id: string | null;
  error: string | null;

  tick_minutes: number;
  real_seconds_per_tick: number;
  advisor_interval_seconds: number;
  current_tick: number;
  max_ticks: number;
  sim_time_minutes: number;

  tick_history: ReplayTick[];
  tick_history_total: number;

  current_suggestions: BattleSuggestionSet | null;
  suggestions_history: BattleSuggestionSet[];

  action_log: BattleActionLogEntry[];
  intel_log: BattleIntelEntry[];
  lessons_log: BattleLessonEntry[];

  ato_summary: BattleAtoSummary | null;
  planning_assumptions: string[];
  recommendations_24h: string[];

  advisor_calls: number;
  advisor_cost_usd: number;
  advisor_input_tokens: number;
  advisor_output_tokens: number;
}

export interface BattleSessionSummary {
  session_id: string;
  settings_id: string;
  brain_id: string;
  brain_version_id: string;
  attack_plan_id: string;
  status: BattleSession["status"];
  current_tick: number;
  max_ticks: number;
  started_at: string;
  completed_at: string | null;
  outcome: string | null;
}

export const startBattle = (params: {
  brain_id: string;
  attack_plan_id: string;
  real_seconds_per_tick?: number;
  advisor_interval_seconds?: number;
  max_ticks?: number;
}) =>
  fetchAPI<{ session_id: string }>("/battle/start", {
    method: "POST",
    body: JSON.stringify({
      real_seconds_per_tick: 5,
      advisor_interval_seconds: 15,
      max_ticks: 240,
      ...params,
    }),
  });

export const listBattles = () =>
  fetchAPI<{ sessions: BattleSessionSummary[] }>("/battle");

export const getBattle = (sessionId: string, sinceTick: number = -1) =>
  fetchAPI<BattleSession>(
    `/battle/${sessionId}${sinceTick >= 0 ? `?since_tick=${sinceTick}` : ""}`,
  );

export const pickBattleSuggestion = (
  sessionId: string,
  params: { suggestion_id: string; index: number },
) =>
  fetchAPI<{ ok: boolean; queued_command: Record<string, unknown>; current_tick: number }>(
    `/battle/${sessionId}/pick`,
    { method: "POST", body: JSON.stringify(params) },
  );

export const injectBattleIntel = (
  sessionId: string,
  params: { kind: string; summary: string },
) =>
  fetchAPI<{ ok: boolean; current_tick: number }>(
    `/battle/${sessionId}/intel`,
    { method: "POST", body: JSON.stringify(params) },
  );

export const addBattleRecommendation = (
  sessionId: string,
  params: { text: string },
) =>
  fetchAPI<{ ok: boolean }>(
    `/battle/${sessionId}/recommendations`,
    { method: "POST", body: JSON.stringify(params) },
  );

export const pauseBattle = (sessionId: string) =>
  fetchAPI<{ ok: boolean; status: string }>(
    `/battle/${sessionId}/pause`,
    { method: "POST" },
  );

export const resumeBattle = (sessionId: string) =>
  fetchAPI<{ ok: boolean; status: string }>(
    `/battle/${sessionId}/resume`,
    { method: "POST" },
  );

export const stopBattle = (sessionId: string) =>
  fetchAPI<{ ok: boolean }>(
    `/battle/${sessionId}/stop`,
    { method: "POST" },
  );

export const getKnowledgeSummary = () =>
  fetchAPI<{ settings_id: string; settings_name: string; counts: Record<string, number> }>(
    "/knowledge/summary",
  );
export const listDoctrine = (category?: string) =>
  fetchAPI<{ entries: DoctrineEntry[]; total: number }>(
    category ? `/knowledge/doctrine?category=${category}` : "/knowledge/doctrine",
  );
export const listPatterns = () =>
  fetchAPI<{ patterns: AttackPattern[]; total: number }>("/knowledge/patterns");
export const listPatternMatches = (pattern_id: string, top_k: number = 10) =>
  fetchAPI<{ matches: Array<Record<string, unknown>> }>(
    `/knowledge/patterns/${pattern_id}/matches?top_k=${top_k}`,
  );
