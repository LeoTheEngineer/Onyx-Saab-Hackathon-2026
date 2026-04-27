"use client";

/**
 * COMPARE — side-by-side simulation playback for two brain versions vs.
 * the same attack plan. Replaces the deleted Progression page (R8).
 *
 * Design:
 *  - Bottom config bar selects (Brain A × Version A) and (Brain B × Version B)
 *    plus the shared Attack Plan.
 *  - "RUN COMPARE" fires both evaluations in parallel, fetches both replays,
 *    and unlocks a single shared ReplayControls bar.
 *  - Both maps animate from one displayTick. The shared timeline is the LONGER
 *    of the two replays; the side that finishes first freezes on its last tick
 *    and shows a result-overlay (WIN / LOSS / TIMEOUT, casualty count).
 */

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Header } from "@/components/mil/Header";
import { Panel, OutcomeBadge, MetricRow } from "@/components/mil/Panel";
import { TacticalMap } from "@/components/mil/TacticalMap";
import {
  ReplayControls,
  type PlaybackSpeed,
  msPerTickFor,
} from "@/components/mil/ReplayControls";
import { EmptyState } from "@/components/mil/EmptyState";
import { MapLegendButton } from "@/components/mil/IconLegend";
import {
  listAttackPlans,
  listAttackSets,
  listBrains,
  runEvaluation,
  getReplay,
  type AttackPlan,
  type AttackSet,
  type Brain,
  type BrainVersion,
  type MatchResult,
  type Replay,
} from "@/lib/api";

export default function ComparePage() {
  return (
    <Suspense fallback={<div className="p-6 text-dim text-xs">loading…</div>}>
      <CompareInner />
    </Suspense>
  );
}

type Side = "A" | "B";

