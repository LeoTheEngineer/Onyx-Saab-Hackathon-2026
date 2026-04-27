"use client";

/**
 * SIMULATION — Phase 7 unified workspace.
 *
 * Layout (locked decisions):
 *  ┌─────────────────────────────────────────────┐
 *  │  HEADER (4 tabs)                            │
 *  ├─────────────────────────────────────────────┤
 *  │ MODE SUB-TABS  [TRAIN · EVALUATE · REPLAY]  │
 *  ├─────────┬─────────────────────────┬─────────┤
 *  │ LEFT    │                         │ RIGHT   │
 *  │ RAIL    │   MAP (full-bleed)      │ RAIL    │
 *  │ (config)│   or TRAIN PANEL        │ (AI sum)│
 *  │ collap- │                         │ on      │
 *  │ sible   │                         │ demand  │
 *  ├─────────┴─────────────────────────┴─────────┤
 *  │ BOTTOM BAR (playback / progress)            │
 *  └─────────────────────────────────────────────┘
 *
 * Non-scrollable. Each rail has its own overflow-y-auto.
 *
 * Modes are coupled to a `?mode=` query param so deep-linking works
 * (e.g. open replay of a specific match: `/simulation?mode=replay&match=mtc-...`).
 */

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Header } from "@/components/mil/Header";
import { TacticalMap } from "@/components/mil/TacticalMap";
import {
  ReplayControls,
  type PlaybackSpeed,
  msPerTickFor,
} from "@/components/mil/ReplayControls";
import { EmptyState } from "@/components/mil/EmptyState";
import { useHotkeys } from "@/components/mil/useHotkeys";
import { MapLegendButton } from "@/components/mil/IconLegend";
import {
  getMatch,
  getReplay,
  getTrainingJob,
  listAttackPlans,
  listAttackSets,
  listBrains,
  listMatches,
  listTrainingJobs,
  runEvaluation,
  stopTrainingJob,
  train,
  type AttackPlan,
  type AttackSet,
  type Brain,
  type BrainVersion,
  type MatchResult,
  type Replay,
  type SaveMode,
  type TrainingJob,
} from "@/lib/api";

type Mode = "train" | "evaluate" | "replay";

const MODES: Array<{ id: Mode; label: string; sub: string }> = [
  { id: "train", label: "TRAIN", sub: "ATTACK SET → BRAIN VERSION" },
  { id: "evaluate", label: "EVALUATE", sub: "ATTACK PLAN × BRAIN" },
  { id: "replay", label: "REPLAY", sub: "PAST MATCHES" },
];

export default function SimulationPage() {
  return (
    <Suspense fallback={<SimulationSkeleton />}>
      <SimulationInner />
    </Suspense>
  );
}

function SimulationSkeleton() {
  return (
    <div className="h-screen flex flex-col">
      <Header />
      <div className="flex-1 flex items-center justify-center text-dim text-xs">
        loading…
      </div>
    </div>
  );
}

function SimulationInner() {
  const router = useRouter();
  const params = useSearchParams();
  const modeParam = (params.get("mode") as Mode) ?? "evaluate";
  const mode: Mode = MODES.some((m) => m.id === modeParam)
    ? modeParam
    : "evaluate";
  const matchId = params.get("match");

  const setMode = (m: Mode) => {
    const next = new URLSearchParams(params.toString());
    next.set("mode", m);
    // Drop mode-specific keys when switching tab — avoids stale state.
    if (m !== "replay") next.delete("match");
    router.replace(`/simulation?${next.toString()}`);
  };

  // In replay mode, a `?match=` URL re-uses Evaluate's flow so the same
  // map/playback layout shows. The decision lives here (not inside
  // ReplayModePanel) so children always call hooks in a stable order.
  const replayContent = matchId ? <EvaluateModePanel /> : <ReplayModePanel />;

  return (
    <div className="h-screen flex flex-col" style={{ overflow: "hidden" }}>
      <Header />
      <ModeSubTabs current={mode} onChange={setMode} />
      <main
        className="flex-1 flex flex-col"
        style={{ minHeight: 0, overflow: "hidden" }}
      >
        {mode === "train" && <TrainModePanel />}
        {mode === "evaluate" && <EvaluateModePanel />}
        {mode === "replay" && replayContent}
      </main>
    </div>
  );
}

