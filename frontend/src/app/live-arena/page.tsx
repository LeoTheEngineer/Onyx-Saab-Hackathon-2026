"use client";

/**
 * LIVE ARENA — N parallel LLM-augmented sims watched through tabs.
 *
 * Concept (per the user's design):
 *  - Pick a Brain + (optional) Attack Plan + N (1..5).
 *  - LLM-vs-LLM toggle: if on, attack is purely LLM-driven (empty spine).
 *  - Hit RUN: backend kicks off N background sessions in parallel.
 *  - Each session shows up as a tab. Switching tabs preserves per-tab tick
 *    position so you can compare moments. The map shows live state when the
 *    session completes (we fetch the replay then).
 *  - Cost + observer findings (proposed doctrine / rules) per session.
 */

import { useEffect, useRef, useState } from "react";
import { Header } from "@/components/mil/Header";
import { Panel, MetricRow, OutcomeBadge } from "@/components/mil/Panel";
import { TacticalMap } from "@/components/mil/TacticalMap";
import {
  ReplayControls,
  type PlaybackSpeed,
  msPerTickFor,
} from "@/components/mil/ReplayControls";
import { EmptyState } from "@/components/mil/EmptyState";
import {
  startLiveArena,
  getLiveArenaBatch,
  getReplay,
  listAttackPlans,
  listBrains,
  type AttackPlan,
  type Brain,
  type LiveBatch,
  type LiveSession,
  type Replay,
} from "@/lib/api";

const POLL_INTERVAL_MS = 1500;

