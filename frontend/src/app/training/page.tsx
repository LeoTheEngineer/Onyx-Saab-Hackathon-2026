"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Header } from "@/components/mil/Header";
import { Panel, MetricRow } from "@/components/mil/Panel";
import {
  getBrain,
  getTrainingJob,
  listAttackSets,
  listBrains,
  listTrainingJobs,
  train,
  type AttackSet,
  type Brain,
  type BrainDetail,
  type SaveMode,
  type TrainingJob,
} from "@/lib/api";
import { invalidate } from "@/lib/cache";
import { useToast } from "@/components/mil/Toast";
import { PromptChips, TRAINING_EXTRA_PROMPT_CHIPS } from "@/components/mil/PromptChips";

export default function TrainingPage() {
  const toast = useToast();
  const [brains, setBrains] = useState<Brain[]>([]);
  const [sets, setSets] = useState<AttackSet[]>([]);
  const [jobs, setJobs] = useState<TrainingJob[]>([]);

  const [brainId, setBrainId] = useState<string>("");
  const [brainDetail, setBrainDetail] = useState<BrainDetail | null>(null);
  const [sourceVersionId, setSourceVersionId] = useState<string | null>(null);
  const [selectedSetIds, setSelectedSetIds] = useState<Set<string>>(new Set());
  const [saveMode, setSaveMode] = useState<SaveMode>("new_version");
  const [newBrainName, setNewBrainName] = useState("");
  const [extraPrompt, setExtraPrompt] = useState("");

  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<TrainingJob | null>(null);
  const [preJobBrain, setPreJobBrain] = useState<BrainDetail | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = async () => {
    try {
      const [b, s, j] = await Promise.all([
        listBrains(),
        listAttackSets(),
        listTrainingJobs(),
      ]);
      setBrains(b.brains);
      setSets(s.sets);
      setJobs(j.jobs);
      if (!brainId && b.brains[0]) setBrainId(b.brains[0].brain_id);
      if (selectedSetIds.size === 0 && s.sets[0]) {
        setSelectedSetIds(new Set([s.sets[0].set_id]));
      }
      // 5d: if any job is still pending/running on the backend, adopt it as
      // active so the page reflects in-flight work after a reload.
      if (!activeJobId) {
        const live = j.jobs.find(
          (job) => job.status === "pending" || job.status === "running",
        );
        if (live) setActiveJobId(live.job_id);
      }
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load brain detail when selected brain changes
  useEffect(() => {
    if (!brainId) {
      setBrainDetail(null);
      setSourceVersionId(null);
      return;
    }
    getBrain(brainId)
      .then((d) => {
        setBrainDetail(d);
        setSourceVersionId(d.active_version_id);
      })
      .catch((e) => setError(String(e)));
  }, [brainId]);

  // Auto-correct save mode when brain has no versions
  useEffect(() => {
    if (brainDetail && brainDetail.total_versions === 0 && saveMode !== "new_version") {
      setSaveMode("new_version");
    }
  }, [brainDetail, saveMode]);

  // Poll active job — light during run, full refresh once on completion (5h)
  useEffect(() => {
    if (!activeJobId) return;
    const tick = async () => {
      try {
        const job = await getTrainingJob(activeJobId);
        setActiveJob(job);
        // Mirror the live job into the history table so users see the same
        // status/phase/progress wherever they look.
        setJobs((prev) => {
          const has = prev.some((j) => j.job_id === job.job_id);
          if (has) {
            return prev.map((j) => (j.job_id === job.job_id ? job : j));
          }
          return [job, ...prev];
        });
        if (job.status === "completed" || job.status === "failed") {
          if (pollRef.current) clearInterval(pollRef.current);
          invalidate("kb");
          // One full refresh now that something meaningful changed
          await refresh();
          if (brainId) {
            getBrain(brainId).then(setBrainDetail).catch(() => {});
          }
          if (job.status === "completed" && job.result_summary) {
            const wins = job.result_summary.wins ?? 0;
            const total = job.result_summary.total_matches ?? 0;
            toast.push({
              kind: "success",
              message: `Training complete · ${wins}/${total} wins`,
            });
            // 5g: auto-collapse the result card after 12s so the screen
            // settles back into the normal "ready to train" state. The
            // completed row stays in History permanently.
            setTimeout(() => {
              setActiveJobId((cur) => (cur === job.job_id ? null : cur));
              setActiveJob((cur) => (cur?.job_id === job.job_id ? null : cur));
            }, 12_000);
          } else if (job.status === "failed") {
            toast.push({
              kind: "error",
              message: `Training failed: ${job.error ?? "unknown"}`,
            });
          }
        }
      } catch (e) {
        setError(String(e));
      }
    };
    tick();
    pollRef.current = setInterval(tick, 2000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeJobId]);

  const selectedSets = sets.filter((s) => selectedSetIds.has(s.set_id));
  // Union plan_ids across selected sets (dedup)
  const unionedPlanIds = (() => {
    const seen = new Set<string>();
    for (const s of selectedSets) {
      for (const pid of s.plan_ids) seen.add(pid);
    }
    return seen;
  })();
  const planCount = unionedPlanIds.size;
  const nextVersionNumber = (brainDetail?.total_versions ?? 0) + 1;
  const sourceVersion = brainDetail?.versions.find(
    (v) => v.version_id === sourceVersionId,
  ) ?? null;

  // Rough time estimate: ~15s per simulation. Good enough to warn before
  // committing to a long run.
  const estimateMinutes = Math.max(1, Math.round((planCount * 15) / 60));
  const estimateText =
    estimateMinutes < 1
      ? "~<1 min"
      : estimateMinutes < 60
      ? `~${estimateMinutes} min`
      : `~${Math.round(estimateMinutes / 60)}h`;

  const toggleSetId = (sid: string) => {
    setSelectedSetIds((prev) => {
      const next = new Set(prev);
      if (next.has(sid)) next.delete(sid);
      else next.add(sid);
      return next;
    });
  };

  // A job is "live" while we're kicking it off (starting), or while the active
  // one is pending/running. Also treated as live if its status is unknown.
  const jobInFlight =
    !!activeJobId &&
    (!activeJob ||
      activeJob.status === "pending" ||
      activeJob.status === "running");

  const submitDisabled =
    starting ||
    jobInFlight ||
    !brainId ||
    selectedSetIds.size === 0 ||
    planCount === 0 ||
    (saveMode === "fork_brain" && !newBrainName.trim()) ||
    (saveMode === "overwrite" && !sourceVersionId);

  const phaseLabel = (phase: string | null | undefined): string => {
    switch (phase) {
      case "simulating": return "SIMULATING";
      case "analyzing":  return "ANALYZING";
      case "synthesizing": return "SYNTHESIZING DOCTRINE";
      case "finalizing": return "FINALIZING";
      case "done":       return "DONE";
      default:           return "STARTING";
    }
  };

  const submitLabel = useMemo(() => {
    if (jobInFlight) {
      const phase = phaseLabel(activeJob?.phase);
      const showProgress =
        activeJob &&
        (activeJob.phase === "simulating" || activeJob.phase === "analyzing") &&
        activeJob.progress_total > 0;
      const progress = showProgress
        ? ` ${activeJob!.progress_current}/${activeJob!.progress_total}`
        : "";
      return `◌ ${phase}${progress}`;
    }
    if (!brainDetail) return "SELECT A BRAIN";
    if (selectedSetIds.size === 0) return "SELECT AT LEAST ONE SET";
    if (planCount === 0) return "SELECTED SETS ARE EMPTY";
    const setSuffix =
      selectedSets.length === 1
        ? ""
        : ` ACROSS ${selectedSets.length} SETS`;
    if (saveMode === "new_version") {
      return `⚡ TRAIN ${brainDetail.name} → v${nextVersionNumber} ON ${planCount} PLANS${setSuffix}`;
    }
    if (saveMode === "overwrite") {
      const srcN = sourceVersion?.version_number ?? "?";
      return `⚡ RETRAIN ${brainDetail.name} v${srcN} ON ${planCount} PLANS${setSuffix}`;
    }
    return `⚡ FORK → TRAIN NEW BRAIN ON ${planCount} PLANS${setSuffix}`;
  }, [
    brainDetail,
    selectedSetIds,
    selectedSets,
    planCount,
    saveMode,
    nextVersionNumber,
    sourceVersion,
    jobInFlight,
    activeJob,
  ]);

  const onTrain = async () => {
    if (!brainId || selectedSetIds.size === 0) return;
    // Guard against double-submission even if the button state somehow lags.
    if (starting || jobInFlight) return;
    setStarting(true);
    setError(null);
    try {
      // Snapshot brain detail BEFORE the job so we can show a delta on completion
      setPreJobBrain(brainDetail);
      const res = await train({
        brain_id: brainId,
        attack_set_ids: Array.from(selectedSetIds),
        save_mode: saveMode,
        source_version_id: sourceVersionId,
        new_brain_name: saveMode === "fork_brain" ? newBrainName.trim() : null,
        extra_playbook_prompt: extraPrompt,
      });
      // 5f: optimistic stub so the row appears in history immediately.
      const stub: TrainingJob = {
        job_id: res.job_id,
        settings_id: brainDetail?.settings_id ?? "",
        status: "pending",
        phase: "simulating",
        progress_current: 0,
        progress_total: planCount,
        started_at: new Date().toISOString(),
        completed_at: null,
        brain_id: brainId,
        attack_set_id: Array.from(selectedSetIds)[0] ?? null,
        save_mode: saveMode,
        result_brain_version_id: null,
        source_version_id: sourceVersionId,
        result_summary: null,
        error: null,
      };
      setJobs((prev) => [stub, ...prev]);
      setActiveJobId(res.job_id);
      setActiveJob(stub);
      toast.push({
        message: `Training started · ${planCount} plan${
          planCount === 1 ? "" : "s"
        } · est. ${estimateText}`,
      });
    } catch (e) {
      setError(String(e));
      toast.push({ kind: "error", message: String(e) });
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 p-6 max-w-[1700px] mx-auto w-full">
        <div className="mb-6">
          <h1 className="mil-heading text-2xl mb-1">⚡ TRAIN</h1>
          <p className="text-dim text-sm tracking-wider">
            BRAIN × ATTACK SET → NEW BRAIN VERSION
          </p>
        </div>

        {error && (
          <div className="mil-panel mb-4 p-3 border-red-900/50">
            <span className="text-danger text-xs">⚠ {error}</span>
          </div>
        )}

        <div className="grid grid-cols-3 gap-4 mb-4">
          {/* ① BRAIN */}
          <Panel title="① BRAIN" badge={brainDetail ? `v${brainDetail.total_versions || 0} TOTAL` : ""}>
            <div className="space-y-3">
              <div>
                <div className="mil-label mb-1">Brain</div>
                <select
                  value={brainId}
                  onChange={(e) => setBrainId(e.target.value)}
                  className="mil-select"
                >
                  <option value="">— Pick a brain —</option>
                  {brains.map((b) => (
                    <option key={b.brain_id} value={b.brain_id}>
                      {b.name}
                      {b.active_version_number ? ` (v${b.active_version_number})` : " (empty)"}
                    </option>
                  ))}
                </select>
              </div>
              {brainDetail && brainDetail.versions.length > 0 && (
                <div>
                  <div className="mil-label mb-1">Source version</div>
                  <select
                    className="mil-select"
                    value={sourceVersionId ?? ""}
                    onChange={(e) => setSourceVersionId(e.target.value)}
                  >
                    {brainDetail.versions.map((v) => {
                      const isActive = v.version_id === brainDetail.active_version_id;
                      const wr = v.scorecard.win_rate;
                      const wrStr =
                        wr !== undefined ? ` · ${Math.round(wr * 100)}% wins` : "";
                      return (
                        <option key={v.version_id} value={v.version_id}>
                          v{v.version_number}
                          {isActive ? " (active)" : ""}
                          {wrStr}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}
              {brainDetail && brainDetail.total_versions === 0 && (
                <div className="text-[11px] text-dim italic">
                  Empty brain — this run will create v1.
                </div>
              )}
              <Link
                href="/brains"
                className="mil-btn mil-btn-sm w-full text-center no-underline"
              >
                MANAGE BRAINS →
              </Link>
            </div>
          </Panel>

          {/* ② ATTACK SETS (multi-select) */}
          <Panel
            title="② ATTACK SETS"
            badge={
              selectedSets.length === 0
                ? "NONE"
                : selectedSets.length === 1
                ? `${planCount} PLANS`
                : `${planCount} PLANS · ${selectedSets.length} SETS`
            }
          >
            <div className="space-y-3">
              <div>
                <div className="mil-label mb-1">
                  Pick one or more sets
                </div>
                {sets.length === 0 ? (
                  <div className="text-[11px] text-dim italic">
                    No attack sets yet.
                  </div>
                ) : (
                  <div className="max-h-60 overflow-y-auto space-y-1 border border-mil p-1">
                    {sets.map((s) => {
                      const picked = selectedSetIds.has(s.set_id);
                      return (
                        <label
                          key={s.set_id}
                          className="flex items-start gap-2 p-2 text-[11px] cursor-pointer hover:bg-surface-1"
                          style={{
                            background: picked ? "var(--surface-2)" : undefined,
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={picked}
                            onChange={() => toggleSetId(s.set_id)}
                            className="accent-green-400 mt-0.5"
                          />
                          <span className="flex-1">
                            <span className="mil-value">{s.name}</span>
                            <span className="text-dim text-[10px] block">
                              {s.plan_count} plans · {s.source}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
                {sets.length > 1 && (
                  <div className="flex gap-1 mt-2">
                    <button
                      type="button"
                      className="mil-btn mil-btn-sm flex-1"
                      onClick={() =>
                        setSelectedSetIds(new Set(sets.map((s) => s.set_id)))
                      }
                    >
                      SELECT ALL
                    </button>
                    <button
                      type="button"
                      className="mil-btn mil-btn-sm flex-1"
                      onClick={() => setSelectedSetIds(new Set())}
                    >
                      CLEAR
                    </button>
                  </div>
                )}
              </div>
              {selectedSets.length > 0 && (
                <>
                  <MetricRow label="Sets" value={selectedSets.length} />
                  <MetricRow label="Plans (deduped)" value={planCount} accent />
                  <MetricRow label="Est. time" value={estimateText} />
                </>
              )}
              <Link
                href="/attacks"
                className="mil-btn mil-btn-sm w-full text-center no-underline"
              >
                MANAGE SETS →
              </Link>
            </div>
          </Panel>

          {/* ③ SAVE MODE */}
          <Panel title="③ SAVE MODE">
            <div className="space-y-2">
              <label
                className="flex items-start gap-2 text-xs p-2 border border-mil cursor-pointer"
                style={{
                  background: saveMode === "new_version" ? "var(--surface-2)" : undefined,
                }}
              >
                <input
                  type="radio"
                  className="accent-green-400 mt-0.5"
                  checked={saveMode === "new_version"}
                  onChange={() => setSaveMode("new_version")}
                />
                <span>
                  <span className="mil-value">New version</span>
                  <span className="text-dim text-[10px] block">
                    Append v{nextVersionNumber} to {brainDetail?.name ?? "brain"}
                  </span>
                </span>
              </label>
              <label
                className={`flex items-start gap-2 text-xs p-2 border border-mil ${
                  brainDetail && brainDetail.total_versions === 0
                    ? "opacity-40 cursor-not-allowed"
                    : "cursor-pointer"
                }`}
                style={{
                  background: saveMode === "overwrite" ? "var(--surface-2)" : undefined,
                }}
              >
                <input
                  type="radio"
                  className="accent-green-400 mt-0.5"
                  checked={saveMode === "overwrite"}
                  onChange={() => setSaveMode("overwrite")}
                  disabled={!brainDetail || brainDetail.total_versions === 0}
                />
                <span>
                  <span className="mil-value">Overwrite source</span>
                  <span className="text-dim text-[10px] block">
                    Replace selected version in place (no history gain)
                  </span>
                </span>
              </label>
              <label
                className={`flex items-start gap-2 text-xs p-2 border border-mil cursor-pointer`}
                style={{
                  background: saveMode === "fork_brain" ? "var(--surface-2)" : undefined,
                }}
              >
                <input
                  type="radio"
                  className="accent-green-400 mt-0.5"
                  checked={saveMode === "fork_brain"}
                  onChange={() => setSaveMode("fork_brain")}
                />
                <span>
                  <span className="mil-value">Fork as new brain</span>
                  <span className="text-dim text-[10px] block">
                    Clone this brain; training becomes its v1
                  </span>
                </span>
              </label>
              {saveMode === "fork_brain" && (
                <input
                  className="mil-input mt-1"
                  placeholder="New brain name"
                  value={newBrainName}
                  onChange={(e) => setNewBrainName(e.target.value)}
                />
              )}
              <hr className="mil-divider" />
              <div>
                <div className="mil-label mb-1">Extra prompt (optional)</div>
                <PromptChips
                  chips={TRAINING_EXTRA_PROMPT_CHIPS}
                  onPick={setExtraPrompt}
                />
                <textarea
                  className="mil-textarea"
                  rows={2}
                  value={extraPrompt}
                  onChange={(e) => setExtraPrompt(e.target.value)}
                  placeholder="Tap a preset above or write your own guidance."
                />
              </div>
            </div>
          </Panel>
        </div>

        <button
          onClick={onTrain}
          disabled={submitDisabled}
          className="mil-btn mil-btn-primary w-full py-3 text-sm"
        >
          {starting ? "◌ STARTING..." : submitLabel}
        </button>
        <p className="text-[10px] text-dim text-center mb-4 mt-1 h-3">
          {jobInFlight
            ? "A training job is already running. Wait for it to finish before starting another."
            : planCount > 0 && !starting
            ? `Est. ${estimateText} · one simulation per plan, LLM analysis per match`
            : ""}
        </p>

        {/* Active job — phase-aware */}
        {activeJob && (() => {
          const isDone = activeJob.status === "completed";
          const isFailed = activeJob.status === "failed";
          const phase = activeJob.phase ?? null;
          const showBar = !isDone && !isFailed && (phase === "simulating" || phase === "analyzing") && activeJob.progress_total > 0;
          const phaseDescription = (() => {
            if (isFailed) return "Failed";
            if (isDone) return "Complete";
            switch (phase) {
              case "simulating":
                return `Running ${activeJob.progress_current}/${activeJob.progress_total} simulations in parallel`;
              case "analyzing":
                return `Analyzing ${activeJob.progress_current}/${activeJob.progress_total} matches with Claude`;
              case "synthesizing":
                return "Synthesizing doctrine updates from match takeaways…";
              case "finalizing":
                return "Saving brain version + match results…";
              default:
                return "Starting up…";
            }
          })();
          const badgeText = isDone
            ? "COMPLETE"
            : isFailed
            ? "FAILED"
            : phaseLabel(phase);
          return (
          <Panel title="CURRENT JOB" badge={badgeText}>
            <div className="space-y-2">
              <div className="font-mono text-[10px] text-dim">{activeJob.job_id}</div>
              <div className="text-xs">{phaseDescription}</div>
              {showBar && (
                <div className="h-1.5 bg-surface-1 overflow-hidden">
                  <div
                    className="h-full transition-all"
                    style={{
                      width: `${
                        (activeJob.progress_current /
                          Math.max(activeJob.progress_total, 1)) *
                        100
                      }%`,
                      background: "var(--accent)",
                    }}
                  />
                </div>
              )}
              {!isDone && !isFailed && phase && phase !== "simulating" && phase !== "analyzing" && (
                <div className="h-1.5 bg-surface-1 overflow-hidden relative">
                  <div
                    className="h-full absolute"
                    style={{
                      width: "30%",
                      background: "var(--accent)",
                      animation: "mil-indeterminate 1.6s ease-in-out infinite",
                    }}
                  />
                </div>
              )}
              {activeJob.status === "completed" && activeJob.result_summary && (
                <>
                  <hr className="mil-divider" />
                  <div className="text-sm mil-value-accent mb-1">
                    {(() => {
                      const prevN = preJobBrain?.versions.find(
                        (v) => v.version_id === activeJob.source_version_id,
                      )?.version_number;
                      return preJobBrain
                        ? `${preJobBrain.name} ${prevN ? `v${prevN}` : ""} → result version`
                        : "training complete";
                    })()}
                  </div>
                  <MetricRow
                    label="Matches"
                    value={activeJob.result_summary.total_matches ?? 0}
                  />
                  <MetricRow
                    label="Wins"
                    value={`${activeJob.result_summary.wins ?? 0}${
                      activeJob.result_summary.prev_scorecard?.wins !== undefined
                        ? ` (was ${activeJob.result_summary.prev_scorecard.wins})`
                        : ""
                    }`}
                    accent
                  />
                  <MetricRow
                    label="Avg fitness"
                    value={(activeJob.result_summary.avg_fitness ?? 0).toFixed(1)}
                  />
                  <MetricRow
                    label="Doctrine updates"
                    value={
                      (activeJob.result_summary.doctrine_updates?.additions ?? 0) +
                      (activeJob.result_summary.doctrine_updates?.reinforcements ?? 0) +
                      (activeJob.result_summary.doctrine_updates?.supersessions ?? 0)
                    }
                  />
                  {activeJob.result_brain_version_id && activeJob.brain_id && (
                    <Link
                      href={`/brains?id=${activeJob.brain_id}&v=${activeJob.result_brain_version_id}`}
                      className="mil-btn mil-btn-primary w-full text-center mt-2 no-underline"
                    >
                      VIEW NEW VERSION →
                    </Link>
                  )}
                </>
              )}
              {activeJob.error && (
                <div className="text-xs text-danger">{activeJob.error}</div>
              )}
            </div>
          </Panel>
          );
        })()}

        {/* History */}
        <div className="mt-4">
          <Panel title={`JOB HISTORY (${jobs.length})`}>
            <div className="max-h-[480px] overflow-y-auto">
              <table className="mil-table">
                <thead>
                  <tr>
                    <th>JOB</th>
                    <th>BRAIN</th>
                    <th>SET</th>
                    <th>MODE</th>
                    <th>VERSION</th>
                    <th>STATUS</th>
                    <th>WINS</th>
                    <th>STARTED</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((j) => {
                    const b = brains.find((x) => x.brain_id === j.brain_id);
                    const s = sets.find((x) => x.set_id === j.attack_set_id);
                    const newV = j.result_summary?.brain_version_id
                      ? brainDetail?.versions.find(
                          (v) => v.version_id === j.result_summary?.brain_version_id,
                        )?.version_number
                      : undefined;
                    return (
                      <tr key={j.job_id}>
                        <td className="font-mono text-[10px]">{j.job_id}</td>
                        <td>
                          {b && j.brain_id ? (
                            <Link
                              href={`/brains?id=${j.brain_id}`}
                              className="text-accent no-underline hover:underline"
                            >
                              {b.name}
                            </Link>
                          ) : j.brain_id ? (
                            <span className="font-mono text-[10px]">
                              {j.brain_id.substring(0, 12)}
                            </span>
                          ) : (
                            <span className="text-dim text-[10px]">(legacy)</span>
                          )}
                        </td>
                        <td>
                          {s ? (
                            s.name
                          ) : j.attack_set_id ? (
                            <span className="font-mono text-[10px]">
                              {j.attack_set_id.substring(0, 12)}
                            </span>
                          ) : (
                            <span className="text-dim">—</span>
                          )}
                        </td>
                        <td className="text-[10px]">{j.save_mode ?? "—"}</td>
                        <td className="font-mono">
                          {newV && j.brain_id && j.result_brain_version_id ? (
                            <Link
                              href={`/brains?id=${j.brain_id}&v=${j.result_brain_version_id}`}
                              className="text-accent no-underline hover:underline"
                            >
                              v{newV}
                            </Link>
                          ) : j.result_brain_version_id ? (
                            "✓"
                          ) : (
                            "—"
                          )}
                        </td>
                        <td>
                          <span
                            className={`mil-badge ${
                              j.status === "completed"
                                ? "mil-badge-win"
                                : j.status === "failed"
                                ? "mil-badge-loss"
                                : j.status === "running"
                                ? "mil-badge-running"
                                : "mil-badge-dim"
                            }`}
                          >
                            {j.status.toUpperCase()}
                          </span>
                        </td>
                        <td className="font-mono mil-value-accent">
                          {j.result_summary?.wins ?? "—"}
                        </td>
                        <td className="text-[10px] text-dim">
                          {j.started_at?.substring(11, 19)}
                        </td>
                        <td>
                          <button
                            onClick={() => setActiveJobId(j.job_id)}
                            className="mil-btn mil-btn-sm"
                          >
                            VIEW
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {jobs.length === 0 && (
                    <tr>
                      <td colSpan={9} className="text-center text-dim py-4">
                        [ no jobs yet ]
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      </main>
    </div>
  );
}