function ModeSubTabs({
  current,
  onChange,
}: {
  current: Mode;
  onChange: (m: Mode) => void;
}) {
  return (
    <div
      className="flex items-center gap-1 px-4 h-10 flex-shrink-0"
      style={{ borderBottom: "1px solid var(--mil)", background: "#161616" }}
    >
      {MODES.map((m) => {
        const active = m.id === current;
        return (
          <button
            key={m.id}
            onClick={() => onChange(m.id)}
            className="px-3 h-full text-[11px] tracking-[0.18em] uppercase font-bold flex items-center gap-2"
            style={{
              color: active ? "var(--cyan)" : "var(--text-dim)",
              borderBottom: active
                ? "2px solid var(--cyan)"
                : "2px solid transparent",
              background: active ? "rgba(0,229,255,0.04)" : "transparent",
            }}
          >
            {m.label}
            <span
              className="text-[9px] tracking-[0.12em] font-normal"
              style={{ color: active ? "var(--text-dim)" : "#5a5d65" }}
            >
              · {m.sub}
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ===========================================================================
// EVALUATE MODE — the screen.png-style replay/run page
// ===========================================================================

function EvaluateModePanel() {
  const router = useRouter();
  const params = useSearchParams();
  const preselectMatchId = params.get("match");

  // Inventory
  const [plans, setPlans] = useState<AttackPlan[]>([]);
  const [sets, setSets] = useState<AttackSet[]>([]);
  const [brains, setBrains] = useState<Brain[]>([]);

  // Selection
  const [filterSetId, setFilterSetId] = useState<string>(
    params.get("set") ?? "",
  );
  const [brainId, setBrainId] = useState<string>(params.get("brain") ?? "");
  const [versionId, setVersionId] = useState<string>(
    params.get("version") ?? "",
  );
  const [attackId, setAttackId] = useState<string>(params.get("plan") ?? "");
  const [analyze, setAnalyze] = useState(false);

  // Run state
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<MatchResult | null>(null);
  const [replay, setReplay] = useState<Replay | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Playback
  const [displayTick, setDisplayTick] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaybackSpeed>(1);
  const tickFloatRef = useRef<number>(0);

  // Rail visibility — collapse left rail once a sim is loaded so map can
  // expand. Right rail (AI summary) is on-demand.
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(false);

  // ==== Initial load ====
  useEffect(() => {
    Promise.all([listAttackPlans(), listBrains(), listAttackSets()])
      .then(([p, br, st]) => {
        setPlans(p.plans);
        setBrains(br.brains);
        setSets(st.sets);
        if (!attackId && !preselectMatchId && p.plans[0])
          setAttackId(p.plans[0].plan_id);
        if (!brainId && !preselectMatchId && br.brains[0])
          setBrainId(br.brains[0].brain_id);
      })
      .catch((e) => setError(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Default version when brain changes (use inlined versions from listBrains).
  useEffect(() => {
    if (!brainId) {
      setVersionId("");
      return;
    }
    const b = brains.find((x) => x.brain_id === brainId);
    if (!b) return;
    if (!b.versions.find((v) => v.version_id === versionId)) {
      setVersionId(b.active_version_id ?? b.versions.at(-1)?.version_id ?? "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brainId, brains]);

  // Mirror selections into URL (skip in preselect mode — that flow owns the URL).
  useEffect(() => {
    if (preselectMatchId) return;
    const next = new URLSearchParams(params.toString());
    next.set("mode", "evaluate");
    if (filterSetId) next.set("set", filterSetId);
    else next.delete("set");
    if (brainId) next.set("brain", brainId);
    else next.delete("brain");
    if (versionId) next.set("version", versionId);
    else next.delete("version");
    if (attackId) next.set("plan", attackId);
    else next.delete("plan");
    const target = `/simulation?${next.toString()}`;
    if (window.location.pathname + window.location.search !== target) {
      router.replace(target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterSetId, brainId, versionId, attackId, preselectMatchId]);

  // Preselect by match: load match + replay + restore brain/plan.
  useEffect(() => {
    if (!preselectMatchId) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const m = await getMatch(preselectMatchId);
        if (cancelled) return;
        setResult(m);
        setAttackId(m.attack_plan_id);
        const br = await listBrains();
        if (cancelled) return;
        for (const b of br.brains) {
          const v = b.versions.find(
            (x) => x.playbook_id === m.defense_playbook_id,
          );
          if (v) {
            setBrainId(b.brain_id);
            setVersionId(v.version_id);
            break;
          }
        }
        const rep = await getReplay(preselectMatchId);
        if (cancelled) return;
        setReplay(rep);
        tickFloatRef.current = 0;
        setDisplayTick(0);
        setLeftOpen(false);   // collapse config rail once a match is loaded
      } catch (e) {
        if (!cancelled) setError(String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preselectMatchId]);

  // Filtered plans by set
  const filteredPlans = useMemo<AttackPlan[]>(() => {
    if (!filterSetId) return plans;
    const s = sets.find((x) => x.set_id === filterSetId);
    if (!s) return plans;
    const allowed = new Set(s.plan_ids);
    return plans.filter((p) => allowed.has(p.plan_id));
  }, [plans, sets, filterSetId]);

  useEffect(() => {
    if (!attackId) return;
    if (!filteredPlans.some((p) => p.plan_id === attackId)) {
      setAttackId(filteredPlans[0]?.plan_id ?? "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterSetId]);

  // Resolved
  const brain = brains.find((b) => b.brain_id === brainId) ?? null;
  const selectedVersion: BrainVersion | null =
    brain?.versions.find((v) => v.version_id === versionId) ?? null;
  const playbookId = selectedVersion?.playbook_id ?? "";

  // ==== Playback animation ====
  const seekTo = useCallback((t: number) => {
    tickFloatRef.current = t;
    setDisplayTick(Math.floor(t));
  }, []);

  const togglePlay = useCallback(() => setIsPlaying((p) => !p), []);

  const rafRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number>(0);
  useEffect(() => {
    if (!replay || !isPlaying) {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      return;
    }
    const maxTick = replay.ticks.length - 1;
    lastTimeRef.current = 0;
    let lastInt = Math.floor(tickFloatRef.current);
    const step = (now: number) => {
      if (lastTimeRef.current === 0) lastTimeRef.current = now;
      const dt = now - lastTimeRef.current;
      lastTimeRef.current = now;
      const msPerTick = msPerTickFor(speed);
      const delta = dt / msPerTick;
      let next = tickFloatRef.current + delta;
      if (next >= maxTick) {
        next = maxTick;
        tickFloatRef.current = next;
        setDisplayTick(maxTick);
        setIsPlaying(false);
        return;
      }
      tickFloatRef.current = next;
      const floored = Math.floor(next);
      if (floored !== lastInt) {
        lastInt = floored;
        setDisplayTick(floored);
      }
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [isPlaying, speed, replay]);

  useHotkeys(
    replay
      ? [
          [
            "space",
            (e) => {
              e.preventDefault();
              togglePlay();
            },
          ],
          [
            "left",
            (e) => {
              e.preventDefault();
              seekTo(Math.max(0, displayTick - 1));
              setIsPlaying(false);
            },
          ],
          [
            "right",
            (e) => {
              e.preventDefault();
              seekTo(
                Math.min(replay.ticks.length - 1, displayTick + 1),
              );
              setIsPlaying(false);
            },
          ],
        ]
      : [],
    { enabled: !!replay },
  );

  // ==== Run ====
  const onRun = async () => {
    if (!attackId || !playbookId) return;
    setLoading(true);
    setError(null);
    setReplay(null);
    seekTo(0);
    try {
      const res = await runEvaluation({
        attack_plan_id: attackId,
        defense_playbook_id: playbookId,
        analyze,
      });
      setResult(res);
      const rep = await getReplay(res.match_id);
      setReplay(rep);
      seekTo(0);
      setLeftOpen(false);    // collapse rail once a result is loaded
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="flex-1 flex flex-col"
      style={{ minHeight: 0, overflow: "hidden" }}
    >
      {error && (
        <div
          className="px-4 py-2 text-[11px] flex-shrink-0"
          style={{
            background: "rgba(93,0,10,0.25)",
            borderBottom: "1px solid #5c1f1f",
            color: "#ffb4ab",
          }}
        >
          ⚠ {error}
        </div>
      )}

      <div
        className="flex-1 flex"
        style={{ minHeight: 0, overflow: "hidden" }}
      >
        {/* LEFT RAIL — config */}
        <RailLeft open={leftOpen} setOpen={setLeftOpen} title="CONFIG">
          <div className="space-y-3">
            <div>
              <div className="mil-label mb-1">Attack set (filter)</div>
              <select
                value={filterSetId}
                onChange={(e) => setFilterSetId(e.target.value)}
                className="mil-select"
              >
                <option value="">— All sets —</option>
                {sets.map((s) => (
                  <option key={s.set_id} value={s.set_id}>
                    {s.name} ({s.plan_count})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="mil-label mb-1">Attack plan</div>
              <select
                value={attackId}
                onChange={(e) => setAttackId(e.target.value)}
                className="mil-select"
              >
                {filteredPlans.length === 0 && (
                  <option value="">no plans match</option>
                )}
                {filteredPlans.map((p) => (
                  <option key={p.plan_id} value={p.plan_id}>
                    [{p.source.substring(0, 3).toUpperCase()}] {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="mil-label mb-1">Brain</div>
              <select
                value={brainId}
                onChange={(e) => setBrainId(e.target.value)}
                className="mil-select"
              >
                {brains.map((b) => (
                  <option key={b.brain_id} value={b.brain_id}>
                    {b.name}
                    {b.active_version_number
                      ? ` (v${b.active_version_number})`
                      : " (empty)"}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="mil-label mb-1">Version</div>
              <select
                value={versionId}
                onChange={(e) => setVersionId(e.target.value)}
                className="mil-select"
                disabled={!brain || brain.versions.length === 0}
              >
                {brain?.versions.map((v) => {
                  const isActive = v.version_id === brain.active_version_id;
                  return (
                    <option key={v.version_id} value={v.version_id}>
                      v{v.version_number}
                      {isActive ? " (active)" : ""}
                    </option>
                  );
                })}
              </select>
            </div>

            <label className="flex items-center gap-2 text-[11px]">
              <input
                type="checkbox"
                checked={analyze}
                onChange={(e) => setAnalyze(e.target.checked)}
                className="accent-green-400"
              />
              <span>Include AI analysis (~$0.10)</span>
            </label>

            <button
              onClick={onRun}
              disabled={loading || !attackId || !playbookId}
              className="mil-btn mil-btn-primary w-full"
            >
              {loading ? "◌ SIMULATING…" : "▶ RUN EVALUATION"}
            </button>
          </div>
        </RailLeft>

        {/* CENTER — full-bleed map */}
        <div
          className="flex-1 flex items-center justify-center"
          style={{
            minWidth: 0,
            background: "#0f0f0f",
          }}
        >
          {replay ? (
            <div className="w-full h-full p-2">
              <TacticalMap
                replay={replay}
                tickFloatRef={tickFloatRef}
                fit="contain"
              />
            </div>
          ) : (
            <EmptyState
              title={loading ? "Simulating…" : "No match loaded"}
              description={
                loading
                  ? "Running deterministic engine + LLM analysis"
                  : "Pick brain + plan in the left rail and press RUN."
              }
            />
          )}
        </div>

        {/* RIGHT RAIL — AI summary on demand */}
        <RailRight
          open={rightOpen}
          setOpen={setRightOpen}
          buttonLabel="AI SUMMARY"
          available={!!result?.ai_analysis_text}
        >
          {result && <ResultRailContent result={result} />}
        </RailRight>
      </div>

      {/* BOTTOM BAR — playback */}
      <div
        className="flex-shrink-0 px-3 py-2"
        style={{ borderTop: "1px solid var(--mil)", background: "#161616" }}
      >
        {replay ? (
          <ReplayControls
            totalTicks={replay.ticks.length - 1}
            currentTick={displayTick}
            isPlaying={isPlaying}
            speed={speed}
            tickMinutes={5}
            onTickChange={seekTo}
            onTogglePlay={togglePlay}
            onSpeedChange={setSpeed}
          />
        ) : (
          <div className="text-[11px] text-dim font-mono tracking-wider h-10 flex items-center justify-center">
            STANDBY · no replay loaded
          </div>
        )}
      </div>
    </div>
  );
}

// ===========================================================================
// REPLAY MODE — past matches list, click to load
// ===========================================================================

function ReplayModePanel() {
  // Note: SimulationInner routes to <EvaluateModePanel /> when `?match=` is
  // present, so this component only renders the match list view.
  const router = useRouter();
  const [matches, setMatches] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listMatches(50)
      .then((r) => setMatches(r.matches))
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div
      className="flex-1 flex"
      style={{ minHeight: 0, overflow: "hidden" }}
    >
      <div
        className="flex-1 flex flex-col"
        style={{ minHeight: 0, overflow: "hidden" }}
      >
        <div
          className="px-4 py-2 flex-shrink-0 flex items-center justify-between"
          style={{ borderBottom: "1px solid var(--mil)" }}
        >
          <span
            className="font-bold tracking-[0.18em] uppercase text-[12px]"
            style={{ color: "var(--cyan)" }}
          >
            MATCH HISTORY · {matches.length}
          </span>
          {loading && (
            <span className="text-[10px] text-dim">loading…</span>
          )}
        </div>
        {error && (
          <div
            className="px-4 py-2 text-[11px]"
            style={{
              background: "rgba(93,0,10,0.25)",
              borderBottom: "1px solid #5c1f1f",
              color: "#ffb4ab",
            }}
          >
            ⚠ {error}
          </div>
        )}
        <div className="flex-1 overflow-y-auto">
          {matches.length === 0 && !loading ? (
            <EmptyState
              title="No matches yet"
              description="Run an evaluation or train a brain to populate match history."
            />
          ) : (
            <table
              className="w-full text-[11px] font-mono"
              style={{ borderCollapse: "collapse" }}
            >
              <thead
                className="sticky top-0"
                style={{ background: "#161616" }}
              >
                <tr style={{ borderBottom: "1px solid var(--mil)" }}>
                  <Th>OUTCOME</Th>
                  <Th>FITNESS</Th>
                  <Th>CASUALTIES</Th>
                  <Th>CAPITAL</Th>
                  <Th>WHEN</Th>
                  <Th align="right">MATCH ID</Th>
                </tr>
              </thead>
              <tbody>
                {matches.map((m, i) => {
                  const matchId = String(m.match_id ?? "");
                  const outcome = String(m.outcome ?? "—");
                  const fitness = Number(m.fitness_score ?? 0);
                  const cas = Number(m.total_civilian_casualties ?? 0);
                  const capSurv = Boolean(m.capital_survived);
                  const when = String(m.created_at ?? "").slice(0, 19);
                  return (
                    <tr
                      key={matchId}
                      onClick={() => {
                        const next = new URLSearchParams();
                        next.set("mode", "replay");
                        next.set("match", matchId);
                        router.replace(`/simulation?${next.toString()}`);
                      }}
                      className="cursor-pointer hover:bg-[rgba(0,229,255,0.04)]"
                      style={{
                        borderBottom: "1px solid #1c1b1b",
                        background: i % 2 ? "rgba(28,27,27,0.3)" : "transparent",
                      }}
                    >
                      <Td>
                        <OutcomeChip outcome={outcome} />
                      </Td>
                      <Td>{fitness.toFixed(1)}</Td>
                      <Td>{cas.toLocaleString("en-US")}</Td>
                      <Td>
                        <span
                          style={{
                            color: capSurv ? "var(--cyan)" : "#ffb4ab",
                          }}
                        >
                          {capSurv ? "OK" : "LOST"}
                        </span>
                      </Td>
                      <Td>{when.replace("T", " ")}</Td>
                      <Td align="right">
                        <span className="text-dim">{matchId}</span>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

// ===========================================================================
// TRAIN MODE — replaces map with config + progress (no map)
// ===========================================================================

function TrainModePanel() {
  const params = useSearchParams();
  // Honor `?brain=...` in the URL so the Brain tab's "TRAIN" button can
  // deep-link in here with the right brain pre-selected.
  const urlBrain = params.get("brain") ?? "";

  const [brains, setBrains] = useState<Brain[]>([]);
  const [sets, setSets] = useState<AttackSet[]>([]);
  const [jobs, setJobs] = useState<TrainingJob[]>([]);

  const [brainId, setBrainId] = useState<string>(urlBrain);
  const [sourceVersionId, setSourceVersionId] = useState<string | null>(null);
  const [selectedSetIds, setSelectedSetIds] = useState<Set<string>>(new Set());
  const [saveMode, setSaveMode] = useState<SaveMode>("new_version");
  const [newBrainName, setNewBrainName] = useState("");
  const [extraPrompt, setExtraPrompt] = useState("");

  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<TrainingJob | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ==== Load inventory ====
  useEffect(() => {
    Promise.all([listBrains(), listAttackSets(), listTrainingJobs()])
      .then(([br, st, j]) => {
        setBrains(br.brains);
        setSets(st.sets);
        setJobs(j.jobs);
        // Pre-select the URL-provided brain if it exists, else first brain.
        // (urlBrain wins so deep links from /brain don't get clobbered.)
        if (urlBrain && br.brains.find((b) => b.brain_id === urlBrain)) {
          setBrainId(urlBrain);
        } else if (br.brains[0]) {
          setBrainId(br.brains[0].brain_id);
        }
        // Surface a recently-running job, if any.
        const running = j.jobs.find((jb) => jb.status === "running");
        if (running) setActiveJobId(running.job_id);
      })
      .catch((e) => setError(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const brain = brains.find((b) => b.brain_id === brainId) ?? null;

  useEffect(() => {
    if (!brain) {
      setSourceVersionId(null);
      return;
    }
    setSourceVersionId(
      brain.active_version_id ?? brain.versions.at(-1)?.version_id ?? null,
    );
  }, [brain]);

  // ==== Poll active job ====
  // Robust polling for the live demo:
  //   - 1s interval while running, never stops on the first non-running tick
  //     (we keep polling for ~3s afterward to catch the final result_summary
  //     and avoid a stuck "synthesizing, running" UI when the response that
  //     transitioned it slipped past us).
  //   - Re-poll immediately whenever the tab gains focus / becomes visible —
  //     no more "I had to navigate away and back to see it completed".
  //   - All cleanup is local to the effect closure (no shared ref) so a
  //     re-run can't leak intervals or stomp on a previous run's listeners.
  useEffect(() => {
    if (!activeJobId) {
      setActiveJob(null);
      return;
    }
    let cancelled = false;
    let interval: ReturnType<typeof setInterval> | null = null;
    let tailTimeout: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let terminalSeenAt: number | null = null;

    const poll = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const j = await getTrainingJob(activeJobId);
        if (cancelled) return;
        setActiveJob(j);
        if (j.status !== "running") {
          // Refresh the global jobs list now (so the recent-jobs panel
          // also reflects completion immediately).
          listTrainingJobs()
            .then((r) => {
              if (!cancelled) setJobs(r.jobs);
            })
            .catch(() => {});
          // Keep polling for a short tail (~3s) so any late writes to
          // result_summary land in the UI, then stop. This is the belt
          // -and-suspenders against the previous "stale-until-remount" bug.
          if (terminalSeenAt === null) {
            terminalSeenAt = Date.now();
            tailTimeout = setTimeout(() => {
              cancelled = true;
              if (interval) clearInterval(interval);
              interval = null;
            }, 3000);
          }
        }
      } catch (e) {
        if (!cancelled) setError(String(e));
      } finally {
        inFlight = false;
      }
    };

    // Initial poll fires immediately so the UI has fresh state from frame 1.
    poll();
    interval = setInterval(poll, 1000);

    // Tab/visibility refresh: when the user returns to this tab (or focuses
    // the window), kick off an immediate poll. Catches the case where the
    // OS throttled the interval while the tab was hidden.
    const onFocus = () => {
      if (!cancelled) poll();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible" && !cancelled) poll();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelled = true;
      if (interval) clearInterval(interval);
      if (tailTimeout) clearTimeout(tailTimeout);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [activeJobId]);

  // Manual one-shot refresh — exposed as a button on ActiveJobView so the
  // user always has an escape hatch if anything ever desyncs again.
  const refreshNow = useCallback(async () => {
    if (!activeJobId) return;
    try {
      const j = await getTrainingJob(activeJobId);
      setActiveJob(j);
      const r = await listTrainingJobs();
      setJobs(r.jobs);
    } catch (e) {
      setError(String(e));
    }
  }, [activeJobId]);

  const onToggleSet = (id: string) => {
    setSelectedSetIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // A job is "blocking" (form should be locked) only while it's actually
  // running. Completed / failed / cancelled jobs leave the form locked
  // would force the user to click CLEAR before starting a new training,
  // which is friction we don't need.
  const blockingJob =
    !!activeJobId &&
    activeJob !== null &&
    activeJob.status !== "completed" &&
    activeJob.status !== "failed" &&
    activeJob.status !== "cancelled";

  const canStart =
    !starting &&
    !blockingJob &&
    !!brainId &&
    selectedSetIds.size > 0 &&
    (saveMode !== "fork_brain" || newBrainName.trim().length > 0);

  const onStart = async () => {
    if (!canStart) return;
    setStarting(true);
    setError(null);
    try {
      const r = await train({
        brain_id: brainId,
        attack_set_ids: Array.from(selectedSetIds),
        save_mode: saveMode,
        source_version_id: sourceVersionId,
        new_brain_name: saveMode === "fork_brain" ? newBrainName.trim() : null,
        extra_playbook_prompt: extraPrompt,
      });
      setActiveJobId(r.job_id);
    } catch (e) {
      setError(String(e));
    } finally {
      setStarting(false);
    }
  };

  return (
    <div
      className="flex-1 flex"
      style={{ minHeight: 0, overflow: "hidden" }}
    >
      {/* LEFT — config form */}
      <div
        className="w-[400px] flex flex-col flex-shrink-0"
        style={{ borderRight: "1px solid var(--mil)" }}
      >
        <div
          className="px-3 py-2 flex-shrink-0"
          style={{
            borderBottom: "1px solid var(--mil)",
            background: "#161616",
          }}
        >
          <span
            className="font-bold tracking-[0.18em] uppercase text-[11px]"
            style={{ color: "var(--cyan)" }}
          >
            TRAINING CONFIG
          </span>
        </div>
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {error && (
            <div
              className="p-2 text-[11px] text-danger"
              style={{ border: "1px solid #5c1f1f" }}
            >
              ⚠ {error}
            </div>
          )}

          <div>
            <div className="mil-label mb-1">Brain</div>
            <select
              value={brainId}
              onChange={(e) => setBrainId(e.target.value)}
              className="mil-select"
              disabled={blockingJob}
            >
              {brains.map((b) => (
                <option key={b.brain_id} value={b.brain_id}>
                  {b.name}
                  {b.active_version_number
                    ? ` (v${b.active_version_number})`
                    : " (empty)"}
                </option>
              ))}
            </select>
          </div>

          {brain && brain.versions.length > 0 && (
            <div>
              <div className="mil-label mb-1">Source version (continue from)</div>
              <select
                value={sourceVersionId ?? ""}
                onChange={(e) => setSourceVersionId(e.target.value || null)}
                className="mil-select"
                disabled={blockingJob}
              >
                {brain.versions.map((v) => (
                  <option key={v.version_id} value={v.version_id}>
                    v{v.version_number}
                    {v.version_id === brain.active_version_id ? " (active)" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <div className="mil-label mb-1">
              Attack sets · {selectedSetIds.size} selected
            </div>
            <div
              className="space-y-1 max-h-48 overflow-y-auto p-1"
              style={{ border: "1px solid var(--mil)" }}
            >
              {sets.length === 0 && (
                <div className="text-[10px] text-dim">no sets — create some in DATA.</div>
              )}
              {sets.map((s) => (
                <label
                  key={s.set_id}
                  className="flex items-center gap-2 text-[11px] cursor-pointer p-1 hover:bg-[rgba(0,229,255,0.04)]"
                >
                  <input
                    type="checkbox"
                    checked={selectedSetIds.has(s.set_id)}
                    onChange={() => onToggleSet(s.set_id)}
                    disabled={blockingJob}
                  />
                  <span className="flex-1 truncate">{s.name}</span>
                  <span className="text-dim">{s.plan_count}p</span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <div className="mil-label mb-1">Save mode</div>
            <select
              value={saveMode}
              onChange={(e) => setSaveMode(e.target.value as SaveMode)}
              className="mil-select"
              disabled={blockingJob}
            >
              <option value="new_version">New version (default)</option>
              <option value="overwrite">Overwrite source version</option>
              <option value="fork_brain">Fork into new brain</option>
            </select>
          </div>

          {saveMode === "fork_brain" && (
            <div>
              <div className="mil-label mb-1">New brain name</div>
              <input
                type="text"
                value={newBrainName}
                onChange={(e) => setNewBrainName(e.target.value)}
                className="mil-input"
                disabled={blockingJob}
              />
            </div>
          )}

          <div>
            <div className="mil-label mb-1">Extra playbook prompt (optional)</div>
            <textarea
              value={extraPrompt}
              onChange={(e) => setExtraPrompt(e.target.value)}
              className="mil-input"
              rows={3}
              placeholder="e.g. prioritize standoff interception"
              disabled={blockingJob}
            />
          </div>

          <button
            onClick={onStart}
            disabled={!canStart}
            className="mil-btn mil-btn-primary w-full"
          >
            {starting ? "◌ STARTING…" : "▶ START TRAINING"}
          </button>
        </div>
      </div>

      {/* RIGHT — job progress + recent jobs */}
      <div className="flex-1 flex flex-col" style={{ minWidth: 0 }}>
        <div
          className="px-3 py-2 flex-shrink-0"
          style={{
            borderBottom: "1px solid var(--mil)",
            background: "#161616",
          }}
        >
          <span
            className="font-bold tracking-[0.18em] uppercase text-[11px]"
            style={{ color: "var(--cyan)" }}
          >
            ACTIVE JOB
          </span>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {activeJob ? (
            <ActiveJobView
              job={activeJob}
              onDone={() => setActiveJobId(null)}
              onRefresh={refreshNow}
            />
          ) : (
            <div className="text-[11px] text-dim">No active job. Configure on the left and press START.</div>
          )}

          <hr className="mil-divider my-4" />

          <div className="mil-label mb-2">RECENT JOBS · {jobs.length}</div>
          <div className="space-y-1">
            {jobs.slice(0, 12).map((j) => {
              const stripeColor =
                j.status === "completed"
                  ? "2px solid var(--cyan)"
                  : j.status === "failed"
                    ? "2px solid #ffb4ab"
                    : j.status === "cancelled"
                      ? "2px solid var(--text-dim)"
                      : "2px solid var(--gold)";
              const isRunning =
                j.status !== "completed"
                && j.status !== "failed"
                && j.status !== "cancelled";
              return (
                <button
                  key={j.job_id}
                  onClick={() => setActiveJobId(j.job_id)}
                  className="w-full text-left flex items-center justify-between gap-2 p-2 text-[11px] font-mono hover:bg-[rgba(0,229,255,0.04)]"
                  style={{
                    background: "rgba(28,27,27,0.4)",
                    borderLeft: stripeColor,
                  }}
                  title={
                    isRunning
                      ? "Click to view & stop this running job"
                      : "Click to view this job's summary"
                  }
                >
                  <span className="text-foreground truncate">{j.job_id}</span>
                  <span className="text-dim flex-shrink-0">
                    {j.phase ?? j.status} · {j.progress_current}/{j.progress_total}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function ActiveJobView({
  job,
  onDone,
  onRefresh,
}: {
  job: TrainingJob;
  onDone: () => void;
  onRefresh: () => void | Promise<void>;
}) {
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);

  const pct =
    job.progress_total > 0
      ? Math.min(100, (job.progress_current / job.progress_total) * 100)
      : 0;
  // The orchestrator runs an iterative-refinement loop on attack sets with
  // ≥2 plans: simulate→analyze→synthesize (mid)→ regen playbook → simulate
  // → analyze → synthesize (final) → finalize → done. So phases legitimately
  // bounce between simulating/analyzing/synthesizing. Surface that rather
  // than letting it look flaky. SYNTHESIZING in particular is one LLM call
  // with no per-item progress (up to ~60s on Sonnet) — show a friendlier
  // message so the user doesn't think "stuck on running…".
  const rawPhase = job.phase ?? job.status;
  const phaseLabel = rawPhase.toUpperCase();
  const phaseHint =
    rawPhase === "synthesizing"
      ? "DOCTRINE LLM CALL · up to ~60s"
      : rawPhase === "finalizing"
        ? "WRITING BRAIN VERSION"
        : rawPhase === "analyzing"
          ? "PER-MATCH AI ANALYSIS"
          : rawPhase === "simulating"
            ? "DETERMINISTIC ENGINE"
            : null;
  // Treat all three terminal states as "done" so completed UI applies to
  // cancellations too (cancelled jobs get a CLEAR button, not a STOP).
  const isDone =
    job.status === "completed"
    || job.status === "failed"
    || job.status === "cancelled";
  const isRunning = !isDone;

  const onStop = async () => {
    if (!confirm(`Stop training job ${job.job_id}?`)) return;
    setStopping(true);
    setStopError(null);
    try {
      const r = await stopTrainingJob(job.job_id);
      if (!r.ok) {
        setStopError(r.error ?? "stop failed");
      }
      // The polling loop above will pick up the new "cancelled" status
      // on its next tick (≤1.5s) — no need to mutate state here.
    } catch (e) {
      setStopError(String(e));
    } finally {
      setStopping(false);
    }
  };

  // Status pill color: cyan=completed, red=failed, gold=running, dim=cancelled.
  const statusColor =
    job.status === "completed"
      ? "var(--cyan)"
      : job.status === "failed"
        ? "#ffb4ab"
        : job.status === "cancelled"
          ? "var(--text-dim)"
          : "var(--gold)";

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div
            className="text-[11px] tracking-[0.18em] uppercase font-bold"
            style={{ color: "var(--cyan)" }}
          >
            {job.job_id}
          </div>
          <div className="text-[10px] text-dim font-mono mt-0.5">
            {/*
              Phases like SYNTHESIZING + FINALIZING set progress_total=0
              (single LLM call, no numeric meter). Hide the "0 / 0"
              cosmetic in those cases — show "{phase} · running…" instead
              so the bar doesn't look stuck on a zero count.
            */}
            {phaseLabel}
            {job.progress_total > 0
              ? ` · ${job.progress_current} / ${job.progress_total}`
              : isRunning
                ? " · running…"
                : ""}
          </div>
          {isRunning && phaseHint && (
            <div className="text-[10px] text-dim font-mono mt-0.5 italic">
              {phaseHint}
            </div>
          )}
        </div>
        <div className="flex gap-2 flex-shrink-0">
          {isRunning && (
            <>
              <button
                onClick={() => onRefresh()}
                className="mil-btn mil-btn-sm"
                title="Force a fresh poll. Polling already runs every second + on tab focus, but use this if anything ever looks stale."
              >
                ↻ REFRESH
              </button>
              <button
                onClick={onStop}
                disabled={stopping}
                className="mil-btn mil-btn-sm"
                style={{ color: "#ffb4ab", borderColor: "#5c1f1f" }}
                title="Cancel this training job. Best-effort: in-flight LLM calls and sims will be aborted; the brain version is NOT created."
              >
                {stopping ? "◌ STOPPING…" : "■ STOP"}
              </button>
            </>
          )}
          {isDone && (
            <button onClick={onDone} className="mil-btn mil-btn-sm">
              CLEAR
            </button>
          )}
        </div>
      </div>
      {stopError && (
        <div
          className="p-2 text-[11px] text-danger"
          style={{ border: "1px solid #5c1f1f" }}
        >
          ⚠ {stopError}
        </div>
      )}
      <div
        style={{
          height: 8,
          background: "rgba(67, 71, 79, 0.35)",
          position: "relative",
        }}
      >
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            height: "100%",
            width: `${pct}%`,
            background: statusColor,
            transition: "width 0.4s ease-out",
          }}
        />
      </div>

      {job.error && (
        <div
          className="p-2 text-[11px] text-danger"
          style={{ border: "1px solid #5c1f1f" }}
        >
          ⚠ {job.error}
        </div>
      )}

      {job.result_summary && (
        <div
          className="p-3 text-[11px] font-mono"
          style={{ background: "rgba(28,27,27,0.4)" }}
        >
          <div className="grid grid-cols-2 gap-y-1 gap-x-3">
            <span className="text-dim">Total matches</span>
            <span>{job.result_summary.total_matches ?? 0}</span>
            <span className="text-dim">Wins / Losses / Timeouts</span>
            <span>
              {job.result_summary.wins ?? 0} / {job.result_summary.losses ?? 0} / {job.result_summary.timeouts ?? 0}
            </span>
            <span className="text-dim">Avg fitness</span>
            <span>{(job.result_summary.avg_fitness ?? 0).toFixed(1)}</span>
            {job.result_summary.doctrine_updates && (
              <>
                <span className="text-dim">Doctrine ∆</span>
                <span>
                  +{job.result_summary.doctrine_updates.additions} ·{" "}
                  ↻{job.result_summary.doctrine_updates.reinforcements} ·{" "}
                  ⇄{job.result_summary.doctrine_updates.supersessions}
                </span>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// Layout primitives — collapsible rails
// ===========================================================================

function RailLeft({
  open,
  setOpen,
  title,
  children,
}: {
  open: boolean;
  setOpen: (v: boolean) => void;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <aside
      className="flex-shrink-0 flex flex-col"
      style={{
        width: open ? 320 : 32,
        borderRight: "1px solid var(--mil)",
        background: "#131313",
        transition: "width 0.18s",
      }}
    >
      <button
        onClick={() => setOpen(!open)}
        className="h-10 flex-shrink-0 flex items-center justify-between px-3 text-[11px] tracking-[0.18em] uppercase font-bold"
        style={{
          color: "var(--cyan)",
          borderBottom: "1px solid var(--mil)",
          background: "#161616",
        }}
      >
        {open ? (
          <>
            <span>{title}</span>
            <span className="text-[10px]">◀</span>
          </>
        ) : (
          <span style={{ writingMode: "vertical-rl", transform: "rotate(180deg)" }}>
            ▶ {title}
          </span>
        )}
      </button>
      {open && (
        <div className="flex-1 overflow-y-auto p-3">
          <div className="mb-3 flex items-center justify-end">
            <MapLegendButton />
          </div>
          {children}
        </div>
      )}
    </aside>
  );
}

function RailRight({
  open,
  setOpen,
  buttonLabel,
  available,
  children,
}: {
  open: boolean;
  setOpen: (v: boolean) => void;
  buttonLabel: string;
  available: boolean;
  children: React.ReactNode;
}) {
  return (
    <aside
      className="flex-shrink-0 flex flex-col"
      style={{
        width: open ? 360 : 32,
        borderLeft: "1px solid var(--mil)",
        background: "#131313",
        transition: "width 0.18s",
      }}
    >
      <button
        onClick={() => available && setOpen(!open)}
        disabled={!available}
        className="h-10 flex-shrink-0 flex items-center justify-between px-3 text-[11px] tracking-[0.18em] uppercase font-bold"
        style={{
          color: available
            ? open
              ? "var(--cyan)"
              : "var(--gold)"
            : "var(--text-dim)",
          borderBottom: "1px solid var(--mil)",
          background: "#161616",
          cursor: available ? "pointer" : "not-allowed",
        }}
        title={available ? "" : "Run an evaluation with AI analysis to see this"}
      >
        {open ? (
          <>
            <span className="text-[10px]">▶</span>
            <span>{buttonLabel}</span>
          </>
        ) : (
          <span style={{ writingMode: "vertical-rl" }}>◀ {buttonLabel}</span>
        )}
      </button>
      {open && <div className="flex-1 overflow-y-auto p-3">{children}</div>}
    </aside>
  );
}

function ResultRailContent({ result }: { result: MatchResult }) {
  return (
    <div className="space-y-3">
      <div>
        <div className="mil-label mb-1">OUTCOME</div>
        <OutcomeChip outcome={result.outcome} large />
      </div>
      <div>
        <div className="mil-label mb-1">METRICS</div>
        <div
          className="text-[11px] font-mono p-2 grid grid-cols-2 gap-y-0.5"
          style={{ background: "rgba(28,27,27,0.4)" }}
        >
          <span className="text-dim">Fitness</span>
          <span className="text-cyan">{result.fitness_score.toFixed(1)}</span>
          <span className="text-dim">Capital</span>
          <span>{result.metrics.capital_survived ? "OK" : "LOST"}</span>
          <span className="text-dim">Casualties</span>
          <span>{result.metrics.total_civilian_casualties.toLocaleString("en-US")}</span>
          <span className="text-dim">Cities defended</span>
          <span>{result.metrics.cities_defended} / 3</span>
          <span className="text-dim">Aircraft lost</span>
          <span>{result.metrics.aircraft_lost}</span>
          <span className="text-dim">Aircraft remaining</span>
          <span>{result.metrics.aircraft_remaining}</span>
          <span className="text-dim">Bases lost</span>
          <span>{result.metrics.bases_lost}</span>
          <span className="text-dim">Engagements</span>
          <span>{result.metrics.total_engagements}</span>
          <span className="text-dim">Air denial</span>
          <span>{(result.metrics.air_denial_score * 100).toFixed(0)}%</span>
        </div>
      </div>
      {result.ai_analysis_text && (
        <div>
          <div className="mil-label mb-1">AI ANALYSIS</div>
          <div className="text-[11px] leading-relaxed text-dim whitespace-pre-wrap">
            {result.ai_analysis_text}
          </div>
        </div>
      )}
      {result.ai_takeaways.length > 0 && (
        <div>
          <div className="mil-label mb-1">TAKEAWAYS</div>
          <div className="space-y-2">
            {result.ai_takeaways.map((t, i) => (
              <div
                key={i}
                className="p-2 text-[11px]"
                style={{
                  background: "rgba(28,27,27,0.4)",
                  borderLeft: "2px solid var(--gold)",
                }}
              >
                <div className="text-accent">{t.principle}</div>
                <div className="text-[10px] text-dim mt-1">
                  conf {(t.confidence * 100).toFixed(0)}% · {t.tags.join(", ")}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// Tiny presentational helpers
// ===========================================================================

function Th({
  children,
  align = "left",
}: {
  children: React.ReactNode;
  align?: "left" | "right";
}) {
  return (
    <th
      className="px-3 py-2 text-[10px] tracking-[0.18em] uppercase font-bold"
      style={{ textAlign: align, color: "var(--text-dim)" }}
    >
      {children}
    </th>
  );
}

function Td({
  children,
  align = "left",
}: {
  children: React.ReactNode;
  align?: "left" | "right";
}) {
  return (
    <td
      className="px-3 py-2"
      style={{ textAlign: align }}
    >
      {children}
    </td>
  );
}

function OutcomeChip({
  outcome,
  large = false,
}: {
  outcome: string;
  large?: boolean;
}) {
  const color =
    outcome === "WIN"
      ? "var(--cyan)"
      : outcome === "LOSS"
        ? "#ffb4ab"
        : outcome === "TIMEOUT"
          ? "var(--gold)"
          : "var(--text-dim)";
  return (
    <span
      className={`inline-block px-2 py-0.5 font-bold tracking-[0.16em] uppercase ${
        large ? "text-[14px]" : "text-[10px]"
      }`}
      style={{ border: `1px solid ${color}`, color }}
    >
      {outcome}
    </span>
  );
}