export default function LiveArenaPage() {
  // Inventory
  const [brains, setBrains] = useState<Brain[]>([]);
  const [plans, setPlans] = useState<AttackPlan[]>([]);

  // Form
  const [brainId, setBrainId] = useState<string>("");
  const [planId, setPlanId] = useState<string>("");
  const [nSims, setNSims] = useState<number>(3);
  const [llmVsLlm, setLlmVsLlm] = useState(false);
  const [interval, setInterval_] = useState<number>(50);
  const [maxTicks, setMaxTicks] = useState<number>(400);

  // Active batch state
  const [batch, setBatch] = useState<LiveBatch | null>(null);
  const [activeIdx, setActiveIdx] = useState<number>(0);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Per-session replays + tick state — keyed by sim_index. Switching tabs
  // restores each tab's last tick position (the user's main UX request).
  const [replays, setReplays] = useState<Record<number, Replay>>({});
  const [tickPerSim, setTickPerSim] = useState<Record<number, number>>({});
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaybackSpeed>(1);

  // Each sim has its own canvas tick float for smooth interpolation.
  const tickFloatRefs = useRef<Record<number, { current: number }>>({});

  // ===== Initial load =====
  useEffect(() => {
    Promise.all([listBrains(), listAttackPlans()])
      .then(([br, p]) => {
        setBrains(br.brains);
        setPlans(p.plans);
        if (br.brains[0]) setBrainId(br.brains[0].brain_id);
        if (p.plans[0]) setPlanId(p.plans[0].plan_id);
      })
      .catch((e) => setError(String(e)));
  }, []);

  // ===== Polling the active batch =====
  useEffect(() => {
    if (!batch) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const fresh = await getLiveArenaBatch(batch.batch_id);
        if (cancelled) return;
        setBatch(fresh);
        // For any newly completed session, fetch its replay once.
        for (const s of fresh.sessions) {
          if (
            s.status === "completed" &&
            s.match_id &&
            !replays[s.sim_index]
          ) {
            try {
              const rep = await getReplay(s.match_id);
              if (cancelled) return;
              setReplays((r) => ({ ...r, [s.sim_index]: rep }));
              setTickPerSim((t) => ({ ...t, [s.sim_index]: 0 }));
            } catch {
              /* ignore — will retry next poll */
            }
          }
        }
        if (fresh.status === "running") {
          setTimeout(tick, POLL_INTERVAL_MS);
        }
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    };
    const id = setTimeout(tick, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearTimeout(id);
    };
  }, [batch?.batch_id, batch?.status, replays]);

  // ===== Animation loop on the active sim =====
  const activeReplay = replays[activeIdx] ?? null;
  const activeTick = tickPerSim[activeIdx] ?? 0;
  const maxTick = activeReplay ? activeReplay.ticks.length - 1 : 0;

  const getRef = (idx: number) => {
    if (!tickFloatRefs.current[idx]) {
      tickFloatRefs.current[idx] = { current: 0 };
    }
    return tickFloatRefs.current[idx];
  };

  useEffect(() => {
    if (!isPlaying || !activeReplay) return;
    const ref = getRef(activeIdx);
    let raf = 0;
    let last = 0;
    const step = (now: number) => {
      if (!last) last = now;
      const dt = now - last;
      last = now;
      const msPerTick = msPerTickFor(speed);
      const delta = dt / msPerTick;
      let next = ref.current + delta;
      if (next >= maxTick) {
        next = maxTick;
        ref.current = next;
        setTickPerSim((t) => ({ ...t, [activeIdx]: maxTick }));
        setIsPlaying(false);
        return;
      }
      ref.current = next;
      const floored = Math.floor(next);
      setTickPerSim((t) => ({ ...t, [activeIdx]: floored }));
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, speed, activeIdx, activeReplay, maxTick]);

  const seek = (t: number) => {
    const ref = getRef(activeIdx);
    ref.current = t;
    setTickPerSim((tk) => ({ ...tk, [activeIdx]: Math.floor(t) }));
  };

  // ===== Run =====
  const onRun = async () => {
    if (!brainId) return;
    setRunning(true);
    setError(null);
    setReplays({});
    setTickPerSim({});
    tickFloatRefs.current = {};
    setActiveIdx(0);
    setIsPlaying(false);
    try {
      const res = await startLiveArena({
        brain_id: brainId,
        n_sims: nSims,
        attack_plan_id: llmVsLlm ? null : planId,
        llm_vs_llm: llmVsLlm,
        decide_interval_ticks: interval,
        max_ticks: maxTicks,
      });
      const b = await getLiveArenaBatch(res.batch_id);
      setBatch(b);
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  };

  const activeSession = batch?.sessions[activeIdx] ?? null;

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 p-6 max-w-[1900px] mx-auto w-full">
        <div className="mb-6 flex items-end justify-between">
          <div>
            <h1 className="mil-heading text-2xl mb-1">LIVE ARENA</h1>
            <p className="text-dim text-[11px] tracking-[0.18em] uppercase">
              N PARALLEL SIMS · LLM COMMANDER + LLM ATTACKER · OBSERVER LEARNS
            </p>
          </div>
          {batch && (
            <div className="flex items-center gap-2">
              <span
                className={`mil-dot ${
                  batch.status === "running" ? "mil-dot-active" : ""
                }`}
              />
              <span className="text-[11px] tracking-[0.14em] uppercase text-cyan">
                BATCH {batch.batch_id.slice(-6)} · {batch.status.toUpperCase()}
              </span>
            </div>
          )}
        </div>

        {error && (
          <div className="mil-panel mb-4 p-3" style={{ borderColor: "#5c1f1f" }}>
            <span className="text-danger text-xs">⚠ {error}</span>
          </div>
        )}

        {brains.length === 0 ? (
          <Panel title="SETUP NEEDED">
            <EmptyState
              title="No brains available"
              description="Train a brain first — Live Arena uses the brain's active version."
              ctaLabel="GO TO TRAINING →"
              ctaHref="/training"
            />
          </Panel>
        ) : (
          <div className="grid grid-cols-[320px_minmax(0,1fr)_320px] gap-4 items-start">
            {/* LEFT: Config */}
            <Panel title="ARENA CONFIG">
              <div className="space-y-3">
                <div>
                  <div className="mil-label mb-1">Brain (uses active version)</div>
                  <select
                    value={brainId}
                    onChange={(e) => setBrainId(e.target.value)}
                    className="mil-select"
                    disabled={running || batch?.status === "running"}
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

                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={llmVsLlm}
                    onChange={(e) => setLlmVsLlm(e.target.checked)}
                    disabled={running || batch?.status === "running"}
                  />
                  <span>LLM-vs-LLM (no scripted attack plan)</span>
                </label>

                {!llmVsLlm && (
                  <div>
                    <div className="mil-label mb-1">Attack plan (spine)</div>
                    <select
                      value={planId}
                      onChange={(e) => setPlanId(e.target.value)}
                      className="mil-select"
                      disabled={running || batch?.status === "running"}
                    >
                      {plans.map((p) => (
                        <option key={p.plan_id} value={p.plan_id}>
                          [{p.source.substring(0, 3).toUpperCase()}] {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <div className="mil-label mb-1">
                    Parallel sims · {nSims}
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={5}
                    value={nSims}
                    onChange={(e) => setNSims(Number(e.target.value))}
                    className="w-full"
                    disabled={running || batch?.status === "running"}
                  />
                </div>

                <div>
                  <div className="mil-label mb-1">
                    Decide every N ticks · {interval}
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    step={10}
                    value={interval}
                    onChange={(e) => setInterval_(Number(e.target.value))}
                    className="w-full"
                    disabled={running || batch?.status === "running"}
                  />
                </div>

                <div>
                  <div className="mil-label mb-1">
                    Max ticks · {maxTicks}
                  </div>
                  <input
                    type="range"
                    min={100}
                    max={1000}
                    step={50}
                    value={maxTicks}
                    onChange={(e) => setMaxTicks(Number(e.target.value))}
                    className="w-full"
                    disabled={running || batch?.status === "running"}
                  />
                </div>

                <button
                  className="mil-btn mil-btn-primary w-full"
                  onClick={onRun}
                  disabled={
                    running ||
                    !brainId ||
                    (!llmVsLlm && !planId) ||
                    batch?.status === "running"
                  }
                >
                  {running
                    ? "◌ STARTING…"
                    : batch?.status === "running"
                      ? "◌ RUNNING…"
                      : `▶ START ${nSims} SIM${nSims === 1 ? "" : "S"}`}
                </button>
                <p className="text-[10px] text-dim leading-snug mt-1">
                  Each sim is independent. LLM calls are gated by the decide
                  interval — a 400-tick run with 50-tick gating ≈ 8 LLM
                  calls/side.
                </p>
              </div>
            </Panel>

            {/* CENTER: Tabs + Active replay */}
            <div className="space-y-2">
              {batch && (
                <div className="flex items-center gap-1 border-b border-mil overflow-x-auto">
                  {batch.sessions.map((s, i) => (
                    <button
                      key={s.session_id}
                      onClick={() => setActiveIdx(i)}
                      className="px-3 py-2 text-[11px] font-mono tracking-wider whitespace-nowrap"
                      style={{
                        background:
                          activeIdx === i
                            ? "var(--surface-2)"
                            : "transparent",
                        borderBottom:
                          activeIdx === i
                            ? "2px solid var(--cyan)"
                            : "2px solid transparent",
                        color:
                          activeIdx === i ? "var(--cyan)" : "var(--text-dim)",
                      }}
                    >
                      <span className="mr-2">SIM {i + 1}</span>
                      <SessionStatusDot status={s.status} />
                      {s.outcome && (
                        <span className="ml-2 text-[10px]">
                          {s.outcome}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}

              <Panel
                title="TACTICAL DISPLAY"
                badge={
                  activeSession
                    ? activeSession.status === "completed"
                      ? "REPLAY"
                      : activeSession.status.toUpperCase()
                    : "STANDBY"
                }
              >
                <div className="mil-brackets">
                  <TacticalMap
                    replay={activeReplay}
                    tickFloatRef={getRef(activeIdx)}
                  />
                </div>
              </Panel>

              {activeReplay ? (
                <ReplayControls
                  totalTicks={maxTick}
                  currentTick={activeTick}
                  isPlaying={isPlaying}
                  speed={speed}
                  tickMinutes={5}
                  onTickChange={seek}
                  onTogglePlay={() => setIsPlaying((p) => !p)}
                  onSpeedChange={setSpeed}
                />
              ) : activeSession ? (
                <Panel title="WAITING">
                  {activeSession.status === "running" ? (
                    <>
                      <div className="text-xs text-dim mb-2">
                        Session running — replay loads when complete.
                      </div>
                      <ProgressBar
                        current={activeSession.current_tick}
                        total={activeSession.max_ticks}
                      />
                      <div className="flex justify-between text-[10px] text-dim font-mono mt-1 tabular-nums">
                        <span>
                          T+{String(activeSession.current_tick).padStart(4, "0")} /{" "}
                          {String(activeSession.max_ticks).padStart(4, "0")}
                        </span>
                        <span>
                          {Math.round(
                            (activeSession.current_tick / activeSession.max_ticks) *
                              100,
                          )}
                          %
                        </span>
                      </div>
                    </>
                  ) : activeSession.status === "failed" ? (
                    <div className="text-xs text-danger">
                      Failed: {activeSession.error ?? "unknown"}
                    </div>
                  ) : (
                    <div className="text-xs text-dim">Pending start…</div>
                  )}
                </Panel>
              ) : null}
            </div>

            {/* RIGHT: Active session details */}
            <div className="space-y-3">
              {activeSession ? (
                <>
                  <Panel
                    title={`SIM ${activeIdx + 1} STATUS`}
                    actions={
                      activeSession.outcome ? (
                        <OutcomeBadge outcome={activeSession.outcome} />
                      ) : null
                    }
                  >
                    <MetricRow
                      label="Status"
                      value={activeSession.status.toUpperCase()}
                    />
                    {activeSession.fitness_score !== null && (
                      <MetricRow
                        label="Fitness"
                        value={activeSession.fitness_score.toFixed(1)}
                        accent
                      />
                    )}
                    {activeSession.casualties !== null && (
                      <MetricRow
                        label="Casualties"
                        value={activeSession.casualties.toLocaleString("en-US")}
                      />
                    )}
                    <MetricRow
                      label="Match ID"
                      value={activeSession.match_id ?? "—"}
                    />
                  </Panel>

                  <Panel title="LLM ACCOUNTING">
                    <MetricRow
                      label="Defender calls"
                      value={activeSession.commander_calls}
                    />
                    <MetricRow
                      label="Defender cost"
                      value={`$${activeSession.commander_cost_usd.toFixed(4)}`}
                    />
                    <MetricRow
                      label="Attacker calls"
                      value={activeSession.attacker_calls}
                    />
                    <MetricRow
                      label="Attacker cost"
                      value={`$${activeSession.attacker_cost_usd.toFixed(4)}`}
                    />
                    <hr className="mil-divider" />
                    <MetricRow
                      label="Total cost"
                      value={`$${(
                        activeSession.commander_cost_usd +
                        activeSession.attacker_cost_usd
                      ).toFixed(4)}`}
                      accent
                    />
                  </Panel>

                  <Panel title="OBSERVER FINDINGS">
                    <MetricRow
                      label="Doctrine candidates"
                      value={activeSession.proposed_doctrine_count}
                    />
                    <MetricRow
                      label="Rule candidates"
                      value={activeSession.proposed_rules_count}
                    />
                    <p className="text-[10px] text-dim mt-2 leading-snug">
                      Findings are merged into the brain's library by the
                      training pipeline next time you train this brain.
                    </p>
                  </Panel>
                </>
              ) : (
                <Panel title="INSTRUCTIONS">
                  <div className="text-xs text-dim space-y-2 leading-relaxed">
                    <p>
                      Pick a brain, choose how many parallel sims, and press
                      START. Each sim runs the deterministic engine with an
                      LLM defender that consults doctrine + rules every N
                      ticks.
                    </p>
                    <p>
                      Toggle <span className="text-accent">LLM-vs-LLM</span>{" "}
                      to drop the scripted attack plan and have an LLM
                      attacker drive the offence too.
                    </p>
                    <p>
                      Switching tabs preserves each sim's playback position —
                      pause sim 1 at tick 200, jump to sim 3 at tick 50, come
                      back to sim 1 still at 200.
                    </p>
                  </div>
                </Panel>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

function ProgressBar({ current, total }: { current: number; total: number }) {
  const pct = total > 0 ? Math.min(100, (current / total) * 100) : 0;
  return (
    <div
      style={{
        height: 6,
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
          background: "var(--cyan)",
          transition: "width 0.3s linear",
        }}
      />
    </div>
  );
}

function SessionStatusDot({ status }: { status: LiveSession["status"] }) {
  const color =
    status === "running"
      ? "var(--cyan)"
      : status === "completed"
        ? "var(--gold)"
        : status === "failed"
          ? "#ffb4ab"
          : "var(--text-dim)";
  return (
    <span
      style={{
        display: "inline-block",
        width: 8,
        height: 8,
        background: color,
        borderRadius: 0,
      }}
    />
  );
}