function CompareInner() {
  // Inventory
  const [plans, setPlans] = useState<AttackPlan[]>([]);
  const [sets, setSets] = useState<AttackSet[]>([]);
  const [brains, setBrains] = useState<Brain[]>([]);

  // Selections
  const [filterSetId, setFilterSetId] = useState<string>("");
  const [attackId, setAttackId] = useState<string>("");
  const [brainAId, setBrainAId] = useState<string>("");
  const [versionA, setVersionA] = useState<string>("");
  const [brainBId, setBrainBId] = useState<string>("");
  const [versionB, setVersionB] = useState<string>("");

  // Results
  const [resultA, setResultA] = useState<MatchResult | null>(null);
  const [resultB, setResultB] = useState<MatchResult | null>(null);
  const [replayA, setReplayA] = useState<Replay | null>(null);
  const [replayB, setReplayB] = useState<Replay | null>(null);

  // Playback (shared)
  const [displayTick, setDisplayTick] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaybackSpeed>(1);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Each side has its own canvas tick float for smooth interp.
  const tickFloatA = useRef<number>(0);
  const tickFloatB = useRef<number>(0);
  const rafRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number>(0);

  // ===== Initial load =====
  useEffect(() => {
    Promise.all([listAttackPlans(), listBrains(), listAttackSets()])
      .then(([p, br, st]) => {
        setPlans(p.plans);
        setBrains(br.brains);
        setSets(st.sets);
        if (p.plans[0]) setAttackId(p.plans[0].plan_id);
        if (br.brains[0]) {
          setBrainAId(br.brains[0].brain_id);
          // Default B to second brain if available, else same as A.
          setBrainBId(br.brains[1]?.brain_id ?? br.brains[0].brain_id);
        }
      })
      .catch((e) => setError(String(e)));
  }, []);

  // Default versions when brains change.
  useEffect(() => {
    const b = brains.find((x) => x.brain_id === brainAId);
    if (!b) return;
    if (!b.versions.find((v) => v.version_id === versionA)) {
      setVersionA(b.active_version_id ?? b.versions.at(-1)?.version_id ?? "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brainAId, brains]);

  useEffect(() => {
    const b = brains.find((x) => x.brain_id === brainBId);
    if (!b) return;
    if (!b.versions.find((v) => v.version_id === versionB)) {
      setVersionB(b.active_version_id ?? b.versions.at(-1)?.version_id ?? "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brainBId, brains]);

  // ===== Filtered plans =====
  const filteredPlans: AttackPlan[] = (() => {
    if (!filterSetId) return plans;
    const s = sets.find((x) => x.set_id === filterSetId);
    if (!s) return plans;
    const allowed = new Set(s.plan_ids);
    return plans.filter((p) => allowed.has(p.plan_id));
  })();

  // ===== Resolved selections =====
  const brainA = brains.find((x) => x.brain_id === brainAId) ?? null;
  const brainB = brains.find((x) => x.brain_id === brainBId) ?? null;
  const versionAObj: BrainVersion | null =
    brainA?.versions.find((v) => v.version_id === versionA) ?? null;
  const versionBObj: BrainVersion | null =
    brainB?.versions.find((v) => v.version_id === versionB) ?? null;
  const playbookA = versionAObj?.playbook_id ?? "";
  const playbookB = versionBObj?.playbook_id ?? "";

  // ===== Run both =====
  const onRun = async () => {
    if (!attackId || !playbookA || !playbookB) return;
    setRunning(true);
    setError(null);
    setResultA(null);
    setResultB(null);
    setReplayA(null);
    setReplayB(null);
    setIsPlaying(false);
    seekTo(0);
    try {
      const [rA, rB] = await Promise.all([
        runEvaluation({ attack_plan_id: attackId, defense_playbook_id: playbookA }),
        runEvaluation({ attack_plan_id: attackId, defense_playbook_id: playbookB }),
      ]);
      setResultA(rA);
      setResultB(rB);
      const [repA, repB] = await Promise.all([
        getReplay(rA.match_id),
        getReplay(rB.match_id),
      ]);
      setReplayA(repA);
      setReplayB(repB);
      seekTo(0);
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  };

  // Shared timeline: max of both replays.
  const maxTick =
    Math.max(
      replayA ? replayA.ticks.length - 1 : 0,
      replayB ? replayB.ticks.length - 1 : 0,
    ) || 0;

  // Each side caps its own canvas tick at its own length.
  const seekTo = useCallback((t: number) => {
    const intT = Math.floor(t);
    setDisplayTick(intT);
    tickFloatA.current = t;
    tickFloatB.current = t;
  }, []);

  const togglePlay = useCallback(() => setIsPlaying((p) => !p), []);

  // ===== Animation loop =====
  useEffect(() => {
    if (!isPlaying || maxTick === 0) {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      return;
    }
    lastTimeRef.current = 0;
    let lastInt = Math.floor(tickFloatA.current);

    const step = (now: number) => {
      if (lastTimeRef.current === 0) lastTimeRef.current = now;
      const dt = now - lastTimeRef.current;
      lastTimeRef.current = now;
      const msPerTick = msPerTickFor(speed);
      const delta = dt / msPerTick;
      let next = tickFloatA.current + delta;
      if (next >= maxTick) {
        next = maxTick;
        tickFloatA.current = next;
        tickFloatB.current = next;
        setDisplayTick(maxTick);
        setIsPlaying(false);
        return;
      }
      tickFloatA.current = next;
      tickFloatB.current = next;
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
  }, [isPlaying, speed, maxTick]);

  // Per-side: is this replay finished at the current tick?
  const aEnded = replayA != null && displayTick >= replayA.ticks.length - 1;
  const bEnded = replayB != null && displayTick >= replayB.ticks.length - 1;

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 p-6 max-w-[1900px] mx-auto w-full">
        <div className="mb-6 flex items-end justify-between">
          <div>
            <h1 className="mil-heading text-2xl mb-1">COMPARE</h1>
            <p className="text-dim text-[11px] tracking-[0.18em] uppercase">
              TWO BRAIN VERSIONS // SAME ATTACK // SIDE BY SIDE
            </p>
          </div>
          {(replayA || replayB) && (
            <div className="flex items-center gap-2">
              <span className="mil-dot mil-dot-active" />
              <span className="text-[11px] tracking-[0.14em] uppercase text-cyan">
                DUAL FEED
              </span>
            </div>
          )}
        </div>

        {error && (
          <div className="mil-panel mb-4 p-3" style={{ borderColor: "#5c1f1f" }}>
            <span className="text-danger text-xs">⚠ {error}</span>
          </div>
        )}

        {brains.length < 1 ? (
          <Panel title="SETUP NEEDED">
            <EmptyState
              title="No brains to compare"
              description="Train at least one brain (two for a meaningful comparison)."
              ctaLabel="GO TO TRAINING →"
              ctaHref="/training"
            />
          </Panel>
        ) : (
          <>
            {/* Top: two map panes */}
            <div className="grid grid-cols-2 gap-4 mb-2">
              <SidePane
                side="A"
                brain={brainA}
                version={versionAObj}
                replay={replayA}
                tickFloat={tickFloatA}
                displayTick={displayTick}
                ended={aEnded}
                result={resultA}
                running={running}
              />
              <SidePane
                side="B"
                brain={brainB}
                version={versionBObj}
                replay={replayB}
                tickFloat={tickFloatB}
                displayTick={displayTick}
                ended={bEnded}
                result={resultB}
                running={running}
              />
            </div>

            {/* Shared playback */}
            {(replayA || replayB) && (
              <div className="mb-4">
                <ReplayControls
                  totalTicks={maxTick}
                  currentTick={displayTick}
                  isPlaying={isPlaying}
                  speed={speed}
                  tickMinutes={5}
                  onTickChange={seekTo}
                  onTogglePlay={togglePlay}
                  onSpeedChange={setSpeed}
                />
              </div>
            )}

            {/* Bottom: config bar */}
            <Panel
              title="CONFIG"
              actions={<MapLegendButton />}
            >
              <div className="grid grid-cols-[1fr_minmax(280px,1fr)_1fr_auto] gap-4 items-end">
                {/* SIDE A */}
                <div className="space-y-2">
                  <div className="text-[11px] tracking-[0.16em] uppercase text-cyan font-bold">
                    SIDE A
                  </div>
                  <BrainPicker
                    brains={brains}
                    brainId={brainAId}
                    versionId={versionA}
                    onBrain={setBrainAId}
                    onVersion={setVersionA}
                  />
                </div>

                {/* Shared attack */}
                <div className="space-y-2">
                  <div className="text-[11px] tracking-[0.16em] uppercase text-gold font-bold">
                    SHARED ATTACK
                  </div>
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
                        <option value="">no plans</option>
                      )}
                      {filteredPlans.map((p) => (
                        <option key={p.plan_id} value={p.plan_id}>
                          [{p.source.substring(0, 3).toUpperCase()}] {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* SIDE B */}
                <div className="space-y-2">
                  <div className="text-[11px] tracking-[0.16em] uppercase text-cyan font-bold">
                    SIDE B
                  </div>
                  <BrainPicker
                    brains={brains}
                    brainId={brainBId}
                    versionId={versionB}
                    onBrain={setBrainBId}
                    onVersion={setVersionB}
                  />
                </div>

                <button
                  onClick={onRun}
                  disabled={running || !attackId || !playbookA || !playbookB}
                  className="mil-btn mil-btn-primary self-end h-10 px-6"
                >
                  {running ? "◌ RUNNING…" : "▶ RUN COMPARE"}
                </button>
              </div>
            </Panel>
          </>
        )}
      </main>
    </div>
  );
}

// ===========================================================================

function SidePane({
  side,
  brain,
  version,
  replay,
  tickFloat,
  displayTick,
  ended,
  result,
  running,
}: {
  side: Side;
  brain: Brain | null;
  version: BrainVersion | null;
  replay: Replay | null;
  tickFloat: React.RefObject<number>;
  displayTick: number;
  ended: boolean;
  result: MatchResult | null;
  running: boolean;
}) {
  const label = brain
    ? `${brain.name}${version ? ` · v${version.version_number}` : ""}`
    : `SIDE ${side}`;
  return (
    <Panel
      title={`SIDE ${side} · ${label}`}
      badge={result ? result.outcome : running ? "RUNNING" : "STANDBY"}
    >
      <div className="mil-brackets relative">
        <TacticalMap replay={replay} tickFloatRef={tickFloat} />
        {/* Per-side outcome overlay: shown once this side's replay has ended
            but the shared timeline keeps moving. */}
        {ended && result && (
          <div
            className="absolute inset-0 flex items-center justify-center pointer-events-none"
            style={{ background: "rgba(15,15,15,0.72)" }}
          >
            <div
              className="px-5 py-3 text-center"
              style={{
                background: "rgba(15,15,15,0.92)",
                border: `2px solid ${result.outcome === "WIN" ? "var(--cyan)" : result.outcome === "LOSS" ? "#ffb4ab" : "var(--gold)"}`,
              }}
            >
              <div className="text-[11px] tracking-[0.18em] uppercase text-dim">
                FINAL · t+{replay ? replay.ticks.length - 1 : 0}
              </div>
              <div
                className="text-2xl font-bold tracking-[0.2em] uppercase mt-1"
                style={{
                  color:
                    result.outcome === "WIN"
                      ? "var(--cyan)"
                      : result.outcome === "LOSS"
                        ? "#ffb4ab"
                        : "var(--gold)",
                }}
              >
                {result.outcome}
              </div>
              <div className="text-[11px] mt-2 font-mono tabular-nums">
                Fitness {result.fitness_score.toFixed(1)} · Casualties{" "}
                {result.metrics.total_civilian_casualties.toLocaleString("en-US")}
              </div>
            </div>
          </div>
        )}
      </div>
      {/* Inline outcome strip (visible during playback, even before end) */}
      {result && (
        <div className="mt-2 grid grid-cols-3 gap-2 text-[11px]">
          <MetricRow label="Outcome" value={<OutcomeBadge outcome={result.outcome} />} />
          <MetricRow label="Fitness" value={result.fitness_score.toFixed(1)} accent />
          <MetricRow
            label="Capital"
            value={result.metrics.capital_survived ? "OK" : "LOST"}
            accent={result.metrics.capital_survived}
          />
        </div>
      )}
    </Panel>
  );
}

function BrainPicker({
  brains,
  brainId,
  versionId,
  onBrain,
  onVersion,
}: {
  brains: Brain[];
  brainId: string;
  versionId: string;
  onBrain: (id: string) => void;
  onVersion: (id: string) => void;
}) {
  const brain = brains.find((b) => b.brain_id === brainId) ?? null;
  return (
    <>
      <div>
        <div className="mil-label mb-1">Brain</div>
        <select
          value={brainId}
          onChange={(e) => onBrain(e.target.value)}
          className="mil-select"
        >
          {brains.map((b) => (
            <option key={b.brain_id} value={b.brain_id}>
              {b.name}
              {b.active_version_number ? ` (v${b.active_version_number})` : ""}
            </option>
          ))}
        </select>
      </div>
      <div>
        <div className="mil-label mb-1">Version</div>
        <select
          value={versionId}
          onChange={(e) => onVersion(e.target.value)}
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
    </>
  );
}
